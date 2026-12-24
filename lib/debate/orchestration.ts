// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Shared debate orchestration logic — extracted from useDebateStore and
 * debateEngine to eliminate dual-maintained code. Both consumers delegate
 * to these functions via callbacks for AI calls and state management.
 *
 * Follows the same pattern as turnPipeline.ts (StageGenerateFn callbacks).
 */

import type {
  SpeakerId,
  TranscriptEntry,
  ArgumentNetworkNode,
  ArgumentNetworkEdge,
  ConvergenceSignals,
  ModeratorState,
  ModeratorIntervention,
  SelectionResult,
  EngineValidationResult,
  DebateHealthScore,
  InterventionMetadata,
  InterventionMove,
  DebatePhase,
  DebateAudience,
  ModeratorMode,
  GapInjection,
  UnansweredClaimEntry,
  TurnPipelineResult,
  TurnValidation,
  TurnAttempt,
  TaxonomyRef,
  TurnValidationConfig,
  HintEffectiveness,
  HintSpecificity,
  HintSource,
  DialecticalDiagnostic,
} from './types.js';

import {
  initModeratorState,
  validateRecommendation,
  updateModeratorState,
  computeDebateHealthScore,
  updateSliBreaches,
  computeTriggerEvaluationContext,
  formatTriggerContext,
  buildIntervention,
  buildInterventionBriefInjection,
  getConcludingResponder,
  shouldFirePolicyChallenge,
  detectCruxFocusTrigger,
  buildCruxFocusInterventionText,
  getFocusedIds,
} from './moderator.js';

import {
  moderatorSelectionPrompt,
  moderatorInterventionPrompt,
  formatCriticalQuestions,
  selectReframingMetaphor,
} from './prompts.js';

import {
  formatArgumentNetworkContext,
  formatUnansweredClaimsHint,
  formatSpecifyHint,
} from './argumentNetwork.js';
import { effectiveCamp } from './argumentNetwork/utils.js';

import { parseAIJson } from './helpers.js';
import { parseJsonRobust, formatRecentTranscript, getMoveName } from './helpers.js';
import type { PoverResponseMeta, MoveAnnotation } from './helpers.js';
import type { TurnPipelineInput } from './turnPipeline.js';
import type { GenerateOptions } from './aiAdapter.js';
import { validateTurn, resolveTurnValidationConfig } from './turnValidator.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { applyEngineFloor, checkModeratorDormancy, recordEnginePin } from './moderatorEngineTriggers.js';
import { inferBackend } from '../ai-client/registry.js';
import { DEFAULT_TEMPERATURE } from '../ai-client/defaults.js';
import { runPropositionalGate } from './revoiceGate.js';
import { priorCommitTexts, latestTurnOf, warnOnCommitRepeat } from './commitOpenings.js';

const SLOW_BACKEND_TIMEOUT_MS = 180_000;
const DEFAULT_TIMEOUT_MS = 60_000;

function moderatorTimeoutMs(model: string): number {
  // An estimate, so an unknown id gets the default timeout rather than throwing (t/4101).
  const backend = inferBackend(model);
  return backend === 'deepseek' ? SLOW_BACKEND_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

// ── Callback Interfaces ─────────────────────────────────

export type GenerateFn = (
  prompt: string,
  model: string,
  options: GenerateOptions,
  label: string,
) => Promise<string>;

export interface ModeratorSelectionCallbacks {
  generate: GenerateFn;
  addEntry(entry: Omit<TranscriptEntry, 'id' | 'timestamp'>): string;
  progress(phase: string, speaker?: string, message?: string): void;
  warn(context: string, err: unknown, recovery: string): void;
  formatEdgeContext(activePovers: string[]): { text: string; edges_used?: unknown[] };
  isAborted?(): boolean;
  computeEmbedding?(text: string): Promise<number[]>;
}

// ── Input / Output Types ────────────────────────────────

export interface ModeratorSelectionInput {
  round: number;
  phase: DebatePhase;
  activePovers: Exclude<SpeakerId, 'user'>[];
  totalRounds: number;
  model: string;
  audience?: DebateAudience;
  /** Moderator strategy; absent means standard behavior. */
  moderatorMode?: ModeratorMode;
  /** Dialectical style — gates phase/orchestration behaviour (e.g. suppresses COMMIT in socratic). */
  dialecticalStyle?: import('./types/phase.js').DialecticalStyle;
  sourceDocSummary?: string;
  /** Final resolution text — used to anchor the moderator's interventions
   *  to the resolution's specific subjects rather than abstractions. */
  resolution?: string;
  /** Decomposition of the resolution into atomic clauses, set by
   *  runClarification. The moderator labels each intervention with the
   *  clause number it concerns. */
  resolutionClauses?: string[];
  /** Topic-drift state derived from recent convergence_signals. Surfaced to
   *  the moderator's selection prompt to bias toward REDIRECT when the
   *  debate has drifted from the resolution. */
  topicDriftState?: {
    /** Latest ArCo phase_mean across same-phase turns (0..1). */
    phaseMeanSimilarity?: number;
    /** True when phase_mean is below ARCO_DRIFT_THRESHOLD. */
    driftWarning: boolean;
    /** 1-based clause indices that have been engaged with in the last N turns. */
    coveredClauses: number[];
    /** 1-based clause indices that have NOT yet been engaged. */
    uncoveredClauses: number[];
    /** Count of recent consecutive turns with no_clause_engaged === true. */
    consecutiveOffClause: number;
  };
  transcript: ReadonlyArray<TranscriptEntry>;
  contextSummaries?: { up_to_entry_id: string; summary: string; tier?: string }[];
  argumentNetwork?: { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] };
  convergenceSignals?: ConvergenceSignals[];
  unansweredLedger?: UnansweredClaimEntry[];
  gapInjections?: GapInjection[];
  commitments?: Record<string, { asserted?: unknown[]; conceded?: unknown[]; challenged?: unknown[] }>;
  existingModState?: ModeratorState | null;
  /** POV info lookup: poverId → { label, pov } */
  poverInfo: Record<string, { label: string; pov: string; personality?: string }>;
  /** Crux tracker from session — used by CRUX_FOCUS trigger detection. */
  cruxTracker?: ReadonlyArray<{ id: string; description: string; identified_turn: number; state: string; disagreement_type?: string; attacking_claim_ids: string[]; speakers_involved: SpeakerId[] }>;
  /** Claim text lookup for contested term extraction (AN node id → text). */
  claimTexts?: Record<string, string>;
  /** Taxonomy node embeddings for REVOICE propositional gate. */
  nodeEmbeddings?: Record<string, { vector: number[] }>;
}

export interface ModeratorSelectionResult {
  responder: Exclude<SpeakerId, 'user'>;
  focusPoint: string;
  addressing: string;
  agreementDetected: boolean;
  selectionResult: Partial<SelectionResult>;
  intervention?: ModeratorIntervention;
  engineValidation?: EngineValidationResult;
  interventionBriefInjection: string;
  /** Moderator state with health score appended but NOT yet updated for this round's intervention. Callers must call updateModeratorState() at end of round. */
  modState: ModeratorState;
  healthScore: DebateHealthScore;
  diagnostics: {
    selectionPrompt: string;
    selectionResponse: string;
    selectionElapsed: number;
    edgeContextLength: number;
    anContextLength: number;
    qbafContextLength: number;
    edgesUsed?: unknown[];
    recentScheme?: string | null;
    metaphorReframeOffered?: string | null;
  };
  /** null if the response was parsed successfully; set to the error if parsing failed */
  selectionParseError?: unknown;
  /** True if agreement was detected and a system entry was added */
  earlyReturn: boolean;
}

const DIALECTICAL_DISAGREEMENT_TYPES = new Set<DialecticalDiagnostic['disagreement_type']>([
  'empirical', 'causal', 'definitional', 'normative', 'mixed', 'unclear',
]);

/** Normalize untrusted moderator JSON into a complete, reviewable diagnostic. */
export function parseDialecticalDiagnostic(raw: unknown, fallbackCrux: string): DialecticalDiagnostic {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const optionalText = (candidate: unknown): string | null => {
    if (typeof candidate !== 'string') return null;
    const trimmed = candidate.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 2_000) : null;
  };
  const focusedCrux = optionalText(value.focused_crux)
    ?? (fallbackCrux.trim() || 'No focused crux identified');
  const rawType = typeof value.disagreement_type === 'string'
    ? value.disagreement_type.trim().toLowerCase()
    : 'unclear';
  const disagreementType = DIALECTICAL_DISAGREEMENT_TYPES.has(rawType as DialecticalDiagnostic['disagreement_type'])
    ? rawType as DialecticalDiagnostic['disagreement_type']
    : 'unclear';

  return {
    focused_crux: focusedCrux.slice(0, 2_000),
    disagreement_type: disagreementType,
    premise_under_examination: optionalText(value.premise_under_examination),
    distinction_or_analogy_tested: optionalText(value.distinction_or_analogy_tested),
    unresolved_outcome: optionalText(value.unresolved_outcome),
  };
}

// ── Shared Helper: Build Moderator Context ──────────────

