// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { StageDiagnostics, BriefWorkProduct, PlanWorkProduct, DraftWorkProduct, CiteWorkProduct, TurnPipelineResult, PromptComponentChars, DraftQualityGateResult, EditingMeta } from '../types.js';
import { ActionableError } from '../errors.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';

import { validateDraftStage, validateCiteStage, validatePlanStage, isFillerRelevance, parseDraftQualityResult, resolveMoveName } from '../turnValidator.js';
import { wordOverlap, getMoveName } from '../helpers.js';
import type { MoveAnnotation } from '../helpers.js';
import { briefStagePrompt, briefStagePromptV2, planStagePrompt, draftStagePrompt, citeStagePrompt, citeRetryPrompt, draftQualityCheckPrompt, assumptionsExtractionPrompt, classifyOffScopeDrift, offScopeRepairHint } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { briefStageEnvelope, planStageEnvelope, draftStageEnvelope, citeStageEnvelope } from '../envelopes.js';
import { inferBackend } from '../../ai-client/registry.js';
import { buildCitationBank, buildScopedCitationBank, formatCitationBank, scrubCitations, validateCitationsAgainstBank, extractCitationMatches } from '../citationResolution.js';
import type { CitationBankEntry, CitationResolutionDiagnostics } from '../citationResolution.js';
import type { DocMetaMap } from '../evidenceFromSummaries.js';
import { sanitizeNodeIds } from '../nodeIdUtils.js';
import { classifyUrl } from '../urlClassify.js';
import { buildStageInput, parseStageResponse, tagProvenance, toPromptJson } from './runTurn-stages.js';
import { splitIntoParagraphs, classifyDraftHintFields, buildFieldFreezeBlock, mergeFrozenDraftFields, ALL_DRAFT_FIELDS } from './repair.js';
import type { DraftField } from './repair.js';
import { buildRepairBlock, trySpecificityMicroFix, tryInterventionMicroFix, tryDirectiveMicroFix } from './microFix.js';
import { extractDraftMeta, warnUnparagraphed } from './assemble.js';

/** A single-paragraph statement longer than this many words is split by the deterministic safety net (the prompt's threshold, t/1888). */
export const AUTO_SPLIT_MIN_WORDS = 120;
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import type { TurnPipelineInput, StageGenerateFn, StageProgressFn, EnvelopeGenerateFn } from './types.js';
import { runReadabilityEditPass } from './readabilityEditPass.js';

/** Key-point text as a string: strings pass through, string arrays are joined, anything else is empty. */
export function keyPointText(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string').join(' ');
  return undefined;
}



interface PipelineState {
  input: TurnPipelineInput;
  generate: StageGenerateFn;
  onProgress?: StageProgressFn;
  envelopeGenerate?: EnvelopeGenerateFn;
  effectivePreCheckGenerate: StageGenerateFn;
  temps: typeof DEFAULT_STAGE_TEMPERATURES;
  briefModel: string;
  planModel: string;
  draftModel: string;
  citeModel: string;
  stageInput: ReturnType<typeof buildStageInput>;
  stageDiags: StageDiagnostics[];
  promptComponentChars: PromptComponentChars;
  isOuterRetry: boolean;
  MAX_STAGE_RETRIES: number;
  totalStages: number;
  pipelineStart: number;
  step: number;
  degradedTurn: boolean;
  brief: BriefWorkProduct;
  briefJson: string;
  plan?: PlanWorkProduct;
  planJson: string;
  draft?: DraftWorkProduct;
  draftJson: string;
  evidenceBlock: string;
  evidenceDocIds: Set<string>;
  ignoredEvidenceDocIds: string[];
  citationBank: CitationBankEntry[];
  citationBankBlock: string;
  citationBankBuildTime: number;
  citationPathUsed: 'tool-calling' | 'bank-scrub';
  topicAlignmentResult?: { topic_aligned: boolean; repaired: boolean; draft_attempt: number };
  qualityGateResult?: { pre_repair: DraftQualityGateResult; post_repair?: DraftQualityGateResult; repair_outcome?: 'fixed' | 'partial' | 'unchanged' };
  editingMeta: TurnPipelineResult['editing_meta'];
  cite?: CiteWorkProduct;
}

function optionalLength(value: string | undefined): number {
  return value?.length ?? 0;
}

function countHintChars(input: TurnPipelineInput): number {
  return optionalLength(input.concessionHint)
    + (input.strategicHints?.reduce((sum, h) => sum + h.length, 0) ?? 0)
    + (input.priorFlaggedHints?.reduce((sum, h) => sum + h.length, 0) ?? 0);
}

function buildPromptComponentChars(input: TurnPipelineInput): PromptComponentChars {
  return {
    taxonomy_chars: optionalLength(input.taxonomyContext),
    transcript_chars: optionalLength(input.recentTranscript),
    hints_chars: countHintChars(input),
    edge_chars: optionalLength(input.edgeContext),
    commitment_chars: optionalLength(input.commitmentContext),
    an_summary_chars: optionalLength(input.establishedPoints),
  };
}

function resolveStageModels(input: TurnPipelineInput) {
  return {
    briefModel: input.briefModel ?? input.model,
    planModel: input.planModel ?? input.model,
    draftModel: input.draftModel ?? input.model,
    citeModel: input.citeModel ?? input.model,
  };
}

function createPipelineState(
  input: TurnPipelineInput,
  generate: StageGenerateFn,
  onProgress: StageProgressFn | undefined,
  envelopeGenerate: EnvelopeGenerateFn | undefined,
  preCheckGenerate: StageGenerateFn | undefined,
): PipelineState {
  const effectivePreCheckGenerate = preCheckGenerate ?? generate;
  const temps = { ...DEFAULT_STAGE_TEMPERATURES, ...input.stageTemperatures };
  const isOuterRetry = (input.repairHints?.length ?? 0) > 0;
  const models = resolveStageModels(input);
  return {
    input,
    generate,
    onProgress,
    envelopeGenerate,
    effectivePreCheckGenerate,
    temps,
    ...models,
    stageInput: buildStageInput(input),
    stageDiags: [],
    promptComponentChars: buildPromptComponentChars(input),
    isOuterRetry,
    MAX_STAGE_RETRIES: isOuterRetry ? 0 : 3,
    totalStages: 6 + ((!isOuterRetry && !input.skipPreCheck && input.preCheckModel) ? 1 : 0),
    pipelineStart: Date.now(),
    step: 0,
    degradedTurn: false,
    brief: undefined as unknown as BriefWorkProduct,
    briefJson: '',
    planJson: '',
    draftJson: '',
    evidenceBlock: '',
    evidenceDocIds: new Set<string>(),
    ignoredEvidenceDocIds: [],
    citationBank: [],
    citationBankBlock: '',
    citationBankBuildTime: 0,
    citationPathUsed: 'bank-scrub',
    editingMeta: undefined,
  };
}

async function callBriefModel(state: PipelineState, briefAttempt: number) {
  const { input, generate, onProgress, envelopeGenerate, temps, briefModel, stageInput } = state;
  onProgress?.('brief', `${input.label} is briefing${briefAttempt > 0 ? ` (retry ${briefAttempt})` : ''}...`, briefAttempt === 0 ? { step: ++state.step, total: state.totalStages } : undefined);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info',
    speaker: input.label, debate_id: (input as any).debate_id, turn_id: (input as any).turn_id,
    message: `${input.label} entering BRIEF stage (attempt ${briefAttempt})`,
    data: { stage: 'brief', action: 'enter', attempt: briefAttempt },
  });
  const t0 = Date.now();
  if (envelopeGenerate) {
    const env = briefStageEnvelope(stageInput);
    const resp = await envelopeGenerate({ envelope: env, model: briefModel, options: { temperature: temps.brief_temperature } }, `${input.label} brief`);
    return { prompt: flattenEnvelope(env), raw: resp.text, usage: resp.usage, elapsed: Date.now() - t0 };
  }
  const prompt = stageInput.useBackgroundPrompt ? briefStagePromptV2(stageInput) : briefStagePrompt(stageInput);
  const raw = await generate(prompt, briefModel, { temperature: temps.brief_temperature }, `${input.label} brief`);
  return { prompt, raw, usage: undefined, elapsed: Date.now() - t0 };
}

function handleBriefParseError(state: PipelineState, briefAttempt: number, error: string): boolean {
  const { input, stageDiags, MAX_STAGE_RETRIES } = state;
  if (briefAttempt < MAX_STAGE_RETRIES) {
    getGlobalRecorder()?.record({
      type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
      message: `BRIEF parse failed (attempt ${briefAttempt}), retrying`,
      data: { stage: 'brief', attempt: briefAttempt, error },
    });
    console.log(`[pipeline] Brief parse failed (attempt ${briefAttempt}), retrying: ${error}`);
    return true;
  }
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
    message: `BRIEF exhausted after ${briefAttempt + 1} attempt(s) — degrading turn`,
    data: { stage: 'brief', attempt: briefAttempt, error },
  });
  console.log(`[pipeline] Brief stage exhausted after ${briefAttempt + 1} attempt(s) — degrading turn`);
  (stageDiags[stageDiags.length - 1] as Record<string, unknown>).degraded = true;
  state.degradedTurn = true;
  return false;
}

