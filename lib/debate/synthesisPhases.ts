// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Shared 3-phase synthesis pipeline: Extract → Map → Evaluate.
 * Decoupled from DebateEngine — usable from both CLI engine and GUI store.
 */

import type { DebateAudience, TrackedCrux, TranscriptEntry } from './types.js';
import { formatSynthesisEvidenceBlock, type SynthesisEvidenceBase } from './synthesisEvidenceBase.js';
import {
  synthExtractPrompt,
  synthMapPrompt,
  synthEvaluatePrompt,
} from './prompts.js';
import { formatCruxResolutionContext } from './cruxResolution.js';
import { formatRecentTranscript, parseJsonRobust, stripCodeFences } from './helpers.js';
import { salvageJsonArray } from './partialJsonSalvage.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { prepareSynthesisLists } from './synthesisOrder.js';
import { sanitizeSynthesisReaderText } from './synthesisReaderText.js';
import { assignDisagreementIds, linkDisagreementRefs, linkPositionsToStatements, linkPreferencesToDisagreements, splitUnresolvedQuestions } from './synthesisLinks.js';
import type { UsageCallDeps } from '../ai-client/usageRegistry.js';
import type { ModelRegistry } from '../ai-client/registry.js';
import { callByUsage, getUsage } from '../ai-client/usageRegistry.js';
import { validateSharedConditions } from './synthesisSharedCondition.js';
import { validateAgreementSupport } from './synthesisAgreementSupport.js';
import { callWithTruncationRetry, synthesisBudgetFor, type PhaseReply } from './synthesisBudget.js';

// ── Types ────────────────────────────────────────────────

export interface SynthesisInput {
  topic: string;
  transcript: string;
  audience?: DebateAudience;
  cruxTracker?: TrackedCrux[];
  /** Policy lines like "pol-001: Ban autonomous weapons". Max 10. */
  policyLines?: string[];
  /** Whether the debate was sourced from a document/URL. */
  hasSourceDoc?: boolean;
  /** For flight-recorder correlation of the list-normalisation WARNs (t/775). */
  debateId?: string;
  /** The full transcript (t/847). When given, Phase 1 sees each entry with its `[S<n>]` statement label and
   *  names the statement behind each disagreement position (`entry_id`), validated against these entries.
   *  Absent: Phase 1 uses `transcript` unchanged and positions carry no `entry_id`. */
  transcriptEntries?: TranscriptEntry[];
  /** Context summaries for the labelled Phase 1 transcript, as the caller passed when building `transcript`. */
  contextSummaries?: { up_to_entry_id: string; summary: string; tier?: string }[];
  /** The model of the `generate` path, for its output budget (t/1895). Absent: no explicit budget is sent. The usage-id path reads the usage's own model. */
  model?: string;
  /** The host-loaded ai-models registry, for each model's `maxOutputTokens` (t/1902). Absent: no model has a known ceiling, so no phase carries an explicit budget. */
  registry?: ModelRegistry;
  /** The debate's cited sources and fact-check verdicts (t/2332, buildSynthesisEvidenceBase). Phase 1 lists them under its transcript so a crux can name a real one. Absent or empty: Phase 1's prompt is unchanged. */
  evidenceBase?: SynthesisEvidenceBase;
  /** t/2430 (double-crux, CL spec t/2314): Phase 1 also asks each crux for a `shared_condition`, checked here against `transcriptEntries` afterwards. Off by default; has no effect without `transcriptEntries` (the quotes name statements by label). */
  sharedCondition?: boolean;
  /** t/2527: Phase 1 also asks each agreement point for a `support` quote per camp, checked here against `transcriptEntries` afterwards. Off by default; no effect without `transcriptEntries`. */
  agreementSupport?: boolean;
}

/** Verbatim window of the synthesis transcript; both callers build `transcript` with the same 50 (t/847). */
export const SYNTHESIS_TRANSCRIPT_WINDOW = 50;

/**
 * One model call. `maxTokens` is the output budget (thinking included) the phase asks for, absent when the model's ceiling is unknown. A caller that
 * can tell why the reply stopped returns `{ text, stopReason }`; a reply that stops at 'max_tokens' is asked again once and then fails the phase (t/1895).
 */
export type SynthesisGenerateFn = (prompt: string, label: string, maxTokens?: number) => Promise<string | PhaseReply>;

export type SynthesisProgressFn = (phase: 1 | 2 | 3, label: string) => void;

export type SynthesisWarnFn = (context: string, problem: string, nextStep: string) => void;