function buildQbafContext(an: { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] }, poverInfo: Record<string, { label: string }>): string {
  if (!an.nodes.some(n => n.computed_strength != null)) return '';
  const addressed = new Set(an.edges.map(e => e.target));
  const unaddressed = an.nodes
    .filter(n => n.computed_strength != null && !addressed.has(n.id))
    .sort((a, b) => (b.computed_strength ?? 0) - (a.computed_strength ?? 0))
    .slice(0, 5);
  if (unaddressed.length === 0) return '';
  return '\n\n=== STRONGEST UNADDRESSED CLAIMS (by QBAF strength) ===\n'
    + 'Prioritize these — they are well-supported but no one has responded to them yet.\n'
    + 'Claims marked [unscored] have default strength (0.5) — their actual strength is unknown pending human review.\n'
    + 'Claims marked [low-confidence] are Belief claims where AI scoring reliability is poor — weight them carefully.\n'
    + unaddressed.map(n => {
      const unscoredTag = n.scoring_method === 'unscored' ? ' [unscored]' : '';
      const bdiTag = n.bdi_category ? ` ${n.bdi_category[0].toUpperCase()}` : '';
      const confTag = n.bdi_confidence != null && n.bdi_confidence < 0.5 ? ' [low-confidence]' : '';
      return `- ${n.id} (${poverInfo[effectiveCamp(n)]?.label ?? effectiveCamp(n)},${bdiTag}, strength ${n.computed_strength!.toFixed(2)}${unscoredTag}${confTag}): ${n.text}`;
    }).join('\n');
}

function buildGapHint(gapInjections?: GapInjection[]): string {
  if (!gapInjections || gapInjections.length === 0) return '';
  const last = gapInjections[gapInjections.length - 1];
  const transcriptEntry = last.transcript_entry_id;
  if (!transcriptEntry) return '';
  return `\n\n## Identified Debate Gaps (unaddressed)\nThe following gaps were identified mid-debate but have NOT yet been substantively addressed by any debater. Prioritize steering the conversation toward these:\n- Gap injection from round ${last.round ?? '?'}: See transcript for details.\n`;
}

function findRecentScheme(an?: { edges: ArgumentNetworkEdge[] }): string | null {
  if (!an) return null;
  return an.edges
    .filter(e => e.argumentation_scheme && e.argumentation_scheme !== 'OTHER')
    .slice(-1)[0]?.argumentation_scheme ?? null;
}

function checkMetaphorReframe(
  round: number,
  transcript: ReadonlyArray<TranscriptEntry>,
  an?: { edges: ArgumentNetworkEdge[] },
): ReturnType<typeof selectReframingMetaphor> {
  if (round < 4) return null;
  const last3Moves = transcript
    .filter(e => e.speaker !== 'system' && e.speaker !== 'user' && e.speaker !== 'moderator')
    .slice(-3)
    .flatMap(e => ((e.metadata as Record<string, unknown>)?.move_types as (string | MoveAnnotation)[] ?? []))
    .map(m => getMoveName(m));
  const concedeDist = last3Moves.filter(m => m === 'CONCEDE').length;
  const distinguishDist = last3Moves.filter(m => m === 'DISTINGUISH').length;
  const isStalling = (concedeDist >= 2 && distinguishDist >= 2) || last3Moves.length === 0;
  const recentAgreement = transcript
    .filter(e => e.speaker === 'system')
    .some(e => e.content.includes('agreement'));

  if (!isStalling && !recentAgreement) return null;

  const usedSources = (an?.edges ?? [])
    .filter(e => e.argumentation_scheme === 'ARGUMENT_FROM_METAPHOR')
    .map(e => e.warrant ?? '')
    .filter(Boolean);
  return selectReframingMetaphor(usedSources, round);
}

/** Build the moderator's topic-anchoring context block. Emits a section
 *  describing the resolution, its clauses, current ArCo phase mean, and which
 *  clauses are covered vs. uncovered — so the moderator can prefer REDIRECT
 *  to an unaddressed clause when the debate has drifted. */
function buildDriftLine(drift: ModeratorSelectionInput['topicDriftState']): string {
  if (!drift) return '';
  const phaseMean = drift.phaseMeanSimilarity != null ? drift.phaseMeanSimilarity.toFixed(2) : 'n/a';
  const warn = drift.driftWarning ? ' [DRIFT WARNING]' : '';
  const covered = drift.coveredClauses.length > 0 ? drift.coveredClauses.join(', ') : 'none';
  const uncovered = drift.uncoveredClauses.length > 0 ? drift.uncoveredClauses.join(', ') : 'none';
  return `\nDrift state: phase_mean_similarity=${phaseMean}${warn}; clauses covered=[${covered}]; clauses uncovered=[${uncovered}]; consecutive_off_clause_turns=${drift.consecutiveOffClause}`;
}

function buildDriftDirective(drift: ModeratorSelectionInput['topicDriftState']): string {
  return drift && (drift.driftWarning || drift.consecutiveOffClause >= 2) && drift.uncoveredClauses.length > 0
    ? `\n\nDIRECTIVE: The debate has drifted from the resolution. Strongly prefer a REDIRECT intervention targeting an uncovered clause (specifically: clause ${drift.uncoveredClauses[0]}). Do NOT simply summarize the current off-clause discussion as the new topic.`
    : '';
}

function buildTopicAnchoringBlock(
  resolution: string | undefined,
  clauses: string[] | undefined,
  drift: ModeratorSelectionInput['topicDriftState'],
): string {
  if (!resolution) return '';
  const clauseLines = (clauses && clauses.length > 0)
    ? `\nClauses:\n${clauses.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}`
    : '';
  const driftLine = buildDriftLine(drift);
  const directive = buildDriftDirective(drift);
  return `\n=== TOPIC ANCHORING STATE ===\nResolution: "${resolution}"${clauseLines}${driftLine}${directive}\n`;
}

// ── Main Orchestration Function ─────────────────────────

interface ModeratorContext {
  [key: string]: any;
  input: ModeratorSelectionInput;
  callbacks: ModeratorSelectionCallbacks;
  modState: ModeratorState;
  turnCounts: Record<string, number>;
  healthScore: DebateHealthScore;
  edgeContext: string;
  anContext: string;
  qbafContext: string;
  ledgerHint: string;
  specifyHint: string;
  gapHint: string;
  recentScheme: string | null;
  metaphorReframe: ReturnType<typeof selectReframingMetaphor>;
  triggerBlock: string;
  concludingTarget: string | null;
  responder: Exclude<SpeakerId, 'user'> | null;
  focusPoint: string;
  addressing: string;
  agreementDetected: boolean;
  selectionResultObj: Partial<SelectionResult>;
  activeIntervention?: ModeratorIntervention;
  engineValidation?: EngineValidationResult;
  interventionBriefInjection: string;
  selectionPrompt: string;
  selectionText: string;
  selectionElapsed: number;
  selectionParseError?: unknown;
}

function countSpeakerEntry(input: ModeratorSelectionInput, turnCounts: Record<string, number>, entry: TranscriptEntry): void {
  if ((entry.type !== 'statement' && entry.type !== 'opening') || entry.speaker === 'system' || entry.speaker === 'moderator') return;
  const key = turnCounts[entry.speaker] != null ? entry.speaker : input.poverInfo[entry.speaker]?.label;
  if (key != null && turnCounts[key] != null) turnCounts[key]++;
  else if (entry.speaker in turnCounts) turnCounts[entry.speaker]++;
}

function computeTurnCounts(ctx: ModeratorContext): Record<string, number> {
  const { input } = ctx;
  const counts: Record<string, number> = {};
  for (const p of input.activePovers) counts[p] = 0;
  for (const e of input.transcript) countSpeakerEntry(input, counts, e);
  return counts;
}

function computeHealth(ctx: ModeratorContext): DebateHealthScore {
  const { input, modState } = ctx;
  const recentSignals = (input.convergenceSignals ?? []).slice(-3);
  const citedNodeIds = new Set((input.transcript as TranscriptEntry[]).flatMap(e => (e.taxonomy_refs ?? []).map(r => r.node_id)));
  const relevantNodeCount = Math.max(input.argumentNetwork?.nodes?.length ?? 1, 1);
  const healthScore = computeDebateHealthScore(recentSignals, ctx.turnCounts, citedNodeIds.size, relevantNodeCount);
  if (modState.health_history.length > 0) {
    const prev = modState.health_history[modState.health_history.length - 1];
    healthScore.trend = healthScore.value - prev.value;
  }
  healthScore.consecutive_decline = modState.consecutive_decline;
  modState.health_history.push(healthScore);
  updateSliBreaches(healthScore, modState);
  return healthScore;
}

function buildContextBlocks(ctx: ModeratorContext): void {
  const { input, callbacks } = ctx;
  const activeLabels = input.activePovers.map(p => input.poverInfo[p].label);
  const { text: edgeContext, edges_used } = callbacks.formatEdgeContext(activeLabels);
  ctx.edgeContext = edgeContext;
  ctx.edgesUsed = edges_used;
  const an = input.argumentNetwork;
  ctx.anContext = (an && an.nodes.length > 0)
    ? formatArgumentNetworkContext(an.nodes.map(n => ({ id: n.id, text: n.text, speaker: input.poverInfo[n.speaker]?.label || n.speaker })), an.edges)
    : '';
  ctx.qbafContext = an ? buildQbafContext(an, input.poverInfo) : '';
  ctx.ledgerHint = formatUnansweredClaimsHint(input.unansweredLedger ?? [], input.round);
  ctx.specifyHint = an ? formatSpecifyHint(an.nodes, an.edges) : '';
  ctx.gapHint = buildGapHint(input.gapInjections);
  ctx.recentScheme = findRecentScheme(an);
  ctx.metaphorReframe = checkMetaphorReframe(input.round, input.transcript, an);
  const triggerCtx = computeTriggerEvaluationContext(ctx.modState, ctx.turnCounts);
  ctx.triggerBlock = formatTriggerContext(triggerCtx);
}