async function generateBriefAttempts(state: PipelineState): Promise<void> {
  const { input, stageDiags, promptComponentChars, briefModel, isOuterRetry, MAX_STAGE_RETRIES } = state;
  for (let briefAttempt = 0; briefAttempt <= MAX_STAGE_RETRIES; briefAttempt++) {
    const { prompt, raw, usage, elapsed } = await callBriefModel(state, briefAttempt);
    const briefParsed = parseStageResponse<BriefWorkProduct>(raw, 'brief');
    stageDiags.push({
      stage: 'brief', prompt, raw_response: raw, model: briefModel, temperature: state.temps.brief_temperature,
      response_time_ms: elapsed, work_product: briefParsed.product as unknown as Record<string, unknown>,
      parse_error: briefParsed.error,
      retry_trigger: isOuterRetry ? 'orchestration-rerun' : briefAttempt > 0 ? 'stage-retry' : 'initial',
      prompt_component_chars: promptComponentChars,
      input_tokens: usage?.inputTokens, output_tokens: usage?.outputTokens,
    });
    if (briefParsed.error) {
      if (handleBriefParseError(state, briefAttempt, briefParsed.error)) continue;
      state.brief = briefParsed.product;
      state.briefJson = '{}';
      return;
    }
    state.brief = tagProvenance(briefParsed.product, {
      pipeline_run: isOuterRetry ? 1 : 0, stage: 'brief', attempt: briefAttempt,
      model: briefModel, timestamp: new Date().toISOString(),
    });
    state.briefJson = toPromptJson(state.brief);
    getGlobalRecorder()?.record({
      type: 'turn.stage', component: 'turn-pipeline', level: 'info', speaker: input.label, duration_ms: elapsed,
      message: `${input.label} completed BRIEF stage (attempt ${briefAttempt})`,
      data: { stage: 'brief', action: 'exit', attempt: briefAttempt, duration_ms: elapsed },
    });
    return;
  }
}

function correctClaimGrounding(claim: NonNullable<BriefWorkProduct['key_claims_to_address']>[number], knownNodeIds: Set<string>): boolean {
  if (!claim.grounding?.length) return false;
  const result = sanitizeNodeIds(claim.grounding.map(g => g.node_id), knownNodeIds);
  if (result.corrections.length === 0 && result.removed.length === 0) return false;
  for (const c of result.corrections) console.log(`[pipeline] Brief ID correction: ${c.from} → ${c.to}`);
  for (const r of result.removed) console.log(`[pipeline] Brief ID removed (unknown): ${r}`);
  claim.grounding = claim.grounding.map(g => {
    const correction = result.corrections.find(c => c.from === g.node_id);
    if (correction) return { ...g, node_id: correction.to };
    if (result.removed.includes(g.node_id)) return null;
    return g;
  }).filter((g): g is NonNullable<typeof g> => g !== null);
  return true;
}

function sanitizeBriefNodeIds(input: TurnPipelineInput, brief: BriefWorkProduct, briefJson: string): string {
  const knownNodeIds = new Set(input.availablePovNodeIds ?? []);
  if (knownNodeIds.size === 0 || !brief.key_claims_to_address) return briefJson;
  let briefCorrected = false;
  for (const claim of brief.key_claims_to_address) {
    briefCorrected = correctClaimGrounding(claim, knownNodeIds) || briefCorrected;
  }
  return briefCorrected ? toPromptJson(brief) : briefJson;
}

async function runBriefStage(state: PipelineState): Promise<void> {
  if (state.input.frozenBrief) {
    state.brief = state.input.frozenBrief;
    state.briefJson = toPromptJson(state.brief);
    console.log(`[pipeline] Brief stage FROZEN — reusing prior output`);
  } else {
    await generateBriefAttempts(state);
  }
  state.briefJson = sanitizeBriefNodeIds(state.input, state.brief, state.briefJson);
}

async function callPlanModel(state: PipelineState, planAttempt: number, repairHints: string[]) {
  const { input, generate, onProgress, envelopeGenerate, temps, planModel, stageInput, briefJson } = state;
  onProgress?.('plan', `${input.label} is planning${planAttempt > 0 ? ` (retry ${planAttempt})` : ''}...`, planAttempt === 0 ? { step: ++state.step, total: state.totalStages } : undefined);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `${input.label} entering PLAN stage (attempt ${planAttempt})`,
    data: { stage: 'plan', action: 'enter', attempt: planAttempt },
  });
  const repairBlock = repairHints.length > 0
    ? `\n\n=== REPAIR HINTS (from prior failed attempt) ===\n${repairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your revised plan.`
    : '';
  const t0 = Date.now();
  if (envelopeGenerate) {
    const env = planStageEnvelope(stageInput, briefJson);
    env.layer4_variable += repairBlock;
    const resp = await envelopeGenerate({ envelope: env, model: planModel, options: { temperature: temps.plan_temperature } }, `${input.label} plan`);
    return { prompt: flattenEnvelope(env), raw: resp.text, usage: resp.usage, elapsed: Date.now() - t0 };
  }
  const prompt = planStagePrompt(stageInput, briefJson) + repairBlock;
  const raw = await generate(prompt, planModel, { temperature: temps.plan_temperature }, `${input.label} plan`);
  return { prompt, raw, usage: undefined, elapsed: Date.now() - t0 };
}

function handlePlanParseError(state: PipelineState, planAttempt: number, error: string): boolean {
  const { input, stageDiags, MAX_STAGE_RETRIES } = state;
  if (planAttempt < MAX_STAGE_RETRIES) {
    getGlobalRecorder()?.record({
      type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
      message: `PLAN parse failed (attempt ${planAttempt}), retrying`,
      data: { stage: 'plan', attempt: planAttempt, error },
    });
    console.log(`[pipeline] Plan parse failed (attempt ${planAttempt}), retrying: ${error}`);
    return true;
  }
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
    message: `PLAN exhausted after ${planAttempt + 1} attempt(s) — degrading turn`,
    data: { stage: 'plan', attempt: planAttempt, error },
  });
  console.log(`[pipeline] Plan stage exhausted after ${planAttempt + 1} attempt(s) — degrading turn`);
  (stageDiags[stageDiags.length - 1] as Record<string, unknown>).degraded = true;
  state.degradedTurn = true;
  return false;
}

function validatePlanAttempt(state: PipelineState, planAttempt: number, product: PlanWorkProduct): string[] | null {
  const { input, stageDiags, MAX_STAGE_RETRIES } = state;
  const isFirstRound = (input.priorMoves ?? []).length === 0;
  const planVal = validatePlanStage({ plan: product, isFirstRound });
  const lastPlanDiag = stageDiags[stageDiags.length - 1];
  (lastPlanDiag as Record<string, unknown>).stage_validation = { pass: planVal.pass, hints: planVal.repairHints, details: planVal.details };
  if (planVal.errorHints.length === 0 || planAttempt >= MAX_STAGE_RETRIES) return null;
  (lastPlanDiag as Record<string, unknown>).validation_failed = true;
  (lastPlanDiag as Record<string, unknown>).validation_errors = [...planVal.errorHints];
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
    message: `PLAN repair attempt ${planAttempt}: ${planVal.errorHints.length} error(s)`,
    data: { stage: 'plan', attempt: planAttempt, hints: planVal.errorHints },
  });
  console.log(`[pipeline] Plan validation errors (attempt ${planAttempt}), retrying: ${planVal.errorHints.join('; ')}`);
  return planVal.errorHints;
}

function recordPlanDiagnostics(state: PipelineState, attempt: number, prompt: string, raw: string, usage: { inputTokens: number; outputTokens: number } | undefined, elapsed: number, parsed: ReturnType<typeof parseStageResponse<PlanWorkProduct>>, repairHints: string[]): void {
  const { planModel, temps, isOuterRetry, stageDiags, promptComponentChars } = state;
  stageDiags.push({
    stage: 'plan', prompt, raw_response: raw, model: planModel, temperature: temps.plan_temperature,
    response_time_ms: elapsed, work_product: parsed.product as unknown as Record<string, unknown>, parse_error: parsed.error,
    retry_trigger: isOuterRetry ? 'orchestration-rerun' : attempt > 0 ? 'stage-retry' : 'initial',
    repair_hints_in: repairHints.length > 0 ? repairHints : undefined, prompt_component_chars: promptComponentChars,
    input_tokens: usage?.inputTokens, output_tokens: usage?.outputTokens,
  });
}

async function generatePlanAttempts(state: PipelineState): Promise<void> {
  const { input, isOuterRetry, MAX_STAGE_RETRIES } = state;
  let planRepairHints: string[] = [];
  for (let planAttempt = 0; planAttempt <= MAX_STAGE_RETRIES; planAttempt++) {
    const { prompt, raw, usage, elapsed } = await callPlanModel(state, planAttempt, planRepairHints);
    const planParsed = parseStageResponse<PlanWorkProduct>(raw, 'plan');
    recordPlanDiagnostics(state, planAttempt, prompt, raw, usage, elapsed, planParsed, planRepairHints);
    if (planParsed.error) {
      if (handlePlanParseError(state, planAttempt, planParsed.error)) continue;
      state.plan = planParsed.product;
      state.planJson = '{}';
      return;
    }
    const repairHints = validatePlanAttempt(state, planAttempt, planParsed.product);
    if (repairHints) { planRepairHints = repairHints; continue; }
    state.plan = tagProvenance(planParsed.product, {
      pipeline_run: isOuterRetry ? 1 : 0, stage: 'plan', attempt: planAttempt,
      model: state.planModel, timestamp: new Date().toISOString(),
    });
    state.planJson = toPromptJson(state.plan);
    getGlobalRecorder()?.record({
      type: 'turn.stage', component: 'turn-pipeline', level: 'info', speaker: input.label, duration_ms: elapsed,
      message: `${input.label} completed PLAN stage (attempt ${planAttempt})`,
      data: { stage: 'plan', action: 'exit', attempt: planAttempt, duration_ms: elapsed },
    });
    return;
  }
}

function sanitizePlanNodeIds(input: TurnPipelineInput, plan: PlanWorkProduct, planJson: string): string {
  const knownNodeIds = new Set(input.availablePovNodeIds ?? []);
  if (knownNodeIds.size === 0 || !plan.target_nodes?.length) return planJson;
  const result = sanitizeNodeIds(plan.target_nodes, knownNodeIds);
  if (result.corrections.length === 0 && result.removed.length === 0) return planJson;
  for (const c of result.corrections) console.log(`[pipeline] Plan target_nodes correction: ${c.from} → ${c.to}`);
  for (const r of result.removed) console.log(`[pipeline] Plan target_nodes removed (unknown): ${r}`);
  plan.target_nodes = result.sanitized;
  return toPromptJson(plan);
}

