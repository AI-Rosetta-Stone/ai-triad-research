// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's Stage 4 CITE, moved here unchanged from runTurn.ts and split so each step is a function: the
// attempt loop (announce, call by envelope or prompt, diagnostic, validation, retry marks), the weak-ref retry, and the
// cite_quality event. What it reads is the StageRun and CiteStageInputs; what it writes is the cite it returns,
// `run.stageDiags`, and the progress step (p/396#64). Characterization: #7887.

import type { PlanWorkProduct, CiteWorkProduct } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { validateCiteStage, isFillerRelevance } from '../turnValidator.js';
import { citeStagePrompt, citeRetryPrompt } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { citeStageEnvelope } from '../envelopes.js';
import { citeShortlistFor, refsOutsideShortlist } from './citeShortlist.js';
import { parseStageResponse } from './runTurn-stages.js';
import type { StageRun, StageTemperatures } from './stage-context.js';

/** What CITE reads besides the StageRun: the plan and its JSON, the draft JSON, the cite model and the temperatures. */
export interface CiteStageInputs {
  /** Set by citeStage: the CITE call's stage input with the taxonomy shortlist applied, and the ids it kept (t/2851). */
  shortlisted?: { stageInput: StageRun['stageInput']; keep?: ReadonlySet<string> };
  /** The BRIEF's JSON: its grounding node ids join the CITE shortlist when that is on (t/2851). */
  briefJson?: string;
  planJson: string;
  draftJson: string;
  plan: PlanWorkProduct;
  citeModel: string;
  temps: StageTemperatures;
}

type CiteParsed = ReturnType<typeof parseStageResponse<CiteWorkProduct>>;
type CiteCall = { citePromptText: string; citeRaw: string; citeUsage: { inputTokens: number; outputTokens: number } | undefined };
type WeakRefs = NonNullable<CiteWorkProduct['taxonomy_refs']>;

/** One attempt's progress event (the first attempt captures the step; retries re-use it) and its CITE-enter record. */
function announceCiteAttempt(run: StageRun, citeAttempt: number, citeStep: number): number {
  const { input, onProgress, totalStages } = run;
  onProgress?.('cite', `${input.label} is citing${citeAttempt > 0 ? ` (retry ${citeAttempt})` : ''}...`, citeAttempt === 0 ? { step: (citeStep = run.nextStep()), total: totalStages } : { step: citeStep, total: totalStages });
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info',
    speaker: input.label,
    message: `${input.label} entering CITE stage (attempt ${citeAttempt})`,
    data: { stage: 'cite', action: 'enter', attempt: citeAttempt },
  });
  return citeStep;
}

/** The cite call through the envelope generator; the repair hints go into the envelope. */
async function requestCiteViaEnvelope(run: StageRun, d: CiteStageInputs, citeRepairHints: string[]): Promise<CiteCall> {
  const { input, stageInput } = run;
  const envelopeGenerate = run.envelopeGenerate!;
  const { planJson, draftJson, citeModel, temps } = d;
  let citePromptText: string;
  let citeRaw: string;
  let citeUsage: { inputTokens: number; outputTokens: number } | undefined;
  const env = citeStageEnvelope(d.shortlisted?.stageInput ?? stageInput, planJson, draftJson);
  if (citeRepairHints.length > 0) {
    env.layer4_variable += `\n\n=== CITATION REPAIR HINTS (from prior failed attempt) ===\n${citeRepairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your taxonomy references.`;
  }
  citePromptText = flattenEnvelope(env);
  const resp = await envelopeGenerate({ envelope: env, model: citeModel, options: { temperature: temps.cite_temperature } }, `${input.label} cite`);
  citeRaw = resp.text;
  citeUsage = resp.usage;
  return { citePromptText, citeRaw, citeUsage };
}

/** The cite call through the prompt generator; the repair hints go onto the prompt. */
async function requestCiteViaPrompt(run: StageRun, d: CiteStageInputs, citeRepairHints: string[]): Promise<CiteCall> {
  const { input, stageInput, generate } = run;
  const { planJson, draftJson, citeModel, temps } = d;
  let citePromptText: string;
  let citeRaw: string;
  let citeUsage: { inputTokens: number; outputTokens: number } | undefined;
  citePromptText = citeStagePrompt(d.shortlisted?.stageInput ?? stageInput, planJson, draftJson);
  if (citeRepairHints.length > 0) {
    citePromptText += `\n\n=== CITATION REPAIR HINTS (from prior failed attempt) ===\n${citeRepairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your taxonomy references.`;
  }
  citeRaw = await generate(citePromptText, citeModel, { temperature: temps.cite_temperature }, `${input.label} cite`);
  return { citePromptText, citeRaw, citeUsage };
}