function prepareModerator(ctx: ModeratorContext): void {
  const { input } = ctx;
  ctx.modState.round = input.round;
  ctx.modState.phase = input.phase;
  ctx.turnCounts = computeTurnCounts(ctx);
  ctx.healthScore = computeHealth(ctx);
  buildContextBlocks(ctx);
  ctx.concludingTarget = input.phase === 'concluding' && input.dialecticalStyle !== 'socratic'
    ? getConcludingResponder(ctx.modState, input.activePovers, input.transcript as TranscriptEntry[]) : null;
  if (input.phase === 'concluding' && input.dialecticalStyle !== 'socratic') {
    const commitReceivedBy = [...new Set(ctx.modState.intervention_history.filter(h => h.move === 'COMMIT').map(h => h.target))];
    getGlobalRecorder()?.record({
      type: 'debate.closure_eligible', component: 'orchestration', level: 'info',
      message: `closure_eligible: ${commitReceivedBy.length}/${input.activePovers.length} povers committed`,
      data: { commit_received_by: commitReceivedBy, total_povers: input.activePovers.length, eligible: ctx.concludingTarget === null },
    });
  }
}

async function generateAutomatedText(ctx: ModeratorContext, prompt: string, label: string, failureMessage: string, recovery: string): Promise<string | null> {
  const { input, callbacks } = ctx;
  try {
    return await callbacks.generate(prompt, input.model, { temperature: DEFAULT_TEMPERATURE, timeoutMs: moderatorTimeoutMs(input.model) }, label);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: failureMessage, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    callbacks.warn(failureMessage, err, recovery);
    return null;
  }
}

function addAutomatedIntervention(ctx: ModeratorContext, text: string, triggerReason: string, evidence: any, originalClaimText?: string, validation = ctx.engineValidation!): void {
  const { callbacks } = ctx;
  const activeIntervention = buildIntervention(validation, text, triggerReason, evidence, originalClaimText);
  ctx.activeIntervention = activeIntervention;
  callbacks.addEntry({
    type: 'intervention', speaker: 'moderator', content: text, taxonomy_refs: [],
    addressing: validation.validated_target,
    intervention_metadata: {
      family: activeIntervention.family, move: activeIntervention.move, force: activeIntervention.force,
      burden: activeIntervention.burden, target_debater: activeIntervention.target_debater,
      trigger_reason: activeIntervention.trigger_reason, source_evidence: activeIntervention.source_evidence,
      prerequisite_applied: activeIntervention.prerequisite_applied,
      original_claim_text: activeIntervention.original_claim_text,
    },
  });
}

function buildCommitSelection(ctx: ModeratorContext): void {
  const { input } = ctx;
  const target = ctx.concludingTarget as Exclude<SpeakerId, 'user'>;
  ctx.responder = target;
  const topicRef = input.resolution ? ` on the question: "${input.resolution}"` : '';
  ctx.focusPoint = `Deliver your final verdict${topicRef}. State your answer to the original question, then your concessions, conditions for change, and sharpest remaining disagreements`;
  ctx.addressing = 'all';
  ctx.selectionResultObj = {
    responder: target, addressing: 'general', focus_point: ctx.focusPoint, agreement_detected: false,
    intervene: true, suggested_move: 'COMMIT' as InterventionMove, target_debater: target,
    trigger_reasoning: 'Automatic COMMIT in synthesis phase',
  };
  ctx.engineValidation = validateRecommendation(ctx.selectionResultObj as SelectionResult, ctx.modState);
}

async function generateCommitText(ctx: ModeratorContext): Promise<void> {
  const { input } = ctx;
  const target = ctx.concludingTarget as Exclude<SpeakerId, 'user'>;
  const prompt = moderatorInterventionPrompt(
    ctx.engineValidation!.validated_move, ctx.engineValidation!.validated_family,
    input.poverInfo[ctx.engineValidation!.validated_target]?.label ?? ctx.engineValidation!.validated_target,
    'Automatic synthesis-phase COMMIT', undefined,
    formatRecentTranscript(input.transcript as TranscriptEntry[], 4, input.contextSummaries, { includeTaxonomyRefs: false }),
    input.audience, input.sourceDocSummary, input.resolution, input.resolutionClauses,
    priorCommitTexts(input.transcript as TranscriptEntry[]), latestTurnOf(input.transcript as TranscriptEntry[], target),
  );
  const text = await generateAutomatedText(ctx, prompt, `Round ${input.round}: Moderator COMMIT → ${input.poverInfo[target]?.label}`,
    'Moderator synthesis COMMIT generation failed', 'Proceeding without COMMIT intervention');
  if (!text || text.trim().length === 0) return;
  const parsed = parseJsonRobust(text) as Record<string, unknown>;
  const interventionText = typeof parsed.text === 'string' ? parsed.text : String(parsed.text ?? '');
  warnOnCommitRepeat(interventionText, input.transcript as TranscriptEntry[], input.round);
  addAutomatedIntervention(ctx, interventionText, 'Automatic synthesis-phase COMMIT', { signal: 'concluding_phase', round: input.round });
  ctx.callbacks.progress('debate', undefined, `Moderator: COMMIT → ${input.poverInfo[target]?.label}`);
}

async function tryConcludingCommit(ctx: ModeratorContext): Promise<boolean> {
  const { input } = ctx;
  if (!ctx.concludingTarget) return false;
  buildCommitSelection(ctx);
  if (!ctx.engineValidation!.proceed) return true;
  await generateCommitText(ctx);
  return true;
}

function evaluatePolicyChallenge(ctx: ModeratorContext): SpeakerId | null {
  const { input, modState } = ctx;
  const argRoundCount = (input.transcript as TranscriptEntry[])
    .filter(e => (e.type === 'statement') && e.metadata?.debate_phase === 'argumentation').length;
  const intentionNodes = (input.argumentNetwork?.nodes ?? []).filter(n => n.bdi_category === 'intention');
  return shouldFirePolicyChallenge(
    {
      audience: input.audience, phase: input.phase,
      argumentationRoundCount: Math.floor(argRoundCount / input.activePovers.length),
      convergenceSignals: (input.convergenceSignals ?? []).slice(-3) as { move_polarity: { ratio: number } }[], intentionNodes,
    },
    modState, input.activePovers,
  );
}

function buildPolicySelection(ctx: ModeratorContext, target: SpeakerId): void {
  const { input } = ctx;
  ctx.responder = target as Exclude<SpeakerId, 'user'>;
  ctx.focusPoint = 'Address the implementation specifics: Who writes the regulation? Which agency enforces it? What is the budget? What happens when the first company challenges it in court?';
  ctx.addressing = target;
  ctx.selectionResultObj = {
    responder: target, addressing: target as SpeakerId, focus_point: ctx.focusPoint, agreement_detected: false,
    intervene: true, suggested_move: 'POLICY_CHALLENGE' as InterventionMove, target_debater: target,
    trigger_reasoning: 'Automatic POLICY_CHALLENGE: policymaker audience, high convergence but abstract intention claims',
  };
  ctx.engineValidation = validateRecommendation(ctx.selectionResultObj as SelectionResult, ctx.modState);
}

function buildPolicyPrompt(ctx: ModeratorContext): string {
  const { input } = ctx;
  return moderatorInterventionPrompt(
    ctx.engineValidation!.validated_move, ctx.engineValidation!.validated_family,
    input.poverInfo[ctx.engineValidation!.validated_target]?.label ?? ctx.engineValidation!.validated_target,
    'Automatic policymaker POLICY_CHALLENGE — debaters converging on principles without addressing implementation',
    undefined, formatRecentTranscript(input.transcript as TranscriptEntry[], 4, input.contextSummaries, { includeTaxonomyRefs: false }),
    input.audience, input.sourceDocSummary, input.resolution, input.resolutionClauses,
  );
}

async function generatePolicyText(ctx: ModeratorContext, target: string): Promise<void> {
  const { input } = ctx;
  const prompt = buildPolicyPrompt(ctx);
  const text = await generateAutomatedText(ctx, prompt, `Round ${input.round}: Moderator POLICY_CHALLENGE → ${input.poverInfo[target]?.label}`,
    'Moderator POLICY_CHALLENGE generation failed', 'Proceeding without POLICY_CHALLENGE intervention');
  if (!text || text.trim().length === 0) return;
  const parsed = parseJsonRobust(text) as Record<string, unknown>;
  const interventionText = typeof parsed.text === 'string' ? parsed.text : String(parsed.text ?? '');
  addAutomatedIntervention(ctx, interventionText, 'Automatic policymaker POLICY_CHALLENGE', { signal: 'policy_challenge_trigger', round: input.round });
  ctx.interventionBriefInjection = buildInterventionBriefInjection(ctx.activeIntervention!, input.poverInfo[ctx.responder!]?.label ?? ctx.responder!);
  ctx.callbacks.progress('debate', undefined, `Moderator: POLICY_CHALLENGE → ${input.poverInfo[target]?.label}`);
}