async function runPlanStage(state: PipelineState): Promise<void> {
  if (state.input.frozenPlan) {
    state.plan = state.input.frozenPlan;
    state.planJson = toPromptJson(state.plan);
    console.log(`[pipeline] Plan stage FROZEN — reusing prior output`);
  } else {
    await generatePlanAttempts(state);
  }
  if (!state.plan) {
    state.plan = {} as PlanWorkProduct;
    state.planJson = '{}';
  }
  state.planJson = sanitizePlanNodeIds(state.input, state.plan, state.planJson);
}

function recordEvidenceBrief(state: PipelineState, evidenceBrief: any): void {
  const { input, plan, stageDiags } = state;
  for (const f of evidenceBrief.facts) state.evidenceDocIds.add(f.doc_id);
  for (const kp of evidenceBrief.keyPoints) state.evidenceDocIds.add(kp.doc_id);
  console.log(`[pipeline] EVIDENCE retrieved: ${evidenceBrief.facts.length} facts, ${evidenceBrief.keyPoints.length} keyPoints, block=${evidenceBrief.formattedBlock.length} chars`);
  getGlobalRecorder()?.record({
    type: 'turn.evidence', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `Evidence: ${evidenceBrief.facts.length} facts, ${evidenceBrief.keyPoints.length} keyPoints`,
    data: {
      facts_count: evidenceBrief.facts.length, keypoints_count: evidenceBrief.keyPoints.length,
      candidate_pool: evidenceBrief.totalCandidates,
      ...(evidenceBrief.diversity ? {
        dedup_removed: evidenceBrief.diversity.dedup_removed,
        source_diversity: evidenceBrief.diversity.source_diversity,
        has_dispute: evidenceBrief.diversity.has_dispute,
        temporal_range: evidenceBrief.diversity.temporal_range,
      } : {}),
    },
  });
  if (!evidenceBrief.formattedBlock) return;
  state.evidenceBlock = '\n\n' + evidenceBrief.formattedBlock;
  stageDiags.push({
    stage: 'evidence', prompt: `target_nodes: ${(plan!.target_nodes as string[]).join(', ')}`,
    raw_response: evidenceBrief.formattedBlock, model: 'deterministic', temperature: 0, response_time_ms: 0,
    work_product: {
      facts: evidenceBrief.facts as unknown as Record<string, unknown>[],
      keyPoints: evidenceBrief.keyPoints as unknown as Record<string, unknown>[],
      nodesCovered: evidenceBrief.nodesCovered, totalCandidates: evidenceBrief.totalCandidates,
      ...(evidenceBrief.diversity ? {
        raw_count: evidenceBrief.diversity.raw_count, candidate_count: evidenceBrief.diversity.candidate_count,
        dedup_removed: evidenceBrief.diversity.dedup_removed, source_diversity: evidenceBrief.diversity.source_diversity,
        has_dispute: evidenceBrief.diversity.has_dispute, temporal_range: evidenceBrief.diversity.temporal_range,
      } : {}),
    } as unknown as Record<string, unknown>,
  });
}

async function retrieveEvidence(state: PipelineState): Promise<void> {
  const { input, plan } = state;
  try {
    const { retrieveSourceEvidence } = await import('../evidenceFromSummaries.js');
    const evidenceBrief = retrieveSourceEvidence(
      plan!.target_nodes as string[], input.pov, input.sourceEvidenceIndex!, 3, 2, input.docTitles,
      input.ignoredEvidenceDocIds?.length ? { ignoredDocIds: new Set(input.ignoredEvidenceDocIds) } : undefined,
    );
    recordEvidenceBrief(state, evidenceBrief);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Evidence retrieval failed — proceeding without evidence', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn(`[pipeline] Evidence retrieval failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
  }
}

async function runEvidenceStage(state: PipelineState): Promise<void> {
  const { input, plan } = state;
  state.onProgress?.('evidence', `${input.label} retrieving evidence...`, { step: ++state.step, total: state.totalStages });
  if (input.frozenEvidenceBlock != null) {
    state.evidenceBlock = input.frozenEvidenceBlock;
    console.log(`[pipeline] Evidence stage FROZEN — reusing prior output (${state.evidenceBlock.length} chars)`);
  } else if (input.sourceEvidenceIndex && plan!.target_nodes && plan!.target_nodes.length > 0) {
    await retrieveEvidence(state);
  }
}

function collectPriorCitedDocIds(input: TurnPipelineInput): Set<string> {
  const priorCitedDocIds = new Set<string>();
  if (!input.priorRefs || !input.sourceEvidenceIndex) return priorCitedDocIds;
  for (const nodeId of input.priorRefs) {
    const nodeEntry = input.sourceEvidenceIndex[nodeId];
    if (!nodeEntry) continue;
    for (const f of nodeEntry.facts ?? []) priorCitedDocIds.add(f.doc_id);
    for (const kp of nodeEntry.keyPoints ?? []) priorCitedDocIds.add(kp.doc_id);
  }
  return priorCitedDocIds;
}

function recordScopedCitationBank(state: PipelineState, scopedBank: CitationBankEntry[], citationPathIntended: string): void {
  if (scopedBank.length === 0) return;
  const { input, citationBank } = state;
  state.citationBankBlock = '\n\n' + formatCitationBank(scopedBank);
  console.log(`[pipeline] Citation bank built: ${scopedBank.length} scoped / ${citationBank.length} full entries, path=${state.citationPathUsed} (intended=${citationPathIntended}), ${state.citationBankBuildTime}ms`);
  getGlobalRecorder()?.record({
    type: 'turn.citation_bank', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `Citation bank: ${scopedBank.length} scoped / ${citationBank.length} full`,
    data: { scoped_entries: scopedBank.length, full_entries: citationBank.length, tokens_saved_est: Math.round((citationBank.length - scopedBank.length) * 25) },
  });
}

function buildDocMeta(input: TurnPipelineInput): DocMetaMap {
  const docMeta: DocMetaMap = {};
  if (input.docTitles) {
    for (const [id, entry] of Object.entries(input.docTitles)) docMeta[id] = typeof entry === 'string' ? { title: entry } : entry;
  }
  return docMeta;
}

function buildScopedBankForTurn(state: PipelineState) {
  const { input, plan } = state;
  const priorCitedDocIds = collectPriorCitedDocIds(input);
  return buildScopedCitationBank(state.citationBank, {
    evidenceDocIds: state.evidenceDocIds,
    priorCitedDocIds: priorCitedDocIds.size > 0 ? priorCitedDocIds : undefined,
    targetNodeIds: plan!.target_nodes as string[] | undefined,
    evidenceIndex: input.sourceEvidenceIndex!,
  });
}