/** One attempt's diagnostic: its call, timing, parse result, retry trigger and the hints it was given. */
function pushCiteDiag(run: StageRun, d: CiteStageInputs, attempt: { citeAttempt: number; citeRepairHints: string[]; elapsed: number }, call: CiteCall, citeParsed: CiteParsed): void {
  const { isOuterRetry, stageDiags, promptComponentChars } = run;
  const { citeModel, temps } = d;
  const { citeAttempt, citeRepairHints, elapsed } = attempt;
  const { citePromptText, citeRaw, citeUsage } = call;
  stageDiags.push({
    stage: 'cite', prompt: citePromptText, raw_response: citeRaw,
    model: citeModel, temperature: temps.cite_temperature,
    response_time_ms: elapsed, work_product: citeParsed.product as unknown as Record<string, unknown>,
    parse_error: citeParsed.error,
    retry_trigger: isOuterRetry ? 'orchestration-rerun' : citeAttempt > 0 ? 'stage-retry' : 'initial',
    repair_hints_in: citeRepairHints.length > 0 ? [...citeRepairHints] : undefined,
    prompt_component_chars: promptComponentChars,
    input_tokens: citeUsage?.inputTokens,
    output_tokens: citeUsage?.outputTokens,
  });
}

/** The stage validator's verdict on this attempt, recorded on the attempt's diagnostic. */
function validateCiteAttempt(run: StageRun, plan: PlanWorkProduct, citeParsed: CiteParsed): ReturnType<typeof validateCiteStage> {
  const { input, stageDiags } = run;
  const citeVal = validateCiteStage({
    taxonomyRefs: (citeParsed.product.taxonomy_refs ?? []) as import('../types.js').TaxonomyRef[],
    policyRefs: citeParsed.product.policy_refs as (string | { policy_id: string; relevance?: string })[] | undefined,
    knownNodeIds: new Set(input.availablePovNodeIds ?? []),
    policyIds: new Set(input.availablePolicyIds ?? []),
    priorTurns: (input as Record<string, unknown>).priorTurns as import('../types.js').TranscriptEntry[] ?? [],
    speaker: input.label,
    targetNodes: plan?.target_nodes,
  });
  const lastDiag = stageDiags[stageDiags.length - 1];
  (lastDiag as Record<string, unknown>).stage_validation = { pass: citeVal.pass, hints: citeVal.repairHints };
  return citeVal;
}

/** A failed attempt that the budget allows retrying: marked on its diagnostic, with a repair event and log. */
function markCiteRetry(run: StageRun, citeVal: ReturnType<typeof validateCiteStage>, citeAttempt: number): void {
  const { input, stageDiags } = run;
  const lastCiteDiag = stageDiags[stageDiags.length - 1];
  (lastCiteDiag as Record<string, unknown>).validation_failed = true;
  (lastCiteDiag as Record<string, unknown>).validation_errors = [...citeVal.errorHints];
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `CITE repair attempt ${citeAttempt}: ${citeVal.errorHints.length} error(s)`,
    data: { stage: 'cite', attempt: citeAttempt, hints: citeVal.errorHints },
  });
  console.log(`[pipeline] Cite validation errors (attempt ${citeAttempt}), retrying: ${citeVal.errorHints.join('; ')}`);
}

/** The attempt loop: call, diagnose and validate until an attempt passes or the budget runs out. Returns the last parse and CITE's step. */
async function citeAttempts(run: StageRun, d: CiteStageInputs): Promise<{ citeParsed: CiteParsed; citeStep: number }> {
  const { input, envelopeGenerate } = run;
  const MAX_STAGE_RETRIES = run.maxStageRetries;
  let t0: number;
  let elapsed: number;
  let citeRepairHints: string[] = input.repairHints?.filter(h =>
    /taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i.test(h)
  ) ?? [];
  let citeParsed: ReturnType<typeof parseStageResponse<CiteWorkProduct>>;
  let citeStep = 0; // captured on first attempt; filler-retry re-emits the same step (TL t/3845#1)

  for (let citeAttempt = 0; citeAttempt <= MAX_STAGE_RETRIES; citeAttempt++) {
    citeStep = announceCiteAttempt(run, citeAttempt, citeStep);
    t0 = Date.now();
    const call = envelopeGenerate
      ? await requestCiteViaEnvelope(run, d, citeRepairHints)
      : await requestCiteViaPrompt(run, d, citeRepairHints);
    elapsed = Date.now() - t0;
    citeParsed = parseStageResponse<CiteWorkProduct>(call.citeRaw, 'cite');
    pushCiteDiag(run, d, { citeAttempt, citeRepairHints, elapsed }, call, citeParsed);

    // Per-stage cite validation
    if (citeParsed.product) {
      const citeVal = validateCiteAttempt(run, d.plan, citeParsed);

      if (citeVal.errorHints.length > 0 && citeAttempt < MAX_STAGE_RETRIES) {
        citeRepairHints = citeVal.errorHints;
        markCiteRetry(run, citeVal, citeAttempt);
        continue;
      }
    }
    break;
  }
  return { citeParsed: citeParsed!, citeStep };
}