async function tryPolicyChallenge(ctx: ModeratorContext): Promise<boolean> {
  const { input } = ctx;
  const target = evaluatePolicyChallenge(ctx);
  if (!target) return false;
  buildPolicySelection(ctx, target);
  if (!ctx.engineValidation!.proceed) return true;
  await generatePolicyText(ctx, target);
  return true;
}

function applyCruxCandidate(ctx: ModeratorContext, cruxCandidate: any): void {
  const { input, callbacks } = ctx;
  const targetPov = cruxCandidate.speakersInvolved[0] as Exclude<SpeakerId, 'user'>;
  ctx.responder = targetPov;
  ctx.focusPoint = `Address this unresolved crux directly: ${cruxCandidate.description}`;
  ctx.addressing = targetPov;
  ctx.selectionResultObj = {
    responder: targetPov, addressing: targetPov as SpeakerId, focus_point: ctx.focusPoint, agreement_detected: false,
    intervene: true, suggested_move: 'CRUX_FOCUS' as InterventionMove, target_debater: targetPov,
    trigger_reasoning: `CRUX_FOCUS: ${cruxCandidate.disagreementType} crux "${cruxCandidate.description}" engaged for ${cruxCandidate.roundsEngaged} rounds without resolution`,
  };
  ctx.engineValidation = validateRecommendation(ctx.selectionResultObj as SelectionResult, ctx.modState);
  if (!ctx.engineValidation.proceed) return;
  const text = buildCruxFocusInterventionText(cruxCandidate, input.poverInfo[targetPov]?.label ?? targetPov);
  addAutomatedIntervention(ctx, text, `CRUX_FOCUS: ${cruxCandidate.disagreementType} crux engaged ${cruxCandidate.roundsEngaged} rounds`,
    { signal: 'crux_focus_trigger', node_id: cruxCandidate.cruxId, round: input.round });
  ctx.interventionBriefInjection = buildInterventionBriefInjection(ctx.activeIntervention!, input.poverInfo[ctx.responder]?.label ?? ctx.responder);
  const existingFocused = getFocusedIds(ctx.modState);
  if (!existingFocused.includes(cruxCandidate.cruxId)) existingFocused.push(cruxCandidate.cruxId);
  ctx.modState.crux_focused_ids = existingFocused;
  callbacks.progress('debate', undefined, `Moderator: CRUX_FOCUS (${cruxCandidate.disagreementType}) → ${input.poverInfo[targetPov]?.label}`);
}

function tryCruxFocus(ctx: ModeratorContext): boolean {
  const { input, callbacks } = ctx;
  const cruxCandidate = input.cruxTracker
    ? detectCruxFocusTrigger(input.cruxTracker, input.round, ctx.modState, input.activePovers, input.claimTexts) : null;
  if (!cruxCandidate) return false;
  try {
  applyCruxCandidate(ctx, cruxCandidate);
  return true;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: 'Moderator CRUX_FOCUS generation failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    callbacks.warn('Moderator CRUX_FOCUS generation', err, 'Proceeding without CRUX_FOCUS intervention');
    return false;
  }
}

function gateEarlyAgreement(ctx: ModeratorContext): void {
  const { input } = ctx;
  const MIN_ROUNDS_FOR_AGREEMENT = 4;
  const statementsCount = (input.transcript as TranscriptEntry[]).filter(e => e.type === 'statement').length;
  const roundsCompleted = Math.floor(statementsCount / Math.max(1, input.activePovers.length));
  if (roundsCompleted >= MIN_ROUNDS_FOR_AGREEMENT) return;
  ctx.agreementDetected = false;
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'agreement-gate', level: 'info', message: `Agreement overridden: too early (round ${roundsCompleted} < ${MIN_ROUNDS_FOR_AGREEMENT})` });
}

function gatePhaseAgreement(ctx: ModeratorContext): void {
  if (!ctx.agreementDetected || ctx.input.phase === 'concluding') return;
  ctx.agreementDetected = false;
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'agreement-gate', level: 'info', message: `Agreement overridden: phase is '${ctx.input.phase}', not 'concluding'` });
}

function gateCommitmentAgreement(ctx: ModeratorContext): void {
  const { input } = ctx;
  if (!ctx.agreementDetected || !input.commitments) return;
  const poversWithConcessions = input.activePovers.filter(p => {
    const c = input.commitments![p];
    return c && Array.isArray(c.conceded) && c.conceded.length > 0;
  });
  if (poversWithConcessions.length >= 2) return;
  ctx.agreementDetected = false;
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'agreement-gate', level: 'info', message: `Agreement overridden: only ${poversWithConcessions.length} debater(s) have conceded (need 2+)` });
}

function gateOutstandingAgreement(ctx: ModeratorContext): void {
  const { input } = ctx;
  if (!ctx.agreementDetected || !input.unansweredLedger || input.unansweredLedger.length === 0) return;
  const outstanding = input.unansweredLedger.filter(u => u.addressed_round == null);
  if (outstanding.length === 0) return;
  ctx.agreementDetected = false;
  getGlobalRecorder()?.record({ type: 'debate.moderate', component: 'agreement-gate', level: 'info', message: `Agreement overridden: ${outstanding.length} unanswered claim(s) outstanding` });
}

function applyAgreementGate(ctx: ModeratorContext): void {
  const { input } = ctx;
  if (!ctx.agreementDetected) return;
  gateEarlyAgreement(ctx);
  gatePhaseAgreement(ctx);
  gateCommitmentAgreement(ctx);
  gateOutstandingAgreement(ctx);
}

function buildLabelMap(input: ModeratorSelectionInput): Record<string, Exclude<SpeakerId, 'user'>> {
  const labelMap: Record<string, Exclude<SpeakerId, 'user'>> = {};
  for (const p of input.activePovers) {
    labelMap[p] = p;
    labelMap[input.poverInfo[p].label.toLowerCase()] = p;
    labelMap[input.poverInfo[p].label] = p;
  }
  return labelMap;
}

function assignSelectionResult(ctx: ModeratorContext, parsed: Record<string, unknown>, labelMap: Record<string, Exclude<SpeakerId, 'user'>>): void {
  const { input } = ctx;
  ctx.selectionResultObj = {
    responder: ctx.responder ?? input.activePovers[0], addressing: (ctx.addressing as SpeakerId | 'general') ?? 'general',
    focus_point: ctx.focusPoint, agreement_detected: ctx.agreementDetected,
    drift_detected: !!parsed.drift_detected, intervene: !!parsed.intervene,
    suggested_move: parsed.suggested_move as InterventionMove | undefined,
    target_debater: labelMap[String(parsed.target_debater ?? '').toLowerCase()] ?? undefined,
    trigger_reasoning: parsed.trigger_reasoning as string | undefined,
    trigger_evidence: parsed.trigger_evidence as SelectionResult['trigger_evidence'] | undefined,
    dialectical_diagnostic: (input.moderatorMode === 'talmudic' || input.moderatorMode === 'socratic')
      ? parseDialecticalDiagnostic(parsed.dialectical_diagnostic, ctx.focusPoint) : undefined,
  };
}

function buildSelectionResult(ctx: ModeratorContext, parsed: Record<string, unknown>): void {
  const { input } = ctx;
  const labelMap = buildLabelMap(input);
  ctx.responder = labelMap[String(parsed.responder ?? '').toLowerCase()] ?? null;
  ctx.focusPoint = (parsed.focus_point as string) ?? ctx.focusPoint;
  ctx.addressing = (parsed.addressing as string) ?? 'general';
  ctx.agreementDetected = !!parsed.agreement_detected;
  applyAgreementGate(ctx);
  assignSelectionResult(ctx, parsed, labelMap);
}

async function generateSelection(ctx: ModeratorContext): Promise<boolean> {
  const { input, callbacks } = ctx;
  const topicAnchoringBlock = buildTopicAnchoringBlock(input.resolution, input.resolutionClauses, input.topicDriftState);
  ctx.selectionPrompt = moderatorSelectionPrompt(
    formatRecentTranscript(input.transcript as TranscriptEntry[], 8, input.contextSummaries, { includeTaxonomyRefs: false }),
    input.activePovers.map(p => input.poverInfo[p].label),
    ctx.edgeContext + ctx.anContext + ctx.qbafContext + ctx.ledgerHint + ctx.specifyHint + ctx.gapHint,
    ctx.triggerBlock, ctx.recentScheme ?? undefined, ctx.metaphorReframe, input.phase, input.audience,
    input.sourceDocSummary, topicAnchoringBlock, input.moderatorMode,
  );
  const selectionStart = Date.now();
  ctx.selectionText = await callbacks.generate(
    ctx.selectionPrompt, input.model, { temperature: DEFAULT_TEMPERATURE, timeoutMs: moderatorTimeoutMs(input.model) },
    `Round ${input.round}: Moderator selection`,
  );
  ctx.selectionElapsed = Date.now() - selectionStart;
  if (callbacks.isAborted?.()) {
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'orchestration', level: 'info', message: `Round ${input.round}: Moderator selection aborted after generate` });
    ctx.earlyReturnResult = buildEarlyReturn(ctx.modState, ctx.healthScore, input.activePovers[0], input.poverInfo);
    return false;
  }
  return true;
}