function buildCitationBankForTurn(state: PipelineState): void {
  const { input } = state;
  if (!input.sourceEvidenceIndex) return;
  const citationBackend = inferBackend(input.model);
  const citationPathIntended = (citationBackend === 'gemini' || citationBackend === 'claude') ? 'B' : 'A';
  try {
    const bankT0 = Date.now();
    state.citationBank = buildCitationBank(input.sourceEvidenceIndex, buildDocMeta(input), input.policyRegistry);
    const scopedBank = buildScopedBankForTurn(state);
    state.citationBankBuildTime = Date.now() - bankT0;
    recordScopedCitationBank(state, scopedBank, citationPathIntended);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Citation bank build failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn(`[pipeline] Citation bank build failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
  }
}

async function runCitationBankStage(state: PipelineState): Promise<void> {
  buildCitationBankForTurn(state);
}

interface DraftRepairContext {
  repairBlock: string;
  fieldFreezeBlock: string;
  targetedFields: Set<DraftField>;
}

function buildDraftRepairContext(state: PipelineState, hints: string[]): DraftRepairContext {
  const draft = state.draft;
  const failedDraftStatement = hints.length > 0 && draft?.statement ? draft.statement : undefined;
  const targetedFields = hints.length > 0 ? classifyDraftHintFields(hints) : new Set<DraftField>();
  return {
    repairBlock: buildRepairBlock(hints, failedDraftStatement, draft, targetedFields),
    fieldFreezeBlock: draft && targetedFields.size > 0 && targetedFields.size < ALL_DRAFT_FIELDS.length
      ? buildFieldFreezeBlock(draft, targetedFields) : '',
    targetedFields,
  };
}

function injectDraftBlocks(text: string, repair: DraftRepairContext, evidenceBlock: string, citationBankBlock: string): string {
  let result = text;
  if (repair.repairBlock) {
    result = result.replace(/=== SITUATION BRIEF ===/, `${repair.repairBlock}\n\n=== SITUATION BRIEF ===`);
    if (!result.includes('CORRECTIONS REQUIRED') && !result.includes('MANDATORY CORRECTION')) result += repair.repairBlock;
  }
  if (repair.fieldFreezeBlock) result = result.replace(/Respond ONLY with a JSON/, `${repair.fieldFreezeBlock}\nRespond ONLY with a JSON`);
  if (evidenceBlock) {
    result = result.replace(/Respond ONLY with a JSON/, `${evidenceBlock}\n\nYou MUST cite at least one source from the evidence above by title in your statement.\n\nRespond ONLY with a JSON`);
  }
  if (citationBankBlock) result = result.replace(/Respond ONLY with a JSON/, `${citationBankBlock}\n\nRespond ONLY with a JSON`);
  return result;
}

async function callDraftModel(state: PipelineState, draftAttempt: number, repair: DraftRepairContext) {
  const { input, generate, onProgress, envelopeGenerate, temps, draftModel, stageInput, briefJson, planJson, evidenceBlock, citationBankBlock } = state;
  onProgress?.('draft', `${input.label} is drafting${draftAttempt > 0 ? ` (retry ${draftAttempt})` : ''}...`, draftAttempt === 0 ? { step: ++state.step, total: state.totalStages } : undefined);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `${input.label} entering DRAFT stage (attempt ${draftAttempt})`,
    data: { stage: 'draft', action: 'enter', attempt: draftAttempt },
  });
  const t0 = Date.now();
  if (envelopeGenerate) {
    const env = draftStageEnvelope(stageInput, briefJson, planJson);
    env.layer4_variable = injectDraftBlocks(env.layer4_variable, repair, evidenceBlock, citationBankBlock);
    const resp = await envelopeGenerate({ envelope: env, model: draftModel, options: { temperature: temps.draft_temperature } }, `${input.label} draft`);
    return { prompt: flattenEnvelope(env), raw: resp.text, usage: resp.usage, elapsed: Date.now() - t0, repairBlock: repair.repairBlock };
  }
  const prompt = injectDraftBlocks(draftStagePrompt(stageInput, briefJson, planJson), repair, evidenceBlock, citationBankBlock);
  const raw = await generate(prompt, draftModel, { temperature: temps.draft_temperature }, `${input.label} draft`);
  return { prompt, raw, usage: undefined, elapsed: Date.now() - t0, repairBlock: repair.repairBlock };
}

function recordDraftPromptSize(state: PipelineState, prompt: string, repairBlock: string): void {
  const { input, stageInput, evidenceBlock, citationBankBlock } = state;
  getGlobalRecorder()?.record({
    type: 'turn.prompt_size', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `Draft prompt: ${prompt.length} chars`,
    data: {
      stage: 'draft', total_chars: prompt.length, tokens_est: Math.round(prompt.length / 4),
      components: {
        taxonomy: stageInput.taxonomyContext?.length ?? 0, transcript: stageInput.recentTranscript?.length ?? 0,
        evidence: evidenceBlock.length, hints: repairBlock?.length ?? 0, citation_bank: citationBankBlock.length,
      },
    },
  });
}

function parseDraftWithSalvage(raw: string) {
  const parsed = parseStageResponse<DraftWorkProduct>(raw, 'draft');
  if (parsed.error && !parsed.product.statement && raw.length > 100) {
    const salvaged = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
    if (salvaged.length > 50 && !salvaged.startsWith('{')) {
      parsed.product.statement = salvaged;
      console.log(`[pipeline] Draft JSON parse failed — salvaged ${salvaged.length} chars of prose as statement`);
    }
  }
  return parsed;
}

function recordDraftDiagnostics(state: PipelineState, attempt: number, prompt: string, raw: string, usage: { inputTokens: number; outputTokens: number } | undefined, elapsed: number, parsed: ReturnType<typeof parseDraftWithSalvage>, hints: string[]): void {
  const { draftModel, temps, isOuterRetry, stageDiags, promptComponentChars } = state;
  stageDiags.push({
    stage: 'draft', prompt, raw_response: raw, model: draftModel, temperature: temps.draft_temperature,
    response_time_ms: elapsed, work_product: parsed.product as unknown as Record<string, unknown>, parse_error: parsed.error,
    retry_trigger: attempt === 0 && !isOuterRetry ? 'initial' : attempt > 0 ? 'stage-retry' : 'orchestration-rerun',
    repair_hints_in: hints.length > 0 ? [...hints] : undefined, prompt_component_chars: promptComponentChars,
    input_tokens: usage?.inputTokens, output_tokens: usage?.outputTokens,
  });
}

function mergePriorDraftFields(state: PipelineState, priorDraft: DraftWorkProduct | undefined, repair: DraftRepairContext): void {
  if (!state.draft || !priorDraft || !repair.fieldFreezeBlock) return;
  state.draft = mergeFrozenDraftFields(state.draft, priorDraft, repair.targetedFields);
  console.log(`[pipeline] Draft field-level merge: froze ${ALL_DRAFT_FIELDS.filter(f => !repair.targetedFields.has(f)).join(', ')}, regenerated ${[...repair.targetedFields].join(', ')}`);
}

function draftFieldCounts(draft: DraftWorkProduct) {
  return {
    claim_sketches: draft.claim_sketches?.length ?? 0,
    prior_steelmans: draft.prior_steelmans?.length ?? 0,
    turn_symbols: draft.turn_symbols?.length ?? 0,
    statement_chars: draft.statement?.length ?? 0,
  };
}

function emitDraftFieldCoverage(state: PipelineState): void {
  const { input, draft } = state;
  if (!draft) return;
  getGlobalRecorder()?.record({
    type: 'debate.stage_draft_fields', component: 'turn-pipeline', level: 'info', speaker: input.label, phase: input.phase,
    data: {
      stage: 'draft', ...draftFieldCounts(draft),
      position_update: !!draft.position_update, commitment: !!draft.commitment, _covered: true,
    },
  });
}

function findBestPriorClaim(claim: string, priorDraft: DraftWorkProduct) {
  return priorDraft.claim_sketches!.filter(pc => pc.targets && pc.targets.length > 0)
    .map(pc => ({ pc, overlap: wordOverlap(claim, pc.claim) })).sort((a, b) => b.overlap - a.overlap)[0];
}

function shouldBackfillClaim(claim: { targets?: string[] }): boolean {
  return !claim.targets || claim.targets.length === 0;
}

function backfillDraftTargets(draft: DraftWorkProduct | undefined, priorDraft: DraftWorkProduct | undefined): void {
  if (!draft?.claim_sketches || !priorDraft?.claim_sketches) return;
  let backfilled = 0;
  for (const claim of draft.claim_sketches) {
    if (!shouldBackfillClaim(claim)) continue;
    const best = findBestPriorClaim(claim.claim, priorDraft);
    if (best && best.overlap >= 0.3) { claim.targets = best.pc.targets; backfilled++; }
  }
  if (backfilled > 0) console.log(`[pipeline] Backfilled ${backfilled} claim target(s) from prior draft`);
}

async function runDraftMicroFixes(state: PipelineState, draftVal: ReturnType<typeof validateDraftStage>): Promise<boolean> {
  const { input, generate, stageDiags, stageInput, evidenceBlock, citationBankBlock, draft } = state;
  state.onProgress?.('micro-fix', `${input.label} refining...`, { step: state.step, total: state.totalStages });
  const specFix = await trySpecificityMicroFix(draft!, draftVal.repairHints ?? [], stageDiags, input, generate, evidenceBlock, citationBankBlock);
  if (specFix.shouldBreak) return true;
  const intFix = await tryInterventionMicroFix(draft!, draftVal, stageDiags, input, generate, stageInput.pendingIntervention);
  if (intFix.shouldBreak) return true;
  const dirFix = await tryDirectiveMicroFix(draft!, draftVal, stageDiags, input, generate, stageInput.pendingIntervention);
  return dirFix.shouldBreak;
}

function validateCurrentDraft(state: PipelineState) {
  const { input, stageInput, draft } = state;
  return validateDraftStage({
    statement: draft!.statement ?? '', meta: extractDraftMeta(draft!), phase: stageInput.phase ?? 'argumentation',
    round: typeof (stageInput as Record<string, unknown>).round === 'number' ? (stageInput as Record<string, unknown>).round as number : 3,
    priorTurns: (input as Record<string, unknown>).priorTurns as import('../types.js').TranscriptEntry[] ?? [],
    audience: stageInput.audience, pendingIntervention: stageInput.pendingIntervention as import('../types.js').ModeratorIntervention | undefined,
    suppressedHints: input.suppressedHints, speaker: input.pov as import('../types.js').SpeakerId, soul: stageInput.soul!,
  });
}

function recordDraftValidationRetry(state: PipelineState, draftAttempt: number, hints: string[], repair: DraftRepairContext, lastDiag: StageDiagnostics): void {
  const { input, stageDiags } = state;
  const lastDraftDiag = [...stageDiags].reverse().find(s => s.stage === 'draft') ?? lastDiag;
  (lastDraftDiag as Record<string, unknown>).validation_failed = true;
  (lastDraftDiag as Record<string, unknown>).validation_errors = [...hints];
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
    message: `DRAFT repair attempt ${draftAttempt}: ${hints.length} hint(s)`,
    data: { stage: 'draft', attempt: draftAttempt, hints, frozen_fields: repair.fieldFreezeBlock ? ALL_DRAFT_FIELDS.filter(f => !repair.targetedFields.has(f)) : [] },
  });
  console.log(`[pipeline] Draft validation feedback (attempt ${draftAttempt}), retrying: ${hints.join('; ')}`);
}

async function validateDraftAttempt(state: PipelineState, draftAttempt: number, repair: DraftRepairContext): Promise<{ action: 'retry' | 'break' | 'none'; hints: string[] }> {
  const { input, stageInput, stageDiags, MAX_STAGE_RETRIES, draft } = state;
  if (!draft) return { action: 'none', hints: [] };
  const draftVal = validateCurrentDraft(state);
  const lastDiag = stageDiags[stageDiags.length - 1];
  (lastDiag as Record<string, unknown>).stage_validation = { pass: draftVal.pass, hints: draftVal.repairHints, details: draftVal.details, directive_compliance: draftVal.directive_compliance };
  const maxDraftRetries = draftVal.failedDimension === 'directive' ? 2 : MAX_STAGE_RETRIES;
  const shouldRetry = draftAttempt === 0 ? draftVal.repairHints.length > 0 : draftVal.errorHints.length > 0;
  if (!shouldRetry || draftAttempt >= maxDraftRetries) return { action: 'none', hints: [] };
  if (await runDraftMicroFixes(state, draftVal)) return { action: 'break', hints: [] };
  const hints = draftAttempt === 0 ? draftVal.repairHints : draftVal.errorHints;
  recordDraftValidationRetry(state, draftAttempt, hints, repair, lastDiag);
  return { action: 'retry', hints };
}

function checkDraftMoveConsistency(state: PipelineState): void {
  const { draft, plan, stageDiags } = state;
  if (!draft?.move_types || !plan?.planned_moves?.length) return;
  const plannedMoves = plan.planned_moves.map(pm => resolveMoveName(pm.move));
  const draftMoves = (draft.move_types as Array<string | MoveAnnotation>).map(mt => resolveMoveName(getMoveName(mt)));
  const plannedSet = new Set(plannedMoves);
  const draftSet = new Set(draftMoves);
  const missingFromDraft = plannedMoves.filter(m => !draftSet.has(m));
  const addedInDraft = draftMoves.filter(m => !plannedSet.has(m));
  if (missingFromDraft.length === 0 && addedInDraft.length === 0) return;
  (stageDiags[stageDiags.length - 1] as Record<string, unknown>).move_consistency = { planned: plannedMoves, actual: draftMoves, missing: missingFromDraft, added: addedInDraft };
  console.log(`[pipeline] PLAN→DRAFT move divergence: planned=[${plannedMoves.join(',')}] actual=[${draftMoves.join(',')}] missing=[${missingFromDraft.join(',')}] added=[${addedInDraft.join(',')}]`);
}

async function generateDraftAttempts(state: PipelineState): Promise<void> {
  const { input, isOuterRetry } = state;
  let draftRepairHints: string[] = input.repairHints?.filter(h =>
    !/taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i.test(h)
  ) ?? [];
  const MAX_DRAFT_RETRIES = isOuterRetry ? 1 : 2;
  for (let draftAttempt = 0; draftAttempt <= MAX_DRAFT_RETRIES; draftAttempt++) {
    const repair = buildDraftRepairContext(state, draftRepairHints);
    const { prompt, raw, usage, elapsed, repairBlock } = await callDraftModel(state, draftAttempt, repair);
    recordDraftPromptSize(state, prompt, repairBlock);
    const priorDraft = state.draft;
    const parsed = parseDraftWithSalvage(raw);
    recordDraftDiagnostics(state, draftAttempt, prompt, raw, usage, elapsed, parsed, draftRepairHints);
    state.draft = tagProvenance(parsed.product, {
      pipeline_run: isOuterRetry ? 1 : 0, stage: 'draft', attempt: draftAttempt, model: input.model, timestamp: new Date().toISOString(),
    });
    mergePriorDraftFields(state, priorDraft, repair);
    emitDraftFieldCoverage(state);
    backfillDraftTargets(state.draft, priorDraft);
    const validation = await validateDraftAttempt(state, draftAttempt, repair);
    if (validation.action === 'break') return;
    if (validation.action === 'retry') { draftRepairHints = validation.hints; continue; }
    checkDraftMoveConsistency(state);
    return;
  }
}

async function runDraftStage(state: PipelineState): Promise<void> {
  await generateDraftAttempts(state);
}

async function applyReadabilityEdit(state: PipelineState): Promise<void> {
  const { input, generate, draft } = state;
  if (!draft?.statement) return;
  const editResult = await runReadabilityEditPass(draft.statement, input.audience, generate, input.model, `${input.label}`);
  (draft as Record<string, unknown>).statement = editResult.statement;
  state.editingMeta = editResult.editing_meta;
}

function applyParsedAssumptions(draft: DraftWorkProduct, parsed: { product?: { key_assumptions?: { assumption: string; if_wrong: string }[] } }): void {
  if (parsed.product?.key_assumptions?.length) (draft as Record<string, unknown>).key_assumptions = parsed.product.key_assumptions;
}

async function extractDraftAssumptions(state: PipelineState): Promise<void> {
  const { input, generate, draft } = state;
  if (!draft?.statement || draft.key_assumptions?.length) return;
  try {
    const assumptionsRaw = await generate(assumptionsExtractionPrompt(draft.statement), input.model, { temperature: 0 }, `${input.label} assumptions`);
    const assumptionsParsed = parseStageResponse<{ key_assumptions?: { assumption: string; if_wrong: string }[] }>(assumptionsRaw, 'postDraft');
    applyParsedAssumptions(draft, assumptionsParsed);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Post-draft assumptions extraction failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

async function applyReadabilityAndAssumptions(state: PipelineState): Promise<void> {
  await applyReadabilityEdit(state);
  await extractDraftAssumptions(state);
}

function applyParagraphSplit(state: PipelineState): { applied: boolean; paragraphs: number } {
  const { input, draft } = state;
  if (!draft?.statement || draft.statement.includes('\n\n') || draft.statement.trim().split(/\s+/).length <= AUTO_SPLIT_MIN_WORDS) return { applied: false, paragraphs: 0 };
  warnUnparagraphed(draft.statement, input.label);
  const splitResult = splitIntoParagraphs(draft.statement);
  if (splitResult === draft.statement) return { applied: false, paragraphs: 0 };
  const paragraphs = splitResult.split(/\n\s*\n/).length;
  draft.statement = splitResult;
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `Auto-split single paragraph into ${paragraphs} paragraphs`,
    data: { original_length: draft.statement.length, paragraph_count: paragraphs },
  });
  console.log(`[pipeline] Auto-split single paragraph into ${paragraphs} paragraphs`);
  return { applied: true, paragraphs };
}

function applyCitationScrub(state: PipelineState): { result?: import('../citationResolution.js').ScrubResult; original?: string } {
  const { citationBank, draft } = state;
  if (citationBank.length === 0 || !draft?.statement) return {};
  const original = draft.statement;
  const scrub = scrubCitations(draft.statement, citationBank);
  if (scrub.removed.length === 0) return { original };
  draft.statement = scrub.cleanedDraft;
  console.log(`[pipeline] Citation scrub: removed ${scrub.removed.length} fabricated citation(s): ${scrub.removed.join(', ')}`);
  return { result: scrub, original };
}

async function applyLinkification(state: PipelineState): Promise<boolean> {
  const { input, draft } = state;
  if (!draft?.statement || !input.docTitles) return false;
  const preLinkStatement = draft.statement;
  const { linkifyEvidenceCitations } = await import('../evidenceFromSummaries.js');
  draft.statement = linkifyEvidenceCitations(draft.statement, input.docTitles);
  return draft.statement !== preLinkStatement;
}

function matchTitleCitation(statementLower: string, title: string | undefined): string | null {
  const titleLower = title?.toLowerCase();
  if (titleLower && statementLower.includes(titleLower)) return 'title_exact';
  if (!titleLower) return null;
  const titleWords = titleLower.split(/\s+/).filter((w: string) => w.length > 3);
  if (titleWords.length >= 3 && statementLower.includes(titleWords.slice(0, 4).join(' '))) return 'title_partial';
  return null;
}

function matchDocumentCitation(statement: string, statementLower: string, docId: string, entry: unknown): string | null {
  const slug = docId.replace(/-\d{4}(-\d+)?$/, '').replace(/-/g, ' ');
  const title = typeof entry === 'string' ? entry : (entry as { title?: string } | undefined)?.title;
  const resolvedUrl = typeof entry === 'object' ? (entry as { resolved_url?: string }).resolved_url : undefined;
  if (resolvedUrl && statement.includes(`](${resolvedUrl})`)) return 'markdown_link';
  if (statementLower.includes(docId)) return 'exact_id';
  if (statementLower.includes(slug)) return 'slug';
  return matchTitleCitation(statementLower, title);
}

function collectCitedDocs(state: PipelineState, allDocIds: string[]): Array<{ doc_id: string; title?: string; match_type: string }> {
  const { input, draft } = state;
  const statement = draft!.statement!;
  const statementLower = statement.toLowerCase();
  const docMeta = input.docTitles as import('../evidenceFromSummaries.js').DocTitleMap | import('../evidenceFromSummaries.js').DocMetaMap | undefined;
  const citedDocs: Array<{ doc_id: string; title?: string; match_type: string }> = [];
  for (const docId of allDocIds) {
    const entry = docMeta?.[docId];
    const title = typeof entry === 'string' ? entry : entry?.title;
    const matchType = matchDocumentCitation(statement, statementLower, docId, entry);
    if (matchType) citedDocs.push({ doc_id: docId, title, match_type: matchType });
  }
  return citedDocs;
}

function resolveTraceUrl(meta: unknown) {
  return {
    resolved_url: (meta as { resolved_url?: string })?.resolved_url ?? null,
    url_type: classifyUrl((meta as { resolved_url?: string })?.resolved_url ?? ''),
  };
}

function resolveTraceMeta(input: TurnPipelineInput, docId: string) {
  const metaEntry = input.docTitles?.[docId];
  const meta = typeof metaEntry === 'string' ? { title: metaEntry } : metaEntry;
  return {
    resolved_title: meta?.title ?? docId,
    ...resolveTraceUrl(meta),
    provenance_label: (meta as { provenance_label?: string })?.provenance_label ?? null,
  };
}

function traceCitationFields(cited: { match_type: string } | undefined, linkificationApplied: boolean) {
  return {
    cited: !!cited,
    match_type: cited?.match_type ?? null,
    linkified: linkificationApplied && cited?.match_type !== null,
  };
}

function buildPipelineTraceEntry(input: TurnPipelineInput, docId: string, cited: { match_type: string } | undefined, linkificationApplied: boolean) {
  return { doc_id: docId, ...resolveTraceMeta(input, docId), ...traceCitationFields(cited, linkificationApplied) };
}

function evidenceDocIdsFromWorkProduct(wp: Record<string, unknown>): string[] {
  const facts = (wp.facts as Array<{ doc_id?: string }>) ?? [];
  const keyPoints = (wp.keyPoints as Array<{ doc_id?: string }>) ?? [];
  return [...new Set([...facts.map(f => f.doc_id), ...keyPoints.map(kp => kp.doc_id)].filter(Boolean))] as string[];
}

function recordEvidenceUtilization(state: PipelineState, linkificationApplied: boolean): void {
  const { input, draft, evidenceBlock, stageDiags } = state;
  if (!evidenceBlock || !draft?.statement) return;
  const evidenceDiag = stageDiags.find(d => d.stage === 'evidence');
  if (!evidenceDiag) return;
  const wp = evidenceDiag.work_product as Record<string, unknown>;
  const allDocIds = evidenceDocIdsFromWorkProduct(wp);
  const citedDocs = collectCitedDocs(state, allDocIds);
  const utilizationRate = allDocIds.length > 0 ? citedDocs.length / allDocIds.length : 0;
  wp.evidence_utilization = { total_docs: allDocIds.length, cited_docs: citedDocs, utilization_rate: Math.round(utilizationRate * 100) };
  wp.citation_pipeline = allDocIds.map(docId => buildPipelineTraceEntry(input, docId, citedDocs.find(cd => cd.doc_id === docId), linkificationApplied));
  if (citedDocs.length > 0) console.log(`[pipeline] Evidence utilization: ${citedDocs.length}/${allDocIds.length} source docs cited (${Math.round(utilizationRate * 100)}%)`);
  else console.log(`[pipeline] Evidence utilization: 0/${allDocIds.length} — debater did not cite any source documents from evidence brief`);
}

function addWordNgrams(fragments: Set<string>, text: string): void {
  const words = text.toLowerCase().split(/\s+/);
  for (let w = 0; w <= words.length - 4; w++) fragments.add(words.slice(w, w + 4).join(' '));
}

function addFactFragments(fragments: Set<string>, facts: Array<{ claim?: string }>): void {
  for (const fact of facts) if (fact.claim) addWordNgrams(fragments, fact.claim);
}

function addKeyPointFragments(fragments: Set<string>, keyPoints: Array<{ point?: string; verbatim?: string }>): void {
  for (const kp of keyPoints) {
    for (const text of [keyPointText(kp.point), keyPointText(kp.verbatim)]) {
      if (text) addWordNgrams(fragments, text);
    }
  }
}

function buildGroundedFragments(evidenceWp: Record<string, unknown> | undefined): Set<string> {
  const groundedFragments = new Set<string>();
  addFactFragments(groundedFragments, (evidenceWp?.facts as Array<{ claim?: string }>) ?? []);
  addKeyPointFragments(groundedFragments, (evidenceWp?.keyPoints as Array<{ point?: string; verbatim?: string }>) ?? []);
  return groundedFragments;
}

function findUngroundedClaims(statement: string, groundedFragments: Set<string>): Array<{ claim: string; reason: string }> {
  const sentences = statement.replace(/\n+/g, ' ').split(/(?<=[.!?])\s+/).filter(s => s.length > 30);
  const specificPattern = /(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+.*(?:study|report|found|showed|documented|revealed))|(?:(?:a|the)\s+\d{4}\s+(?:study|report|survey|analysis))|(?:[A-Z][a-z]+'s?\s+(?:scrapped|hiring|recruiting|algorithm))/;
  const ungroundedClaims: Array<{ claim: string; reason: string }> = [];
  for (const sentence of sentences) {
    if (!specificPattern.test(sentence)) continue;
    const sentWords = sentence.toLowerCase().split(/\s+/);
    let isGrounded = false;
    for (let w = 0; w <= sentWords.length - 4; w++) {
      if (groundedFragments.has(sentWords.slice(w, w + 4).join(' '))) { isGrounded = true; break; }
    }
    if (!isGrounded) ungroundedClaims.push({ claim: sentence.length > 150 ? sentence.slice(0, 147) + '...' : sentence, reason: 'Not found in evidence block or source corpus — from model general knowledge' });
  }
  return ungroundedClaims;
}

function detectUngroundedClaims(state: PipelineState): void {
  const { draft, stageDiags } = state;
  if (!draft?.statement) return;
  const evidenceDiag = stageDiags.find(d => d.stage === 'evidence');
  const evidenceWp = evidenceDiag?.work_product as Record<string, unknown> | undefined;
  const ungroundedClaims = findUngroundedClaims(draft.statement, buildGroundedFragments(evidenceWp));
  if (ungroundedClaims.length === 0) return;
  if (evidenceWp) evidenceWp.ungrounded_claims = ungroundedClaims;
  console.log(`[pipeline] Ungrounded claims: ${ungroundedClaims.length} factual assertions not traceable to source corpus — ${ungroundedClaims.map(c => c.claim.slice(0, 120)).join('; ')}`);
}

function validateDraftCitations(state: PipelineState): string[] {
  const { citationBank, draft } = state;
  if (citationBank.length === 0 || !draft?.statement) return [];
  const warnings = validateCitationsAgainstBank(draft.statement, citationBank);
  if (warnings.length === 0) return [];
  const citationWarnings = warnings.map(w => `${w.citation}: ${w.reason}`);
  console.log(`[pipeline] Citation validation: ${warnings.length} warning(s): ${citationWarnings.join('; ')}`);
  return citationWarnings;
}

function computeScrubDiff(original: string, cleaned: string) {
  const origLines = original.split('\n');
  const cleanedLines = cleaned.split('\n');
  let linesRemoved = 0;
  let linesModified = 0;
  const maxLen = Math.max(origLines.length, cleanedLines.length);
  for (let li = 0; li < maxLen; li++) {
    if (li >= cleanedLines.length) { linesRemoved++; continue; }
    if (li >= origLines.length) continue;
    if (origLines[li] !== cleanedLines[li]) linesModified++;
  }
  return { lines_removed: linesRemoved, lines_modified: linesModified, original_length: original.length, cleaned_length: cleaned.length };
}

function buildCitationDiagnostics(state: PipelineState, citationMatches: ReturnType<typeof extractCitationMatches>, fabrications: CitationResolutionDiagnostics['fabrications'], citationWarnings: string[], resolutionTimeMs: number): CitationResolutionDiagnostics {
  const { citationBank, citationPathUsed } = state;
  return {
    path: citationPathUsed, bank_size: citationBank.length, bank_sources: citationBank.map(e => e.doc_id),
    citations_extracted: citationMatches.length + fabrications.length, citations_matched: citationMatches.length,
    citations_fabricated: fabrications.length, resolution_time_ms: resolutionTimeMs,
    matches: citationMatches, fabrications, warnings: citationWarnings,
  };
}

function applyScrubDiagnostics(diagnostics: CitationResolutionDiagnostics, original: string | undefined, result: import('../citationResolution.js').ScrubResult | undefined): void {
  if (!original || !result) return;
  diagnostics.scrub_diff = computeScrubDiff(original, result.cleanedDraft);
  diagnostics.scrub_original = original;
}

function recordCitationResolution(state: PipelineState, scrub: { result?: import('../citationResolution.js').ScrubResult; original?: string }, citationWarnings: string[]): void {
  const { citationBank, draft, stageDiags, evidenceDocIds, ignoredEvidenceDocIds } = state;
  if (citationBank.length === 0) return;
  const draftDiag = [...stageDiags].reverse().find(d => d.stage === 'draft');
  if (!draftDiag) return;
  const citationResolutionT0 = Date.now();
  const citationMatches = draft?.statement ? extractCitationMatches(draft.statement, citationBank) : [];
  const citationFabrications = scrub.result?.fabrications ?? [];
  const diagnostics = buildCitationDiagnostics(state, citationMatches, citationFabrications, citationWarnings, state.citationBankBuildTime + (Date.now() - citationResolutionT0));
  applyScrubDiagnostics(diagnostics, scrub.original, scrub.result);
  (draftDiag as Record<string, unknown>).citation_resolution = diagnostics;
  const citedDocIds = new Set(citationMatches.map(m => m.doc_id));
  for (const docId of evidenceDocIds) if (!citedDocIds.has(docId)) ignoredEvidenceDocIds.push(docId);
}

function recordPostDraftDiagnostics(state: PipelineState, elapsed: number, split: { applied: boolean; paragraphs: number }, scrub: { result?: import('../citationResolution.js').ScrubResult }, linksAdded: boolean, citationWarnings: string[]): void {
  const { input, ignoredEvidenceDocIds, stageDiags } = state;
  stageDiags.push({
    stage: 'postDraft', prompt: '', raw_response: '', model: input.model, temperature: 0, response_time_ms: elapsed,
    work_product: {
      auto_split: split.applied, auto_split_paragraphs: split.applied ? split.paragraphs : 0,
      citations_scrubbed: scrub.result?.removed?.length ?? 0, scrubbed_citations: scrub.result?.removed ?? [],
      links_added: linksAdded ? 1 : 0, citation_warnings: citationWarnings.length, citation_warning_details: citationWarnings,
      ignored_evidence_docs: ignoredEvidenceDocIds.length,
      ignored_evidence_titles: ignoredEvidenceDocIds.map(id => {
        const entry = (input.docTitles as import('../evidenceFromSummaries.js').DocTitleMap | import('../evidenceFromSummaries.js').DocMetaMap | undefined)?.[id];
        return typeof entry === 'string' ? entry : entry?.title ?? id;
      }),
    },
  });
}

async function runPostDraftStage(state: PipelineState): Promise<void> {
  state.onProgress?.('postDraft', `${state.input.label} post-processing draft...`, { step: ++state.step, total: state.totalStages });
  await applyReadabilityAndAssumptions(state);
  const postDraftT0 = Date.now();
  const split = applyParagraphSplit(state);
  const scrub = applyCitationScrub(state);
  state.draftJson = toPromptJson(state.draft);
  const linkificationApplied = await applyLinkification(state);
  recordEvidenceUtilization(state, linkificationApplied);
  detectUngroundedClaims(state);
  const citationWarnings = validateDraftCitations(state);
  recordCitationResolution(state, scrub, citationWarnings);
  recordPostDraftDiagnostics(state, Date.now() - postDraftT0, split, scrub, linkificationApplied, citationWarnings);
}

function buildPreRepairGate(state: PipelineState, result: ReturnType<typeof parseDraftQualityResult>) {
  const { input } = state;
  const topicAligned = result.topic_aligned !== false;
  const engages = result.engages ?? true;
  const allPass = result.grounded && result.falsifiable && engages && topicAligned;
  const topicRepairHint = !topicAligned && input.topicScope
    ? offScopeRepairHint(classifyOffScopeDrift(result.weaknesses, input.topicScope), input.topicScope) : undefined;
  const allWeaknesses = topicRepairHint ? [...result.weaknesses, topicRepairHint] : result.weaknesses;
  const preRepairGate: DraftQualityGateResult = {
    grounded: result.grounded, falsifiable: result.falsifiable, engages, topic_aligned: topicAligned,
    pass: allPass, weaknesses: allWeaknesses,
  };
  return { preRepairGate, topicAligned, triggeredRegen: !allPass && allWeaknesses.length > 0 };
}

async function performInitialQualityCheck(state: PipelineState): Promise<{ triggeredRegen: boolean; preRepairGate: DraftQualityGateResult }> {
  const { input, stageInput, stageDiags, promptComponentChars, plan, effectivePreCheckGenerate, draft } = state;
  const prompt = draftQualityCheckPrompt(
    draft!.statement!, input.lastOpponentStatement, input.label, input.pov, input.phase,
    typeof (stageInput as Record<string, unknown>).round === 'number' ? (stageInput as Record<string, unknown>).round as number : 3,
    plan?.planned_moves,
  );
  const t0 = Date.now();
  const raw = await effectivePreCheckGenerate(prompt, input.preCheckModel!, { temperature: 0.1 }, `${input.label} draft-quality-check`);
  const result = parseDraftQualityResult(raw);
  stageDiags.push({
    stage: 'draft_quality', prompt, raw_response: raw, model: input.preCheckModel!, temperature: 0.1,
    response_time_ms: Date.now() - t0, work_product: result as unknown as Record<string, unknown>, prompt_component_chars: promptComponentChars,
  });
  const { preRepairGate, topicAligned, triggeredRegen } = buildPreRepairGate(state, result);
  state.topicAlignmentResult = { topic_aligned: topicAligned, repaired: triggeredRegen, draft_attempt: 1 };
  state.qualityGateResult = { pre_repair: preRepairGate };
  getGlobalRecorder()?.record({
    type: 'turn.quality_gate', component: 'turn-pipeline', level: preRepairGate.pass ? 'info' : 'warn', speaker: input.label,
    message: `Draft quality gate ${preRepairGate.pass ? 'passed' : 'failed'}`,
    data: { ...preRepairGate, triggered_regen: triggeredRegen },
  });
  return { triggeredRegen, preRepairGate };
}

function injectQualityRetryBlocks(text: string, repairBlock: string, citationBankBlock: string): string {
  let result = text;
  if (repairBlock) {
    result = result.replace(/Respond ONLY with a JSON/, `${repairBlock}\nRespond ONLY with a JSON`);
    if (!result.includes('CORRECTIONS REQUIRED') && !result.includes('MANDATORY CORRECTION')) result += repairBlock;
  }
  if (citationBankBlock) result = result.replace(/Respond ONLY with a JSON/, `${citationBankBlock}\n\nRespond ONLY with a JSON`);
  return result;
}

async function callQualityRetryModel(state: PipelineState, weaknesses: string[]) {
  const { input, generate, envelopeGenerate, temps, draftModel, stageInput, briefJson, planJson, citationBankBlock, draft } = state;
  const repairBlock = buildRepairBlock(weaknesses, draft!.statement!);
  const t0 = Date.now();
  if (envelopeGenerate) {
    const env = draftStageEnvelope(stageInput, briefJson, planJson);
    env.layer4_variable = injectQualityRetryBlocks(env.layer4_variable, repairBlock, citationBankBlock);
    const resp = await envelopeGenerate({ envelope: env, model: draftModel, options: { temperature: temps.draft_temperature } }, `${input.label} draft (quality retry)`);
    return { prompt: flattenEnvelope(env), raw: resp.text, usage: resp.usage, elapsed: Date.now() - t0 };
  }
  const prompt = injectQualityRetryBlocks(draftStagePrompt(stageInput, briefJson, planJson), repairBlock, citationBankBlock);
  const raw = await generate(prompt, draftModel, { temperature: temps.draft_temperature }, `${input.label} draft (quality retry)`);
  return { prompt, raw, usage: undefined, elapsed: Date.now() - t0 };
}

async function retryQualityDraft(state: PipelineState, weaknesses: string[]): Promise<void> {
  const { input, stageDiags, promptComponentChars, draftModel, temps, isOuterRetry } = state;
  const { prompt, raw, usage, elapsed } = await callQualityRetryModel(state, weaknesses);
  const parsed = parseStageResponse<DraftWorkProduct>(raw, 'draft');
  stageDiags.push({
    stage: 'draft', prompt, raw_response: raw, model: draftModel, temperature: temps.draft_temperature,
    response_time_ms: elapsed, work_product: parsed.product as unknown as Record<string, unknown>, parse_error: parsed.error,
    prompt_component_chars: promptComponentChars, input_tokens: usage?.inputTokens, output_tokens: usage?.outputTokens,
  });
  if (parsed.error || !parsed.product?.statement) return;
  state.draft = tagProvenance(parsed.product, {
    pipeline_run: isOuterRetry ? 1 : 0, stage: 'draft', attempt: 1, model: input.model, timestamp: new Date().toISOString(),
  });
  state.draftJson = toPromptJson(state.draft);
  console.log(`[pipeline] Draft quality retry produced new draft`);
}

function evaluateRepairOutcome(preRepairGate: DraftQualityGateResult, postCheckParsed: ReturnType<typeof parseDraftQualityResult>) {
  const postTopicAligned = postCheckParsed.topic_aligned !== false;
  const postEngages = postCheckParsed.engages ?? true;
  const postAllPass = postCheckParsed.grounded && postCheckParsed.falsifiable && postEngages && postTopicAligned;
  const postRepairGate: DraftQualityGateResult = {
    grounded: postCheckParsed.grounded, falsifiable: postCheckParsed.falsifiable,
    engages: postEngages, topic_aligned: postTopicAligned, pass: postAllPass, weaknesses: postCheckParsed.weaknesses,
  };
  const prePassCount = [preRepairGate.grounded, preRepairGate.falsifiable, preRepairGate.engages, preRepairGate.topic_aligned].filter(Boolean).length;
  const postPassCount = postAllPass ? 4 : [postCheckParsed.grounded, postCheckParsed.falsifiable, postEngages, postTopicAligned].filter(Boolean).length;
  const repairOutcome: 'fixed' | 'partial' | 'unchanged' = postAllPass ? 'fixed' : postPassCount > prePassCount ? 'partial' : 'unchanged';
  return { postRepairGate, postTopicAligned, postAllPass, repairOutcome };
}

function recordRepairOutcome(state: PipelineState, preRepairGate: DraftQualityGateResult, outcome: ReturnType<typeof evaluateRepairOutcome>): void {
  const { input } = state;
  const { postRepairGate, postTopicAligned, postAllPass, repairOutcome } = outcome;
  state.qualityGateResult = { pre_repair: preRepairGate, post_repair: postRepairGate, repair_outcome: repairOutcome };
  if (postTopicAligned) state.topicAlignmentResult = { topic_aligned: true, repaired: true, draft_attempt: 2 };
  getGlobalRecorder()?.record({
    type: 'turn.quality_gate_repair', component: 'turn-pipeline', level: postAllPass ? 'info' : 'warn', speaker: input.label,
    message: `Post-repair quality gate: ${repairOutcome}`,
    data: { repair_outcome: repairOutcome, pre: preRepairGate, post: postRepairGate },
  });
}

async function recheckDraftQuality(state: PipelineState, preRepairGate: DraftQualityGateResult): Promise<void> {
  const { input, stageInput, stageDiags, promptComponentChars, plan, effectivePreCheckGenerate, draft } = state;
  if (!draft?.statement) return;
  const prompt = draftQualityCheckPrompt(
    draft.statement, input.lastOpponentStatement!, input.label, input.pov, input.phase,
    typeof (stageInput as Record<string, unknown>).round === 'number' ? (stageInput as Record<string, unknown>).round as number : 3,
    plan?.planned_moves,
  );
  const t0 = Date.now();
  try {
    const raw = await effectivePreCheckGenerate(prompt, input.preCheckModel!, { temperature: 0.1 }, `${input.label} draft-quality-recheck`);
    const parsed = parseDraftQualityResult(raw);
    stageDiags.push({
      stage: 'draft_quality', prompt, raw_response: raw, model: input.preCheckModel!, temperature: 0.1,
      response_time_ms: Date.now() - t0, work_product: parsed as unknown as Record<string, unknown>, prompt_component_chars: promptComponentChars,
    });
    const outcome = evaluateRepairOutcome(preRepairGate, parsed);
    recordRepairOutcome(state, preRepairGate, outcome);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Post-repair quality re-check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

function shouldRunQualityPreCheck(state: PipelineState): boolean {
  const { input, effectivePreCheckGenerate, isOuterRetry, draft } = state;
  return !isOuterRetry && !input.skipPreCheck && !!effectivePreCheckGenerate && !!input.preCheckModel && !!draft?.statement;
}

async function runQualityPreCheckStage(state: PipelineState): Promise<void> {
  const { input } = state;
  if (!shouldRunQualityPreCheck(state)) return;
  state.onProgress?.('draft_quality', `${input.label} is quality-checking draft...`, { step: ++state.step, total: state.totalStages });
  try {
    const { triggeredRegen, preRepairGate } = await performInitialQualityCheck(state);
    if (!triggeredRegen) return;
    console.log(`[pipeline] Draft quality pre-check failed: ${preRepairGate.weaknesses.join('; ')}`);
    await retryQualityDraft(state, preRepairGate.weaknesses);
    await recheckDraftQuality(state, preRepairGate);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Draft quality pre-check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.warn(`[pipeline] Draft quality pre-check failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
  }
}