export interface SynthesisPhaseResult {
  /** Merged data from all three phases. */
  data: Record<string, unknown>;
  /** Raw responses keyed by phase for diagnostics. */
  rawResponses: { extract: string; map: string; evaluate: string };
  /** Why each phase's kept reply stopped, by usage id, for diagnostics (t/1895); only phases whose call reported a reason. */
  stopReasons: Record<string, string>;
  elapsed_ms: number;
}

export type SynthesisPhaseName = 'extract' | 'map' | 'evaluate';

// ── Phase key scoping ───────────────────────────────────
// Each phase only owns specific keys. Without scoping, fallback parsing
// via extractArraysFromPartialJson returns ALL 8 keys with empty arrays,
// and Object.assign clobbers earlier phases' populated data.
const PHASE_KEYS = {
  extract: ['areas_of_agreement', 'areas_of_disagreement', 'cruxes', 'unresolved_questions'],
  map: ['taxonomy_coverage', 'argument_map', 'taxonomy_proposals', 'taxonomy_modifications'],
  evaluate: ['preferences', 'policy_implications', 'topic_resolution'],
} as const;

/**
 * Phase payloads produced by partial-JSON recovery rather than a clean parse.
 * Tracked by identity so a clean retry that replaces the payload clears it.
 */
const recoveredPayloads = new WeakSet<object>();

function noteRecoveredPhase(
  degradedPhases: SynthesisPhaseName[],
  mergedPayload: Record<string, unknown>,
  phase: SynthesisPhaseName,
): void {
  if (recoveredPayloads.has(mergedPayload)) degradedPhases.push(phase);
}

/**
 * Stamp the merged synthesis with a machine-readable degraded marker when any
 * phase's merged data came from partial-JSON recovery (t/4929). Consumers
 * persist `data` as `metadata.synthesis`, so the marker lands at
 * `metadata.synthesis.degraded` / `.degraded_phases`. Clean runs carry neither key.
 */
function applyDegradedMarker(data: Record<string, unknown>, degradedPhases: SynthesisPhaseName[]): void {
  if (degradedPhases.length === 0) return;
  data.degraded = true;
  data.degraded_phases = [...degradedPhases];
}

// Security ruling t/939#3 (condition 5): the merged phase data becomes `metadata.synthesis`, which community debates
// publish (projected by `projectSynthesis`) because it restates only material already public in the item. If the
// synthesis phases ever take a non-published input (source_content, source_ref, prompt_config, diagnostics, model ids),
// the ruling lapses and Security must re-review. Same for `context_summaries` (t/917#3, condition 4).
function mergePhaseData(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  phaseKeys: readonly string[],
): void {
  for (const key of phaseKeys) {
    if (key in source) target[key] = source[key];
  }
  // t/774: lists whose every item was malformed; readers see "couldn't be read", not "none".
  const unreadable = Array.isArray(source.unreadable_lists) ? (source.unreadable_lists as string[]).filter(k => phaseKeys.includes(k)) : [];
  if (unreadable.length) target.unreadable_lists = [...((target.unreadable_lists as string[] | undefined) ?? []), ...unreadable];
}

// ── Reader text and map-derived disputes (t/1895) ─────────

/**
 * The last step before synthesis data leaves the phases: (1) a preference built while Phase 1 listed no disagreements is MARKED
 * `derived_from: 'argument_map'` by code (not by the model), so the UI can say so honestly instead of showing a dispute with no positions;
 * (2) every reader-facing text field is cleaned of claim ids and pipeline meta-text (synthesisReaderText.ts), with a WARN per field;
 * (3) the lists are ordered as before.
 */
function finishSynthesisData(data: Record<string, unknown>, debateId: string | undefined, warn?: SynthesisWarnFn): ReturnType<typeof prepareSynthesisLists> {
  markMapDerivedPreferences(data, warn);
  sanitizeSynthesisReaderText(data, warn);
  return prepareSynthesisLists(data, debateId);
}

/** Preferences with no disagreement to resolve (Phase 1 gave none) are the argument map's own: marked, with a WARN. */
export function markMapDerivedPreferences(data: Record<string, unknown>, warn?: SynthesisWarnFn): number {
  const noDisagreements = !Array.isArray(data.areas_of_disagreement) || data.areas_of_disagreement.length === 0;
  const prefs = Array.isArray(data.preferences) ? (data.preferences as Record<string, unknown>[]) : [];
  if (!noDisagreements || prefs.length === 0) return 0;
  for (const p of prefs) p.derived_from = 'argument_map';
  warn?.('Synthesis Phase 3', `Phase 1 listed no disagreements, so ${prefs.length} preference(s) come from the argument map and are marked derived_from: argument_map`, 'The readers are told the entries are map-derived');
  return prefs.length;
}