/** The refs whose relevance is too short or filler. */
function weakRefsOf(cite: CiteWorkProduct): WeakRefs {
  const weakRefs = (cite.taxonomy_refs ?? []).filter(
    r => (r.relevance ?? '').trim().length < 40 || isFillerRelevance((r.relevance ?? '').trim()),
  );
  return weakRefs;
}

/** The weak-ref retry: strengthened refs replace the weak ones, a weak ref the retry does not return is dropped. */
async function strengthenWeakRefs(run: StageRun, d: CiteStageInputs, cite: CiteWorkProduct, weakRefs: WeakRefs, citeStep: number): Promise<CiteWorkProduct> {
  const { input, stageInput, generate, onProgress, totalStages, stageDiags, promptComponentChars } = run;
  const { draftJson, citeModel, temps } = d;
  let t0: number;
  let elapsed: number;
  console.log(`[pipeline] ${weakRefs.length} weak taxonomy_refs detected, running cite retry for: ${weakRefs.map(r => r.node_id).join(', ')}`);
  onProgress?.('cite', `${input.label} is strengthening refs...`, { step: citeStep, total: totalStages });
  const retryPrompt = citeRetryPrompt(
    weakRefs.map(r => ({ node_id: r.node_id, relevance: r.relevance ?? '' })),
    draftJson,
    stageInput.taxonomyContext,
  );
  t0 = Date.now();
  const retryRaw = await generate(retryPrompt, citeModel, { temperature: temps.cite_temperature }, `${input.label} cite-retry`);
  elapsed = Date.now() - t0;
  const retryParsed = parseStageResponse<{ taxonomy_refs: import('../types.js').TaxonomyRef[] }>(retryRaw, 'cite');
  stageDiags.push({
    stage: 'cite', prompt: retryPrompt, raw_response: retryRaw,
    model: citeModel, temperature: temps.cite_temperature,
    response_time_ms: elapsed, work_product: retryParsed.product as unknown as Record<string, unknown>,
    parse_error: retryParsed.error,
    prompt_component_chars: promptComponentChars,
  });

  if (!retryParsed.error && retryParsed.product?.taxonomy_refs) {
    const strengthened = new Map(retryParsed.product.taxonomy_refs.map(r => [r.node_id, r]));
    const weakIds = new Set(weakRefs.map(r => r.node_id));
    // Keep non-weak refs as-is, replace weak refs with strengthened versions (or drop if not returned)
    cite = {
      ...cite,
      taxonomy_refs: [
        ...cite.taxonomy_refs.filter(r => !weakIds.has(r.node_id)),
        ...retryParsed.product.taxonomy_refs,
      ],
    };
  }
  return cite;
}

function recordCiteQuality(input: StageRun['input'], cite: CiteWorkProduct, weakRefs: WeakRefs, shortlist?: ReadonlySet<string>): void {
  // Record cite quality summary
  if (cite?.taxonomy_refs) {
    const refs = cite.taxonomy_refs as import('../types.js').TaxonomyRef[];
    const novelRefs = refs.filter(r => !(input.priorRefs ?? []).includes(r.node_id));
    const fillerCount = refs.filter(r => isFillerRelevance((r.relevance ?? '').trim())).length;
    getGlobalRecorder()?.record({
      type: 'turn.cite_quality', component: 'turn-pipeline', level: 'info',
      speaker: input.label,
      message: `Cite quality: ${refs.length} refs, ${novelRefs.length} novel, ${fillerCount} filler`,
      data: {
        refs_count: refs.length,
        novel_refs: novelRefs.length,
        filler_strengthened: weakRefs?.length ?? 0,
        filler_dropped: fillerCount,
      },
    });
    const outside = refsOutsideShortlist(refs, shortlist);
    if (outside.length > 0) {
      // t/2851 ruling item 6: a cite outside the shortlist is still valid against the full block; count it so the runs can measure it.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'cite-shortlist', level: 'warn',
        speaker: input.label, debate_id: (input as { debate_id?: string }).debate_id,
        message: `cite_outside_shortlist: ${outside.length} of ${refs.length} cited nodes were not in the shortlist (t/2851)`,
        data: { cite_outside_shortlist: outside.length, refs_count: refs.length, outside_ids: outside },
      });
    }
  }
}

/** Stage 4: the citations, with per-attempt validation and retries, then the weak-ref retry and the quality event. */
export async function citeStage(run: StageRun, d: CiteStageInputs): Promise<CiteWorkProduct> {
  d = { ...d, shortlisted: citeShortlistFor(run.stageInput, d) };
  const { citeParsed, citeStep } = await citeAttempts(run, d);
  let cite = citeParsed!.product;

  // ── Cite filler retry: strengthen or drop weak refs ──
  const weakRefs = weakRefsOf(cite);
  if (weakRefs.length > 0) {
    cite = await strengthenWeakRefs(run, d, cite, weakRefs, citeStep);
  }

  recordCiteQuality(run.input, cite, weakRefs, d.shortlisted?.keep);
  return cite;
}