async function callCiteModel(state: PipelineState, citeAttempt: number, citeStep: number, repairHints: string[]) {
  const { input, generate, onProgress, envelopeGenerate, temps, citeModel, stageInput, planJson, draftJson } = state;
  onProgress?.('cite', `${input.label} is citing${citeAttempt > 0 ? ` (retry ${citeAttempt})` : ''}...`, citeAttempt === 0 ? { step: citeStep, total: state.totalStages } : { step: citeStep, total: state.totalStages });
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `${input.label} entering CITE stage (attempt ${citeAttempt})`,
    data: { stage: 'cite', action: 'enter', attempt: citeAttempt },
  });
  const repairBlock = repairHints.length > 0
    ? `\n\n=== CITATION REPAIR HINTS (from prior failed attempt) ===\n${repairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your taxonomy references.`
    : '';
  const t0 = Date.now();
  if (envelopeGenerate) {
    const env = citeStageEnvelope(stageInput, planJson, draftJson);
    env.layer4_variable += repairBlock;
    const resp = await envelopeGenerate({ envelope: env, model: citeModel, options: { temperature: temps.cite_temperature } }, `${input.label} cite`);
    return { prompt: flattenEnvelope(env), raw: resp.text, usage: resp.usage, elapsed: Date.now() - t0 };
  }
  const prompt = citeStagePrompt(stageInput, planJson, draftJson) + repairBlock;
  const raw = await generate(prompt, citeModel, { temperature: temps.cite_temperature }, `${input.label} cite`);
  return { prompt, raw, usage: undefined, elapsed: Date.now() - t0 };
}