async function evaluateRevoiceEmbedding(ctx: ModeratorContext, text: string, originalClaimText: string) {
  const { input, callbacks } = ctx;
  const [origVec, revoicedVec] = await Promise.all([
    callbacks.computeEmbedding!(originalClaimText.slice(0, 300)), callbacks.computeEmbedding!(text.slice(0, 300)),
  ]);
  const gateResult = runPropositionalGate({
    originalText: originalClaimText, revoicedText: text, originalEmbedding: origVec,
    revoicedEmbedding: revoicedVec, taxonomyEmbeddings: input.nodeEmbeddings!,
    anNodes: input.argumentNetwork?.nodes ?? [], currentRound: input.round,
  });
  getGlobalRecorder()?.record({
    type: 'debate.moderate', component: 'revoice-gate', level: 'info',
    message: `REVOICE gate ${gateResult.passed ? 'passed' : 'failed'}: anchor=${gateResult.anchor_source}, overlap=${gateResult.taxonomy_overlap.overlap_count}/3`,
    data: gateResult,
  });
  return gateResult;
}

function downgradeRevoice(ctx: ModeratorContext, gateResult: any, originalClaimText: string): { text: string; validation: EngineValidationResult } {
  const { callbacks } = ctx;
  callbacks.progress('debate', undefined,
    `Moderator: REVOICE gate failed (${gateResult.entity_preservation.missing_entities.concat(gateResult.entity_preservation.missing_thresholds).join(', ') || 'anchor mismatch'}), downgrading to CHECK`);
  return {
    text: `I want to make sure I understand your point — ${originalClaimText}`,
    validation: { ...ctx.engineValidation!, validated_move: 'CHECK' as InterventionMove, validated_family: 'repair' as import('./types.js').InterventionFamily },
  };
}

async function applyRevoiceGate(ctx: ModeratorContext, text: string, originalClaimText: string): Promise<{ text: string; validation: EngineValidationResult }> {
  const { input, callbacks } = ctx;
  if (!originalClaimText || !callbacks.computeEmbedding || !input.nodeEmbeddings) return { text, validation: ctx.engineValidation! };
  try {
    const gateResult = await evaluateRevoiceEmbedding(ctx, text, originalClaimText);
    if (gateResult.passed) return { text, validation: ctx.engineValidation! };
    return downgradeRevoice(ctx, gateResult, originalClaimText);
  } catch (gateErr) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'revoice-gate', level: 'warn', message: 'REVOICE gate failed — proceeding without gate', error: { name: (gateErr as Error).name ?? 'Error', message: String(gateErr), stack: (gateErr as Error).stack } });
    return { text, validation: ctx.engineValidation! };
  }
}

function buildStage2Prompt(ctx: ModeratorContext): string {
  const { input } = ctx;
  return moderatorInterventionPrompt(
    ctx.engineValidation!.validated_move, ctx.engineValidation!.validated_family,
    input.poverInfo[ctx.engineValidation!.validated_target]?.label ?? ctx.engineValidation!.validated_target,
    ctx.selectionResultObj.trigger_reasoning ?? '', ctx.selectionResultObj.trigger_evidence?.source_claim,
    formatRecentTranscript(input.transcript as TranscriptEntry[], 4, input.contextSummaries, { includeTaxonomyRefs: false }),
    input.audience, input.sourceDocSummary, input.resolution, input.resolutionClauses,
  );
}

async function generateStage2Text(ctx: ModeratorContext): Promise<string | null> {
  const { input, callbacks } = ctx;
  try {
    return await callbacks.generate(
      buildStage2Prompt(ctx), input.model, { temperature: DEFAULT_TEMPERATURE, timeoutMs: moderatorTimeoutMs(input.model) },
      `Round ${input.round}: Moderator intervention (${ctx.engineValidation!.validated_move})`,
    );
  } catch (stage2Err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'orchestration', level: 'warn', message: 'Moderator Stage 2 intervention generation failed', error: { name: (stage2Err as Error).name ?? 'Error', message: String(stage2Err), stack: (stage2Err as Error).stack } });
    callbacks.warn('Moderator Stage 2 generation', stage2Err, 'Proceeding without intervention');
    return null;
  }
}

async function applyStage2Revoice(ctx: ModeratorContext, interventionText: string, originalClaimText: string) {
  const gated = await applyRevoiceGate(ctx, interventionText, originalClaimText);
  return { text: gated.text, validation: gated.validation };
}

function recordStage2Progress(ctx: ModeratorContext): void {
  const { input, callbacks } = ctx;
  ctx.responder = ctx.engineValidation!.validated_target as Exclude<SpeakerId, 'user'>;
  ctx.interventionBriefInjection = buildInterventionBriefInjection(ctx.activeIntervention!, input.poverInfo[ctx.responder]?.label ?? ctx.responder);
  callbacks.progress('debate', undefined, `Moderator: ${ctx.activeIntervention!.move} → ${input.poverInfo[ctx.responder]?.label}`);
}

function finalizeStage2(ctx: ModeratorContext, stage2Parsed: Record<string, unknown>, interventionText: string, effectiveValidation: EngineValidationResult): void {
  const { input } = ctx;
  if (!interventionText || interventionText.trim().length === 0) return;
  addAutomatedIntervention(ctx, interventionText, ctx.selectionResultObj.trigger_reasoning ?? 'Engine-validated intervention', {
    signal: ctx.selectionResultObj.trigger_evidence?.signal_name,
    claim: ctx.selectionResultObj.trigger_evidence?.source_claim,
    round: ctx.selectionResultObj.trigger_evidence?.source_round ?? undefined,
  }, stage2Parsed.original_claim_text as string | undefined, effectiveValidation);
  recordStage2Progress(ctx);
}

async function completeStage2Intervention(ctx: ModeratorContext, stage2Text: string): Promise<void> {
  const { input, callbacks } = ctx;
  const stage2Parsed = parseJsonRobust(stage2Text) as Record<string, unknown>;
  let interventionText = typeof stage2Parsed.text === 'string' ? stage2Parsed.text : String(stage2Parsed.text ?? stage2Text);
  let effectiveValidation = ctx.engineValidation!;
  if (ctx.engineValidation!.validated_move === 'REVOICE' && interventionText?.trim()) {
    const originalClaimText = typeof stage2Parsed.original_claim_text === 'string' ? stage2Parsed.original_claim_text : '';
    const gated = await applyStage2Revoice(ctx, interventionText, originalClaimText);
    interventionText = gated.text;
    effectiveValidation = gated.validation;
  }
  finalizeStage2(ctx, stage2Parsed, interventionText, effectiveValidation);
}

async function generateValidatedIntervention(ctx: ModeratorContext): Promise<void> {
  const { input, callbacks } = ctx;
  if (!ctx.selectionResultObj.intervene) return;
  ctx.engineValidation = validateRecommendation(ctx.selectionResultObj as SelectionResult, ctx.modState);
  if (ctx.engineValidation.proceed) recordEnginePin(ctx.selectionResultObj, ctx.modState);
  if (!ctx.engineValidation.proceed) return;
  const stage2Text = await generateStage2Text(ctx);
  if (!stage2Text) return;
  if (callbacks.isAborted?.()) {
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'orchestration', level: 'info', message: `Round ${input.round}: Moderator intervention aborted after generate` });
    ctx.earlyReturnResult = buildEarlyReturn(ctx.modState, ctx.healthScore, input.activePovers[0], input.poverInfo);
    return;
  }
  await completeStage2Intervention(ctx, stage2Text);
}

function selectFinalResponder(ctx: ModeratorContext): void {
  const { input } = ctx;
  const lastSpeakerEntry = [...input.transcript].reverse().find(
    (e) => (e.type === 'statement' || e.type === 'opening') && e.speaker !== 'user' && e.speaker !== 'system' && e.speaker !== 'moderator',
  );
  const lastSpeaker = lastSpeakerEntry?.speaker as Exclude<SpeakerId, 'user'> | undefined;
  if (input.round >= 3 && !ctx.activeIntervention) {
    const counts = input.activePovers.map(p => ctx.turnCounts[p] ?? 0);
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    const threshold = Math.max(1, Math.floor(mean * 0.5));
    const underrepresented = input.activePovers.filter(p => (ctx.turnCounts[p] ?? 0) < threshold && p !== lastSpeaker);
    if (underrepresented.length > 0) ctx.responder = underrepresented[0] as Exclude<SpeakerId, 'user'>;
  }
  if (!ctx.responder || !input.activePovers.includes(ctx.responder) || (ctx.responder === lastSpeaker && !ctx.activeIntervention)) {
    const alternatives = input.activePovers.filter(p => p !== lastSpeaker);
    if (alternatives.length > 0) {
      const lastSpoke = new Map<string, number>();
      input.transcript.forEach((e, i) => {
        if (e.speaker !== 'user' && e.speaker !== 'system' && e.speaker !== 'moderator') lastSpoke.set(e.speaker, i);
      });
      ctx.responder = alternatives.reduce((best, p) =>
        (lastSpoke.get(p) ?? -1) < (lastSpoke.get(best) ?? -1) ? p : best,
      );
    } else {
      ctx.responder = input.activePovers[0];
    }
  }
}

function buildSelectionDiagnostics(ctx: ModeratorContext): ModeratorSelectionResult['diagnostics'] {
  return {
    selectionPrompt: ctx.selectionPrompt, selectionResponse: ctx.selectionText, selectionElapsed: ctx.selectionElapsed,
    edgeContextLength: ctx.edgeContext.length, anContextLength: ctx.anContext.length,
    qbafContextLength: ctx.qbafContext.length, edgesUsed: ctx.edgesUsed,
    recentScheme: ctx.recentScheme, metaphorReframeOffered: ctx.metaphorReframe?.source ?? null,
  };
}