// ── Phase runner ─────────────────────────────────────────

/**
 * t/774: salvage each of the phase's lists element by element. A malformed item is dropped with a
 * WARN naming its index and reason; the rest are kept. A list with every item malformed is named in
 * `unreadable_lists`. The raw response's head and tail are recorded so the loss can be inspected.
 */
function salvagePhase(text: string, phaseName: string, phaseKeys: readonly string[], warn?: SynthesisWarnFn): Record<string, unknown> {
  const fallback: Record<string, unknown> = {};
  const unreadable: string[] = [];
  const report: Record<string, unknown> = {};
  for (const key of phaseKeys) {
    const s = salvageJsonArray(text, key);
    if (!s.found) continue;
    fallback[key] = s.items;
    report[key] = { kept: s.items.length, dropped: s.dropped, repaired: s.repaired };
    if (s.repaired.length) warn?.(`Synthesis ${phaseName} parse`, `${key}: repaired malformed item(s) ${s.repaired.map(i => `#${i}`).join(', ')} (a property name missing its opening quote)`, 'The items are kept');
    if (s.dropped.length === 0) continue;
    if (s.items.length === 0) unreadable.push(key);
    warn?.(
      `Synthesis ${phaseName} parse`,
      `${key}: dropped malformed item(s) ${s.dropped.map(d => `#${d.index} (${d.reason})`).join(', ')}; kept ${s.items.length}`,
      s.items.length ? 'The remaining items are kept' : 'The list is shown as unreadable',
    );
  }
  if (unreadable.length) fallback.unreadable_lists = unreadable;
  getGlobalRecorder()?.record({
    type: 'ai.fallback', component: 'synthesis-phases', level: 'warn',
    message: `Synthesis ${phaseName}: whole-response JSON parse failed; salvaged lists element by element`,
    data: { phase: phaseName, report, unreadable_lists: unreadable, raw_head: text.slice(0, 400), raw_tail: text.slice(-300) },
  });
  return fallback;
}

function parsePhaseResponse(
  raw: string,
  phaseName: string,
  phaseKeys: readonly string[],
  warn?: SynthesisWarnFn,
): Record<string, unknown> {
  try {
    return parseJsonRobust(raw) as Record<string, unknown>;
  } catch {
    const fallback = salvagePhase(stripCodeFences(raw), phaseName, phaseKeys, warn);
    if (Object.keys(fallback).length === 0) {
      warn?.(
        `Synthesis ${phaseName} parse`,
        `Both JSON parsers returned empty — ${phaseName.toLowerCase()} data will be incomplete`,
        'Proceeding with partial synthesis',
      );
    } else {
      warn?.(
        `Synthesis ${phaseName} parse`,
        'Primary JSON parse failed, recovered partial data via fallback',
        'Synthesis may be incomplete',
      );
    }
    recoveredPayloads.add(fallback);
    return fallback;
  }
}

/** Phase 1's transcript: statement-labelled from the entries when given (t/847), else `transcript` as passed. */
function extractTranscriptOf(input: SynthesisInput): { labelled: boolean; text: string } {
  const entries = input.transcriptEntries ?? [];
  if (entries.length === 0) return { labelled: false, text: input.transcript };
  return { labelled: true, text: formatRecentTranscript(entries, SYNTHESIS_TRANSCRIPT_WINDOW, input.contextSummaries, { statementLabels: true }) };
}

/** Validate each position's `entry_id` against the entries (t/847); a no-op when Phase 1 saw no labels. */
function linkStatementsWhenLabelled(data: Record<string, unknown>, input: SynthesisInput, warn?: SynthesisWarnFn): void {
  const entries = input.transcriptEntries ?? [];
  if (entries.length > 0) linkPositionsToStatements(data.areas_of_disagreement, entries, warn);
}

/** t/2430: check each crux's `shared_condition` when Phase 1 was asked for it (option on AND labelled); otherwise remove one the model sent anyway. */
function checkSharedConditions(data: Record<string, unknown>, input: SynthesisInput, labelled: boolean, warn?: SynthesisWarnFn): void {
  validateSharedConditions(data.cruxes, input.transcriptEntries ?? [], !!input.sharedCondition && labelled, warn);
}

/** t/2527: check each agreement point's `support` when Phase 1 was asked for it (option on AND labelled); otherwise remove one the model sent anyway. */
function checkAgreementSupport(data: Record<string, unknown>, input: SynthesisInput, labelled: boolean, warn?: SynthesisWarnFn): void {
  validateAgreementSupport(data.areas_of_agreement, input.transcriptEntries ?? [], !!input.agreementSupport && labelled, warn);
}

/**
 * Run the 3-phase synthesis pipeline: Extract → Map → Evaluate.
 * Pure orchestration — no DebateEngine coupling.
 *
 * @param input - Synthesis context (topic, transcript, audience, etc.)
 * @param generate - LLM call function (prompt, label) → response text
 * @param onProgress - Optional progress callback per phase
 * @param warn - Optional warning callback for parse failures
 * @param checkAborted - Optional abort check (throw to cancel)
 */
export async function runSynthesisPhases(
  input: SynthesisInput,
  generate: SynthesisGenerateFn,
  onProgress?: SynthesisProgressFn,
  warn?: SynthesisWarnFn,
  checkAborted?: () => void,
  maxPhase?: number,
  usageDeps?: UsageCallDeps,
): Promise<SynthesisPhaseResult> {
  const start = Date.now();
  const data: Record<string, unknown> = {};
  const degradedPhases: SynthesisPhaseName[] = [];

  // t/1895: every phase carries an output budget (thinking included); a reply cut off at it is asked again once, then the phase fails visibly,
  // so Phase 3 never runs on a truncated list. The stop reason of each kept reply is recorded.
  const stopReasons: Record<string, string> = {};
  const synthGenerate = async (usageId: string, prompt: string, label: string): Promise<string> => {
    const budget = synthesisBudgetFor(usageDeps ? getUsage(usageId, usageDeps.repoRoot).model : input.model, input.registry);
    const outcome = await callWithTruncationRetry(
      usageDeps
        ? async (p, _l, maxTokens) => {
            const r = await callByUsage(usageId, { prompt: p }, usageDeps, maxTokens ? { maxTokens } : undefined);
            return { text: r.text, stopReason: r.stopReason };
          }
        : (p, l, maxTokens) => generate(p, l, maxTokens),
      prompt, label, budget, warn,
    );
    if (outcome.stopReason) stopReasons[usageId] = outcome.stopReason;
    return outcome.text;
  };

  const policyContext = input.policyLines?.length
    ? `\n\n=== POLICY REGISTRY (reference pol-NNN IDs for policy implications) ===\n${input.policyLines.slice(0, 10).join('\n')}`
    : '';

  const cruxContext = (input.cruxTracker?.length ?? 0) > 0
    ? formatCruxResolutionContext(input.cruxTracker!)
    : undefined;

  // Phase 1: Extract core synthesis
  // t/847: with the entries, Phase 1 sees statement labels and names the statement behind each position.
  const { labelled, text: extractTranscript } = extractTranscriptOf(input);
  checkAborted?.();
  onProgress?.(1, 'Phase 1/3: Extracting agreements and disagreements');
  const extractRaw = await synthGenerate(
    'synthesis.extract',
    synthExtractPrompt(input.topic, extractTranscript, input.audience, cruxContext, labelled, formatSynthesisEvidenceBlock(input.evidenceBase), input.sharedCondition, input.agreementSupport),
    'Synthesis Phase 1: Extract',
  );
  const extractData = parsePhaseResponse(extractRaw, 'Phase 1', PHASE_KEYS.extract, warn);
  if (Object.keys(extractData).length === 0) {
    warn?.('Synthesis Phase 1', 'AI returned empty or unparseable output — synthesis data will be incomplete', 'Proceeding with partial synthesis');
  }
  mergePhaseData(data, extractData, PHASE_KEYS.extract);
  // t/808: ids on the disagreements (so Phase 3 can name them) and themes split off the questions.
  assignDisagreementIds(data.areas_of_disagreement);
  linkDisagreementRefs(data, warn); // t/1155: before the split, which needs the question objects
  splitUnresolvedQuestions(data);
  linkStatementsWhenLabelled(data, input, warn);
  checkSharedConditions(data, input, labelled, warn); // t/2430
  checkAgreementSupport(data, input, labelled, warn); // t/2527
  noteRecoveredPhase(degradedPhases, extractData, 'extract');

  if (maxPhase === 1) {
    applyDegradedMarker(data, degradedPhases);
    return {
      data: finishSynthesisData(data, input.debateId, warn),
      rawResponses: { extract: extractRaw, map: '', evaluate: '' },
      stopReasons,
      elapsed_ms: Date.now() - start,
    };
  }

  // Phase 2: Build argument map
  checkAborted?.();
  onProgress?.(2, 'Phase 2/3: Building argument map');
  const disagreementsSummary = JSON.stringify(data.areas_of_disagreement ?? []);
  const mapRaw = await synthGenerate(
    'synthesis.map',
    synthMapPrompt(input.topic, input.transcript, disagreementsSummary, input.hasSourceDoc ?? false, input.audience),
    'Synthesis Phase 2: Map',
  );
  let mapData = parsePhaseResponse(mapRaw, 'Phase 2', PHASE_KEYS.map, warn);
  if (Object.keys(mapData).length === 0) {
    warn?.('Synthesis Phase 2', 'AI returned empty or unparseable output — argument map will be incomplete', 'Proceeding with partial synthesis');
  }
  const argMapArr = mapData.argument_map;
  if (!Array.isArray(argMapArr) || argMapArr.length === 0) {
    warn?.('Synthesis Phase 2', 'argument_map is empty — retrying with focused extraction', 'One retry attempt');
    checkAborted?.();
    const retryRaw = await synthGenerate(
      'synthesis.map',
      synthMapPrompt(input.topic, input.transcript, disagreementsSummary, input.hasSourceDoc ?? false, input.audience),
      'Synthesis Phase 2: Map (retry)',
    );
    const retryData = parsePhaseResponse(retryRaw, 'Phase 2 retry', PHASE_KEYS.map, warn);
    const retryArr = retryData.argument_map;
    if (Array.isArray(retryArr) && retryArr.length > 0) {
      mapData = retryData;
    } else {
      warn?.('Synthesis Phase 2', 'argument_map still empty after retry — structured synthesis will be incomplete', 'Proceeding without argument map');
    }
  }
  mergePhaseData(data, mapData, PHASE_KEYS.map);
  noteRecoveredPhase(degradedPhases, mapData, 'map');

  if (maxPhase === 2) {
    applyDegradedMarker(data, degradedPhases);
    return {
      data: finishSynthesisData(data, input.debateId, warn),
      rawResponses: { extract: extractRaw, map: mapRaw, evaluate: '' },
      stopReasons,
      elapsed_ms: Date.now() - start,
    };
  }

  // Phase 3: Evaluate preferences + policy implications
  checkAborted?.();
  onProgress?.(3, 'Phase 3/3: Evaluating preferences');
  const argMapSummary = JSON.stringify(mapData.argument_map ?? []);
  const evalRaw = await synthGenerate(
    'synthesis.evaluate',
    synthEvaluatePrompt(input.topic, disagreementsSummary, argMapSummary, policyContext, input.audience),
    'Synthesis Phase 3: Evaluate',
  );
  let evalData = parsePhaseResponse(evalRaw, 'Phase 3', PHASE_KEYS.evaluate, warn);
  if (Object.keys(evalData).length === 0) {
    warn?.('Synthesis Phase 3', 'AI returned empty or unparseable output — evaluation data will be incomplete', 'Proceeding with partial synthesis');
  }
  const prefsArr = evalData.preferences;
  if (!Array.isArray(prefsArr) || prefsArr.length === 0) {
    warn?.('Synthesis Phase 3', 'preferences is empty — retrying with focused evaluation', 'One retry attempt');
    checkAborted?.();
    const retryRaw = await synthGenerate(
      'synthesis.evaluate',
      synthEvaluatePrompt(input.topic, disagreementsSummary, argMapSummary, policyContext, input.audience),
      'Synthesis Phase 3: Evaluate (retry)',
    );
    const retryData = parsePhaseResponse(retryRaw, 'Phase 3 retry', PHASE_KEYS.evaluate, warn);
    const retryPrefs = retryData.preferences;
    if (Array.isArray(retryPrefs) && retryPrefs.length > 0) {
      evalData = retryData;
    } else {
      warn?.('Synthesis Phase 3', 'preferences still empty after retry — preference data will be incomplete', 'Proceeding without preferences');
    }
  }
  mergePhaseData(data, evalData, PHASE_KEYS.evaluate);
  linkPreferencesToDisagreements(data.preferences, data.areas_of_disagreement, warn);
  noteRecoveredPhase(degradedPhases, evalData, 'evaluate');
  applyDegradedMarker(data, degradedPhases);

  return {
    // t/775: one ordering source for every caller (engine pipeline and the app's requestSynthesis).
    data: finishSynthesisData(data, input.debateId, warn),
    rawResponses: { extract: extractRaw, map: mapRaw, evaluate: evalRaw },
    stopReasons,
    elapsed_ms: Date.now() - start,
  };
}