function validateCiteAttempt(state: PipelineState, citeAttempt: number, product: CiteWorkProduct): string[] | null {
  const { input, plan, stageDiags, MAX_STAGE_RETRIES } = state;
  if (!product) return null;
  const citeVal = validateCiteStage({
    taxonomyRefs: (product.taxonomy_refs ?? []) as import('../types.js').TaxonomyRef[],
    policyRefs: product.policy_refs as (string | { policy_id: string; relevance?: string })[] | undefined,
    knownNodeIds: new Set(input.availablePovNodeIds ?? []), policyIds: new Set(input.availablePolicyIds ?? []),
    priorTurns: (input as Record<string, unknown>).priorTurns as import('../types.js').TranscriptEntry[] ?? [],
    speaker: input.label, targetNodes: plan?.target_nodes,
  });
  const lastDiag = stageDiags[stageDiags.length - 1];
  (lastDiag as Record<string, unknown>).stage_validation = { pass: citeVal.pass, hints: citeVal.repairHints };
  if (citeVal.errorHints.length === 0 || citeAttempt >= MAX_STAGE_RETRIES) return null;
  (lastDiag as Record<string, unknown>).validation_failed = true;
  (lastDiag as Record<string, unknown>).validation_errors = [...citeVal.errorHints];
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn', speaker: input.label,
    message: `CITE repair attempt ${citeAttempt}: ${citeVal.errorHints.length} error(s)`,
    data: { stage: 'cite', attempt: citeAttempt, hints: citeVal.errorHints },
  });
  console.log(`[pipeline] Cite validation errors (attempt ${citeAttempt}), retrying: ${citeVal.errorHints.join('; ')}`);
  return citeVal.errorHints;
}