function finalizeSelection(ctx: ModeratorContext): ModeratorSelectionResult {
  selectFinalResponder(ctx);
  return {
    responder: ctx.responder!, focusPoint: ctx.focusPoint, addressing: ctx.addressing,
    agreementDetected: ctx.agreementDetected, selectionResult: ctx.selectionResultObj,
    intervention: ctx.activeIntervention, engineValidation: ctx.engineValidation,
    interventionBriefInjection: ctx.interventionBriefInjection, modState: ctx.modState,
    healthScore: ctx.healthScore, diagnostics: buildSelectionDiagnostics(ctx),
    selectionParseError: ctx.selectionParseError, earlyReturn: false,
  };
}

function handleAgreement(ctx: ModeratorContext): ModeratorSelectionResult {
  const { input } = ctx;
  ctx.callbacks.addEntry({
    type: 'system', speaker: 'system',
    content: `[Round ${input.round}] Moderator detected broad agreement. ${ctx.focusPoint ? `Focus: ${ctx.focusPoint}` : ''}`,
    taxonomy_refs: [],
  });
  updateModeratorState(ctx.modState, undefined, {
    proceed: false, validated_move: ctx.selectionResultObj.suggested_move ?? ('PIN' as InterventionMove),
    validated_family: 'elicitation', validated_target: ctx.responder ?? input.activePovers[0],
  }, input.round, input.phase);
  return {
    responder: ctx.responder ?? input.activePovers[0], focusPoint: ctx.focusPoint,
    addressing: ctx.addressing, agreementDetected: true, selectionResult: ctx.selectionResultObj,
    interventionBriefInjection: '', modState: ctx.modState, healthScore: ctx.healthScore,
    diagnostics: buildSelectionDiagnostics(ctx), earlyReturn: true,
  };
}

function applyFloorAndDormancy(ctx: ModeratorContext): void {
  const { input } = ctx;
  ctx.selectionResultObj = applyEngineFloor(ctx.selectionResultObj, {
    round: input.round, phase: input.phase, moderatorMode: input.moderatorMode,
    dialecticalStyle: input.dialecticalStyle, responder: ctx.selectionResultObj.responder ?? input.activePovers[0],
    convergenceSignals: input.convergenceSignals ?? [], unansweredLedger: input.unansweredLedger ?? [],
    modState: ctx.modState, labelOf: id => input.poverInfo[id]?.label ?? id,
  });
  checkModeratorDormancy(ctx.modState, input.phase);
}

async function runLlmSelection(ctx: ModeratorContext): Promise<ModeratorSelectionResult | null> {
  if (!await generateSelection(ctx)) return ctx.earlyReturnResult;
  try {
    const parsed = parseJsonRobust(ctx.selectionText) as Record<string, unknown>;
    buildSelectionResult(ctx, parsed);
    if (ctx.agreementDetected) return handleAgreement(ctx);
    applyFloorAndDormancy(ctx);
    await generateValidatedIntervention(ctx);
    if (ctx.earlyReturnResult) return ctx.earlyReturnResult;
  } catch (err) {
    ctx.selectionParseError = err;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'orchestration', level: 'warn', message: 'Moderator selection parse failed — falling back to least-recently-spoken', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    ctx.callbacks.warn('Parsing moderator selection', err, 'Falling back to least-recently-spoken debater');
  }
  return null;
}

export async function runModeratorSelection(
  input: ModeratorSelectionInput,
  callbacks: ModeratorSelectionCallbacks,
): Promise<ModeratorSelectionResult> {
  const ctx: ModeratorContext = {
    input, callbacks, modState: input.existingModState ? { ...input.existingModState } : initModeratorState(input.totalRounds, input.activePovers),
    turnCounts: {}, healthScore: undefined as unknown as DebateHealthScore,
    edgeContext: '', anContext: '', qbafContext: '', ledgerHint: '', specifyHint: '', gapHint: '',
    recentScheme: null, metaphorReframe: null, triggerBlock: '', concludingTarget: null,
    responder: null, focusPoint: 'Continue the discussion', addressing: 'general', agreementDetected: false,
    selectionResultObj: {}, interventionBriefInjection: '', selectionPrompt: '', selectionText: '', selectionElapsed: 0,
  };
  prepareModerator(ctx);
  if (await tryConcludingCommit(ctx)) return finalizeSelection(ctx);
  if (await tryPolicyChallenge(ctx)) return finalizeSelection(ctx);
  if (tryCruxFocus(ctx)) return finalizeSelection(ctx);
  const early = await runLlmSelection(ctx);
  return early ?? finalizeSelection(ctx);
}

function buildEarlyReturn(
  modState: ModeratorState,
  healthScore: DebateHealthScore,
  fallbackResponder: Exclude<SpeakerId, 'user'>,
  _poverInfo: Record<string, { label: string }>,
): ModeratorSelectionResult {
  return {
    responder: fallbackResponder,
    focusPoint: '',
    addressing: 'general',
    agreementDetected: false,
    selectionResult: {},
    interventionBriefInjection: '',
    modState,
    healthScore,
    diagnostics: {
      selectionPrompt: '', selectionResponse: '', selectionElapsed: 0,
      edgeContextLength: 0, anContextLength: 0, qbafContextLength: 0,
    },
    earlyReturn: true,
  };
}


// ══════════════════════════════════════════════════════════
// Stage 2: Turn execution with validation retry loop
// ══════════════════════════════════════════════════════════

export interface TurnRetryCallbacks {
  runPipeline: (input: TurnPipelineInput) => Promise<TurnPipelineResult>;
  assembleResult: (result: TurnPipelineResult) => { statement: string; taxonomyRefs: TaxonomyRef[]; meta: PoverResponseMeta };
  callJudge: (prompt: string, label: string) => Promise<string>;
  callJudgeFallback?: (prompt: string, label: string) => Promise<string>;
  isAborted?: () => boolean;
}

export interface TurnRetryInput {
  pipelineInput: TurnPipelineInput;
  validationConfig?: TurnValidationConfig;
  model: string;
  speaker: SpeakerId;
  round: number;
  priorTurns: TranscriptEntry[];
  recentTurns: TranscriptEntry[];
  knownNodeIds: ReadonlySet<string>;
  policyIds: ReadonlySet<string>;
  audience?: DebateAudience;
  pendingIntervention?: ModeratorIntervention;
}

export interface TurnRetryResult {
  statement: string;
  taxonomyRefs: TaxonomyRef[];
  meta: PoverResponseMeta;
  validation: TurnValidation;
  attempts: TurnAttempt[];
  pipelineResult: TurnPipelineResult;
  aborted: boolean;
}

interface TurnRetryContext {
  [key: string]: any;
  input: TurnRetryInput;
  callbacks: TurnRetryCallbacks;
  vConfig: ReturnType<typeof resolveTurnValidationConfig>;
  attempts: TurnAttempt[];
  bestScore: number;
  bestStatement: string;
  bestTaxonomyRefs: TaxonomyRef[];
  bestMeta: PoverResponseMeta;
  bestValidation: TurnValidation | null;
  bestPipelineResult: TurnPipelineResult | null;
  pipelineResult: TurnPipelineResult;
  statement: string;
  taxonomyRefs: TaxonomyRef[];
  meta: PoverResponseMeta;
  validation: TurnValidation;
  attemptIdx: number;
  currentInputHints?: string[];
}

async function runInitialPipeline(ctx: TurnRetryContext): Promise<TurnPipelineResult> {
  const { input, callbacks, vConfig } = ctx;
  let pipelineError: Error | null = null;
  for (let pipelineAttempt = 0; pipelineAttempt <= vConfig.maxRetries; pipelineAttempt++) {
    try {
      return await callbacks.runPipeline(input.pipelineInput);
    } catch (err) {
      pipelineError = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'orchestration', level: 'warn', message: `Pipeline attempt ${pipelineAttempt + 1} failed`, error: { name: pipelineError.name, message: pipelineError.message, stack: pipelineError.stack } });
      if ((err as { limitType?: string })?.limitType === 'tokens_per_day') break;
      if (pipelineAttempt < vConfig.maxRetries) console.warn(`[orchestration] Pipeline attempt ${pipelineAttempt + 1} failed: ${pipelineError.message.slice(0, 100)}. Retrying...`);
    }
  }
  throw pipelineError ?? new Error('Pipeline failed after retries');
}

function formatEvidenceLines(facts: Array<{ claim?: string; doc_id?: string }>, kps: Array<{ point?: string; doc_id?: string }>): string[] {
  const lines: string[] = [];
  for (const f of facts) lines.push(`- Fact: "${f.claim?.slice(0, 100)}" (${f.doc_id})`);
  for (const kp of kps) lines.push(`- Key point: "${kp.point?.slice(0, 100)}" (${kp.doc_id})`);
  return lines;
}

function buildJudgeEvidenceContext(pipelineResult: TurnPipelineResult): string | undefined {
  const evidenceWp = pipelineResult.stage_diagnostics.find(s => s.stage === 'evidence')?.work_product as Record<string, unknown> | undefined;
  if (!evidenceWp) return undefined;
  const facts = (evidenceWp.facts as Array<{ claim?: string; doc_id?: string }>) ?? [];
  const kps = (evidenceWp.keyPoints as Array<{ point?: string; doc_id?: string }>) ?? [];
  if (facts.length === 0 && kps.length === 0) return undefined;
  return formatEvidenceLines(facts, kps).join('\n');
}