function recordCiteDiagnostics(state: PipelineState, attempt: number, prompt: string, raw: string, usage: { inputTokens: number; outputTokens: number } | undefined, elapsed: number, parsed: ReturnType<typeof parseStageResponse<CiteWorkProduct>>, repairHints: string[]): void {
  const { citeModel, temps, isOuterRetry, stageDiags, promptComponentChars } = state;
  stageDiags.push({
    stage: 'cite', prompt, raw_response: raw, model: citeModel, temperature: temps.cite_temperature,
    response_time_ms: elapsed, work_product: parsed.product as unknown as Record<string, unknown>, parse_error: parsed.error,
    retry_trigger: isOuterRetry ? 'orchestration-rerun' : attempt > 0 ? 'stage-retry' : 'initial',
    repair_hints_in: repairHints.length > 0 ? [...repairHints] : undefined,
    prompt_component_chars: promptComponentChars, input_tokens: usage?.inputTokens, output_tokens: usage?.outputTokens,
  });
}

async function generateCiteAttempts(state: PipelineState): Promise<void> {
  const { input, MAX_STAGE_RETRIES } = state;
  let citeRepairHints: string[] = input.repairHints?.filter(h =>
    /taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i.test(h)
  ) ?? [];
  let citeStep = 0;
  for (let citeAttempt = 0; citeAttempt <= MAX_STAGE_RETRIES; citeAttempt++) {
    if (citeAttempt === 0) citeStep = ++state.step;
    const { prompt, raw, usage, elapsed } = await callCiteModel(state, citeAttempt, citeStep, citeRepairHints);
    const citeParsed = parseStageResponse<CiteWorkProduct>(raw, 'cite');
    recordCiteDiagnostics(state, citeAttempt, prompt, raw, usage, elapsed, citeParsed, citeRepairHints);
    const repairHints = validateCiteAttempt(state, citeAttempt, citeParsed.product);
    if (repairHints) { citeRepairHints = repairHints; continue; }
    state.cite = citeParsed.product;
    return;
  }
}

async function retryWeakCiteRefs(state: PipelineState, citeStep: number): Promise<number> {
  const { input, generate, stageInput, stageDiags, promptComponentChars, citeModel, temps, draftJson, cite } = state;
  if (!cite) return 0;
  const weakRefs = (cite.taxonomy_refs ?? []).filter(r => (r.relevance ?? '').trim().length < 40 || isFillerRelevance((r.relevance ?? '').trim()));
  if (weakRefs.length === 0) return 0;
  console.log(`[pipeline] ${weakRefs.length} weak taxonomy_refs detected, running cite retry for: ${weakRefs.map(r => r.node_id).join(', ')}`);
  state.onProgress?.('cite', `${input.label} is strengthening refs...`, { step: citeStep, total: state.totalStages });
  const prompt = citeRetryPrompt(weakRefs.map(r => ({ node_id: r.node_id, relevance: r.relevance ?? '' })), draftJson, stageInput.taxonomyContext);
  const t0 = Date.now();
  const raw = await generate(prompt, citeModel, { temperature: temps.cite_temperature }, `${input.label} cite-retry`);
  const parsed = parseStageResponse<{ taxonomy_refs: import('../types.js').TaxonomyRef[] }>(raw, 'cite');
  stageDiags.push({
    stage: 'cite', prompt, raw_response: raw, model: citeModel, temperature: temps.cite_temperature,
    response_time_ms: Date.now() - t0, work_product: parsed.product as unknown as Record<string, unknown>, parse_error: parsed.error,
    prompt_component_chars: promptComponentChars,
  });
  if (parsed.error || !parsed.product?.taxonomy_refs) return weakRefs.length;
  const weakIds = new Set(weakRefs.map(r => r.node_id));
  state.cite = { ...cite, taxonomy_refs: [...cite.taxonomy_refs.filter(r => !weakIds.has(r.node_id)), ...parsed.product.taxonomy_refs] };
  return weakRefs.length;
}

function recordCiteQuality(state: PipelineState, weakRefCount: number): void {
  const { input, cite } = state;
  if (!cite?.taxonomy_refs) return;
  const refs = cite.taxonomy_refs as import('../types.js').TaxonomyRef[];
  const novelRefs = refs.filter(r => !(input.priorRefs ?? []).includes(r.node_id));
  const fillerCount = refs.filter(r => isFillerRelevance((r.relevance ?? '').trim())).length;
  getGlobalRecorder()?.record({
    type: 'turn.cite_quality', component: 'turn-pipeline', level: 'info', speaker: input.label,
    message: `Cite quality: ${refs.length} refs, ${novelRefs.length} novel, ${fillerCount} filler`,
    data: { refs_count: refs.length, novel_refs: novelRefs.length, filler_strengthened: weakRefCount, filler_dropped: fillerCount },
  });
}

async function runCiteStage(state: PipelineState): Promise<void> {
  const citeStep = state.step + 1;
  await generateCiteAttempts(state);
  const weakRefCount = await retryWeakCiteRefs(state, citeStep);
  recordCiteQuality(state, weakRefCount);
}

export async function runTurnPipeline(
  input: TurnPipelineInput,
  generate: StageGenerateFn,
  onProgress?: StageProgressFn,
  envelopeGenerate?: EnvelopeGenerateFn,
  preCheckGenerate?: StageGenerateFn,
): Promise<TurnPipelineResult> {
  const state = createPipelineState(input, generate, onProgress, envelopeGenerate, preCheckGenerate);
  await runBriefStage(state);
  await runPlanStage(state);

  if (input.frozenDraft) {
    state.draft = input.frozenDraft;
    state.draftJson = toPromptJson(state.draft);
    state.evidenceBlock = input.frozenEvidenceBlock ?? '';
    console.log(`[pipeline] Draft stage FROZEN — reusing prior output (skipping evidence, linkification, pre-check)`);
  } else {
    await runEvidenceStage(state);
    await runCitationBankStage(state);
    await runDraftStage(state);
    await runPostDraftStage(state);
    await runQualityPreCheckStage(state);
  }

  await runCiteStage(state);
  return {
    brief: state.brief,
    plan: state.plan!,
    draft: state.draft!,
    cite: state.cite!,
    evidenceBlock: state.evidenceBlock,
    ignoredEvidenceDocIds: state.ignoredEvidenceDocIds.length > 0 ? state.ignoredEvidenceDocIds : undefined,
    stage_diagnostics: state.stageDiags,
    total_time_ms: Date.now() - state.pipelineStart,
    editing_meta: state.editingMeta,
    topicAlignmentResult: state.topicAlignmentResult,
    qualityGateResult: state.qualityGateResult,
    degraded_turn: state.degradedTurn || undefined,
  };
}