function isCitationBankValidated(pipelineResult: TurnPipelineResult): boolean {
  const draftDiag = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
  const citationRes = (draftDiag as Record<string, unknown> | undefined)?.citation_resolution as { bank_size?: number; warnings?: string[] } | undefined;
  return citationRes != null && citationRes.bank_size != null && citationRes.bank_size > 0 && (citationRes.warnings?.length ?? 0) === 0;
}

async function validateCurrentAttempt(ctx: TurnRetryContext): Promise<void> {
  const { input, callbacks, vConfig, pipelineResult } = ctx;
  ctx.validation = await validateTurn({
    statement: ctx.statement, taxonomyRefs: ctx.taxonomyRefs, meta: ctx.meta,
    phase: input.pipelineInput.phase, speaker: input.speaker, round: input.round,
    priorTurns: input.priorTurns, recentTurns: input.recentTurns, knownNodeIds: input.knownNodeIds,
    policyIds: input.policyIds, audience: input.audience, config: vConfig,
    callJudge: callbacks.callJudge, callJudgeFallback: callbacks.callJudgeFallback,
    pendingIntervention: input.pendingIntervention,
    citationBankValidated: isCitationBankValidated(pipelineResult),
    evidenceContext: buildJudgeEvidenceContext(pipelineResult),
  });
}

function analyzeAttemptHints(ctx: TurnRetryContext): HintEffectiveness[] | undefined {
  const { attempts, attemptIdx, validation, pipelineResult } = ctx;
  if (attemptIdx === 0 || attempts.length === 0) return undefined;
  const prevAttempt = attempts[attempts.length - 1];
  const prevHints = prevAttempt.validation.repairHints ?? [];
  if (prevHints.length === 0) return undefined;
  const draftDiag = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
  const result = analyzeHintEffectiveness(
    prevHints, prevAttempt.raw_response ?? '', draftDiag?.raw_response ?? '',
    prevAttempt.validation.process_reward ?? 0, validation.process_reward ?? 0, prevAttempt.validation,
  );
  const fixed = result.filter(h => h.resolution === 'fixed').length;
  const ignored = result.filter(h => h.resolution === 'ignored').length;
  const worse = result.filter(h => h.resolution === 'made_worse').length;
  console.log(`[orchestration] Hint effectiveness: ${fixed} fixed, ${ignored} ignored, ${worse} worse out of ${result.length} hints`);
  return result;
}

function updateBestAttempt(ctx: TurnRetryContext): void {
  const currentScore = ctx.validation.process_reward ?? 0;
  if (currentScore <= ctx.bestScore) return;
  ctx.bestScore = currentScore;
  ctx.bestStatement = ctx.statement;
  ctx.bestTaxonomyRefs = ctx.taxonomyRefs;
  ctx.bestMeta = ctx.meta;
  ctx.bestValidation = ctx.validation;
  ctx.bestPipelineResult = ctx.pipelineResult;
}

function recordAttempt(ctx: TurnRetryContext): void {
  const { attemptIdx, input, pipelineResult, validation } = ctx;
  const hintEffectiveness = analyzeAttemptHints(ctx);
  const draftDiag = pipelineResult.stage_diagnostics.find(s => s.stage === 'draft');
  ctx.attempts.push({
    attempt: attemptIdx, model: input.model, prompt_delta: '', raw_response: draftDiag?.raw_response ?? '',
    response_time_ms: pipelineResult.total_time_ms, validation,
    stage_diagnostics: pipelineResult.stage_diagnostics, hint_effectiveness: hintEffectiveness,
    input_repair_hints: ctx.currentInputHints,
  });
  updateBestAttempt(ctx);
}

function shouldRetryAttempt(ctx: TurnRetryContext): boolean {
  const { input, validation, attemptIdx, vConfig } = ctx;
  const actionableHints = filterActionableHints(validation.repairHints ?? []);
  const hasActionableFeedback = actionableHints.length > 0;
  const shouldRetry = validation.outcome === 'retry' && hasActionableFeedback;
  const currentScore = validation.process_reward ?? 0;
  getGlobalRecorder()?.record({
    type: 'turn.orchestration.retry_decision', component: 'orchestration', level: 'info',
    message: `Retry decision: ${shouldRetry ? 'RETRY' : 'ACCEPT'} (attempt=${attemptIdx}, score=${currentScore.toFixed(3)}, judge=${validation.judge_quality_score?.toFixed(2) ?? 'n/a'}, trigger=${validation.retry_trigger})`,
    data: {
      attempt: attemptIdx, process_reward: currentScore, best_score: ctx.bestScore,
      stageA_score: validation.stageA_score, judge_quality_score: validation.judge_quality_score,
      judge_recommend: validation.judge_recommend, score_threshold: validation.score_threshold,
      retry_trigger: validation.retry_trigger, outcome: validation.outcome, should_retry: shouldRetry,
      max_retries: vConfig.maxRetries, total_hints: validation.repairHints?.length ?? 0,
      actionable_hints: actionableHints.length, hint_texts: actionableHints.slice(0, 3),
    },
  });
  ctx.currentInputHints = [...actionableHints];
  return shouldRetry;
}

function buildFrozenRetryInput(ctx: TurnRetryContext): TurnPipelineInput {
  const { input, pipelineResult } = ctx;
  const actionableHints = ctx.currentInputHints!;
  const citeHints = actionableHints.filter(h => classifyHintTarget(h) === 'cite');
  const draftHints = actionableHints.filter(h => classifyHintTarget(h) !== 'cite');
  const isCiteOnly = draftHints.length === 0;
  const hadSuccessfulMicroFix = pipelineResult.stage_diagnostics.some(
    d => d.stage === 'micro-fix' && (d.work_product as Record<string, unknown>)?.success === true,
  );
  const hasRealDraftHints = actionableHints.some(h => classifyHintTarget(h) === 'draft');
  const preserveMicroFix = hadSuccessfulMicroFix && !hasRealDraftHints;
  const freezeDraft = isCiteOnly || preserveMicroFix;
  if (preserveMicroFix) {
    getGlobalRecorder()?.record({
      type: 'turn.micro-fix-preserved', component: 'orchestration', level: 'info',
      message: 'Preserving micro-fixed draft across outer retry — retry trigger is not draft-structural',
      data: { attempt: ctx.attemptIdx, hint_targets: actionableHints.map(h => classifyHintTarget(h)) },
    });
  }
  const frozenStageIds = new Set<string>(['brief', 'plan', 'evidence', 'micro-fix']);
  if (freezeDraft) frozenStageIds.add('draft');
  ctx.carriedDiags = pipelineResult.stage_diagnostics.filter(s => frozenStageIds.has(s.stage));
  return {
    ...input.pipelineInput,
    repairHints: freezeDraft ? citeHints : actionableHints,
    frozenBrief: pipelineResult.brief, frozenPlan: pipelineResult.plan,
    frozenDraft: freezeDraft ? pipelineResult.draft : undefined,
    frozenEvidenceBlock: pipelineResult.evidenceBlock,
  };
}

async function runFrozenRetry(ctx: TurnRetryContext): Promise<boolean> {
  const { callbacks } = ctx;
  ctx.attemptIdx += 1;
  try {
    const retryInput = buildFrozenRetryInput(ctx);
    ctx.pipelineResult = await callbacks.runPipeline(retryInput);
    ctx.pipelineResult.stage_diagnostics = [...ctx.carriedDiags, ...ctx.pipelineResult.stage_diagnostics];
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'orchestration', level: 'warn', message: `Pipeline retry ${ctx.attemptIdx} failed`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn(`[orchestration] Pipeline retry ${ctx.attemptIdx} failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    return false;
  }
  if (callbacks.isAborted?.()) {
    getGlobalRecorder()?.record({ type: 'debate.lifecycle', component: 'orchestration', level: 'info', message: `Turn retry loop aborted after attempt ${ctx.attemptIdx}` });
    ctx.abortedResult = { statement: ctx.statement, taxonomyRefs: ctx.taxonomyRefs, meta: ctx.meta, validation: ctx.validation, attempts: ctx.attempts, pipelineResult: ctx.pipelineResult, aborted: true };
    return false;
  }
  const assembled = callbacks.assembleResult(ctx.pipelineResult);
  ctx.statement = assembled.statement;
  ctx.taxonomyRefs = assembled.taxonomyRefs;
  ctx.meta = assembled.meta;
  return true;
}

function finalizeTurnResult(ctx: TurnRetryContext): TurnRetryResult {
  const { bestValidation, bestScore, validation } = ctx;
  if (bestValidation && bestScore > (validation.process_reward ?? 0)) {
    console.log(`[orchestration] Using best attempt (score ${bestScore.toFixed(2)}) instead of last attempt (score ${(validation.process_reward ?? 0).toFixed(2)})`);
    return {
      statement: ctx.bestStatement, taxonomyRefs: ctx.bestTaxonomyRefs, meta: ctx.bestMeta,
      validation: bestValidation, attempts: ctx.attempts, pipelineResult: ctx.bestPipelineResult ?? ctx.pipelineResult, aborted: false,
    };
  }
  return {
    statement: ctx.statement, taxonomyRefs: ctx.taxonomyRefs, meta: ctx.meta,
    validation, attempts: ctx.attempts, pipelineResult: ctx.pipelineResult, aborted: false,
  };
}

export async function executeTurnWithRetry(
  input: TurnRetryInput,
  callbacks: TurnRetryCallbacks,
): Promise<TurnRetryResult> {
  console.log(`[orchestration] *** executeTurnWithRetry ENTERED for ${input.speaker} round ${input.round} ***`);
  const pipelineResult = await runInitialPipeline({ input, callbacks, vConfig: resolveTurnValidationConfig(input.validationConfig) } as TurnRetryContext);
  if (callbacks.isAborted?.()) {
    const a = callbacks.assembleResult(pipelineResult);
    return { ...a, validation: SKIPPED_VALIDATION, attempts: [], pipelineResult, aborted: true };
  }
  const assembled = callbacks.assembleResult(pipelineResult);
  const ctx: TurnRetryContext = {
    input, callbacks, vConfig: resolveTurnValidationConfig(input.validationConfig), attempts: [],
    bestScore: -1, bestStatement: '', bestTaxonomyRefs: [], bestMeta: {} as PoverResponseMeta,
    bestValidation: null, bestPipelineResult: null, pipelineResult,
    statement: assembled.statement, taxonomyRefs: assembled.taxonomyRefs, meta: assembled.meta,
    validation: undefined as unknown as TurnValidation, attemptIdx: 0,
  };
  for (;;) {
    await validateCurrentAttempt(ctx);
    recordAttempt(ctx);
    if (!shouldRetryAttempt(ctx) || ctx.attemptIdx >= ctx.vConfig.maxRetries) break;
    if (!await runFrozenRetry(ctx)) break;
  }
  if (ctx.abortedResult) return ctx.abortedResult;
  return finalizeTurnResult(ctx);
}

/** Patterns identifying hints the debater cannot plausibly act on with the
 *  available evidence corpus. These typically demand empirical research the
 *  debater can't manufacture — cost-benefit data, retrospective program
 *  evaluations, technical feasibility studies, false-positive rates. Keep this
 *  list conservative: false positives (filtering an actually-actionable hint)
 *  are worse than false negatives (running an extra retry). */
const UNANSWERABLE_HINT_PATTERNS: RegExp[] = [
  /lacks?\s+(?:empirical\s+)?(?:evidence|case\s+stud|data|example|demonstrat)/i,
  /no\s+(?:empirical\s+)?(?:data|evidence)\s+(?:that|on|for|supporting)/i,
  /no\s+analysis\s+of\s+whether.*(?:achieved|reached|delivered)/i,
  /(?:false[- ]positive|false[- ]negative)\s+rates?/i,
  /(?:no\s+)?cost[- ]benefit\s+(?:data|analysis|evidence)/i,
  /scale\s+economics/i,
  /technical(?:ly)?\s+(?:vague|feasibility)\b.*\bwithout\s+(?:degrading|sacrificing|breaking)/i,
  /unclear\s+how.*without\s+degrading/i,
  /precedent\s+(?:validity|effectiveness)\s+unsubstantiated/i,
  // Citation bank-miss warnings — the scrub already handled these; retrying won't help.
  /not (?:found )?in (?:the )?(?:verified|citation) (?:sources|bank)/i,
  /ArXiv ID not in citation bank/i,
  /URL not in citation bank/i,
  /likely fabricated/i,
  /(?:fabricated|unverifiable)\s+(?:citation|reference|source)/i,
  /missing citation/i,
];

function filterActionableHints(hints: string[]): string[] {
  return hints.filter(h => {
    // Remove unanswerable hints (evidence the corpus doesn't have)
    if (UNANSWERABLE_HINT_PATTERNS.some(re => re.test(h))) return false;
    // Remove cite-targeted hints — they're actionable but by the cite stage, not draft.
    // Sending them to the draft retry wastes a retry attempt on something the draft can't fix.
    if (CITE_HINT_PATTERN.test(h)) return false;
    return true;
  });
}

/** Cite-specific hint pattern — matches hints targeting taxonomy_refs, policy_refs,
 *  relevance quality, and grounding_confidence (all addressed by the Cite stage). */
const CITE_HINT_PATTERN = /taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i;

/** Classify which pipeline stage a repair hint targets.
 *  Used by orchestration retry to determine which stages can be frozen. */
function classifyHintTarget(hint: string): 'cite' | 'draft' | 'judge' {
  if (CITE_HINT_PATTERN.test(hint)) return 'cite';
  // Judge-internal hints (score calibration, parse issues) aren't actionable by any stage
  if (/judge.*(?:parse|fail|error)|process_reward/i.test(hint)) return 'judge';
  return 'draft';
}

// ── Hint effectiveness analysis ──────────────────────────

/** Classify hint specificity based on text patterns. */
function classifySpecificity(hint: string): HintSpecificity {
  // Concrete: references a specific fragment, quotes text, names a specific fix
  if (/['"][^'"]{5,}['"]/.test(hint) || /cut off|truncat|missing|malformed|empty/.test(hint)) {
    return 'concrete';
  }
  // Structural: asks questions, identifies gaps that need judgment
  if (/\?|who\s|what\s|how\s|where\s|undefined|unspecified|lacks\s/.test(hint)) {
    return 'structural';
  }
  // Evaluative: states weakness without specific fix
  return 'evaluative';
}

/** Classify hint source based on position in the repairHints array and content. */
function classifySource(hint: string, errorIssues: string[], warningIssues: string[]): HintSource {
  if (errorIssues.includes(hint)) return 'validation_error';
  if (warningIssues.includes(hint)) return 'validation_warning';
  return 'judge_weakness';
}

/** Extract a quoted or referenced text fragment from a hint. */
function extractCitedFragment(hint: string): string | undefined {
  // Match quoted text: 'fragment' or "fragment"
  const quoted = hint.match(/['"]([^'"]{5,})['"]/);
  if (quoted) return quoted[1];
  // Match after colon: "Incomplete citation: 'evocation hazards'..."
  const afterColon = hint.match(/:\s*['"]?([A-Z][^.;]{10,})/);
  if (afterColon) return afterColon[1].trim();
  return undefined;
}

/** Extract hint category from prefix (QUALITY, DRAFT, STRUCTURAL, etc.). */
function extractCategory(hint: string): string {
  // Hints from the judge are typically prefixed by the pipeline
  if (/^\[?DRAFT\]?/i.test(hint)) return 'DRAFT';
  if (/^\[?QUALITY\]?/i.test(hint)) return 'QUALITY';
  if (/^\[?STRUCTURAL\]?/i.test(hint)) return 'STRUCTURAL';
  if (/paragraph|hedge|duplication/i.test(hint)) return 'DRAFT';
  if (/node|taxonomy|grounding/i.test(hint)) return 'STRUCTURAL';
  return 'QUALITY';
}

/**
 * Analyze the effectiveness of repair hints by comparing pre-retry and post-retry statements.
 * Called after each retry to assess whether the hints were addressed.
 */
function resolveHintResolution(citedFragment: string | undefined, fragmentPersists: boolean | undefined, scoreDelta: number): HintEffectiveness['resolution'] {
  if (citedFragment && fragmentPersists === false) return scoreDelta >= 0 ? 'fixed' : 'partially_fixed';
  if (citedFragment && fragmentPersists === true) return scoreDelta < -0.05 ? 'made_worse' : 'ignored';
  if (scoreDelta > 0.05) return 'fixed';
  if (scoreDelta > -0.02) return 'partially_fixed';
  if (scoreDelta < -0.05) return 'made_worse';
  return 'ignored';
}

function analyzeHintEffectiveness(
  hints: string[],
  preStatement: string,
  postStatement: string,
  preScore: number,
  postScore: number,
  preValidation: TurnValidation,
): HintEffectiveness[] {
  const preErrors = preValidation.dimensions.schema.issues.concat(
    preValidation.dimensions.grounding.issues,
  );
  const preWarnings: string[] = []; // warnings are mixed into repairHints

  return hints.map(hint => {
    const specificity = classifySpecificity(hint);
    const source = classifySource(hint, preErrors, preWarnings);
    const category = extractCategory(hint);
    const citedFragment = extractCitedFragment(hint);

    // Check if the cited fragment still appears in the retry
    let fragmentPersists: boolean | undefined;
    if (citedFragment) {
      const fragLower = citedFragment.toLowerCase();
      fragmentPersists = postStatement.toLowerCase().includes(fragLower);
    }

    const scoreDelta = postScore - preScore;
    const resolution = resolveHintResolution(citedFragment, fragmentPersists, scoreDelta);

    return {
      hint_text: hint,
      category,
      source,
      specificity,
      resolution,
      cited_fragment: citedFragment,
      fragment_persists: fragmentPersists,
      pre_score: Math.round(preScore * 100) / 100,
      post_score: Math.round(postScore * 100) / 100,
      score_delta: Math.round(scoreDelta * 100) / 100,
    };
  });
}

const SKIPPED_VALIDATION: TurnValidation = {
  outcome: 'skipped',
  process_reward: 1,
  dimensions: {
    schema: { pass: true, issues: [] },
    grounding: { pass: true, issues: [] },
    advancement: { pass: true, signals: [] },
    clarifies: { pass: true, signals: [] },
  },
  repairHints: [],
  clarifies_taxonomy: [],
  judge_used: false,
};
