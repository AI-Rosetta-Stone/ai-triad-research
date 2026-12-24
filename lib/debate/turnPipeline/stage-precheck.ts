// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's Stage 3.5 DRAFT QUALITY PRE-CHECK, moved here unchanged from runTurn.ts and split so each step is a
// function: the check (announce, call, gate, event), the quality retry (envelope or prompt call, then the new draft), and the
// post-repair re-check (call, gate, outcome, event). What it reads is the StageRun and PreCheckInputs; what it writes is the
// PreCheckState it is given and returns, `run.stageDiags`, and the progress step (p/396#64). Characterization: #7881.

import type { DraftWorkProduct, PlanWorkProduct, DraftQualityGateResult, TurnPipelineResult } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { parseDraftQualityResult } from '../turnValidator.js';
import { draftStagePrompt, draftQualityCheckPrompt, classifyOffScopeDrift, offScopeRepairHint } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { draftStageEnvelope } from '../envelopes.js';
import { withTargetedClaims } from './targetedClaims.js';
import { parseStageResponse, tagProvenance, toPromptJson } from './runTurn-stages.js';
import { buildRepairBlock } from './microFix.js';
import type { StageGenerateFn } from './types.js';
import { UNKNOWN_ROUND_DEFAULT, type StageRun, type StageTemperatures } from './stage-context.js';

/** What PRE-CHECK reads besides the StageRun: the brief and plan JSON, the plan, the citation-bank block, the draft model and
 *  temperatures, and the generator for the check (the caller's pre-check generator, or the main one, t/317). */
export interface PreCheckInputs {
  briefJson: string;
  planJson: string;
  plan: PlanWorkProduct;
  citationBankBlock: string;
  draftModel: string;
  temps: StageTemperatures;
  /** The check's generator; the gate tests it, so the type keeps undefined (runTurnPipeline always passes one). */
  preCheckGenerate: StageGenerateFn | undefined;
}

/** What PRE-CHECK may change: the draft and its JSON (a quality retry replaces them) and the two results it records. */
export interface PreCheckState {
  draft: DraftWorkProduct | undefined;
  draftJson: string;
  topicAlignmentResult: { topic_aligned: boolean; repaired: boolean; draft_attempt: number } | undefined; // runTurnPipeline's own type for it
  qualityGateResult: TurnPipelineResult['qualityGateResult'];
}

/** The StageRun once the gate has passed: a check model is set. */
type CheckRun = StageRun & { input: StageRun['input'] & { preCheckModel: string } };
type QualityResult = ReturnType<typeof parseDraftQualityResult>;
type RetryCall = { retryDraftPrompt: string; retryDraftRaw: string; retryDraftUsage: { inputTokens: number; outputTokens: number } | undefined };

/** The progress event (the step advances) and the check prompt for the draft. */
function announceQualityCheck(run: CheckRun, draft: DraftWorkProduct, plan: PlanWorkProduct): string {
  const { input, onProgress, totalStages } = run;
  onProgress?.('draft_quality', `${input.label} is quality-checking draft...`, { step: run.nextStep(), total: totalStages });
  const preCheckPromptText = draftQualityCheckPrompt(
    draft.statement,
    input.lastOpponentStatement,
    input.label,
    input.pov,
    input.phase,
    input.round ?? UNKNOWN_ROUND_DEFAULT,
    plan?.planned_moves,
    undefined,
    input.camps,
  );
  return preCheckPromptText;
}

/** The check call and its diagnostic. */
async function requestQualityCheck(run: CheckRun, d: PreCheckInputs, preCheckPromptText: string, preCheckT0: number): Promise<QualityResult> {
  const { input, stageDiags, promptComponentChars } = run;
  const effectivePreCheckGenerate = d.preCheckGenerate!; // only reached once the gate has passed
  const preCheckRaw = await effectivePreCheckGenerate(
    preCheckPromptText,
    input.preCheckModel,
    { temperature: 0.1 },
    `${input.label} draft-quality-check`,
  );
  const preCheckElapsed = Date.now() - preCheckT0;
  const preCheckResult = parseDraftQualityResult(preCheckRaw);
  stageDiags.push({
    stage: 'draft_quality',
    prompt: preCheckPromptText,
    raw_response: preCheckRaw,
    model: input.preCheckModel,
    temperature: 0.1,
    response_time_ms: preCheckElapsed,
    work_product: preCheckResult as unknown as Record<string, unknown>,
    prompt_component_chars: promptComponentChars,
  });
  return preCheckResult;
}

/** The check's weaknesses, plus the topic-scope repair hint when the draft is off-topic and the turn has a scope. */
function scopeHintedWeaknesses(input: StageRun['input'], preCheckResult: QualityResult, topicAligned: boolean): string[] {
  const topicRepairHint = !topicAligned && input.topicScope
    ? offScopeRepairHint(classifyOffScopeDrift(preCheckResult.weaknesses, input.topicScope), input.topicScope)
    : undefined;
  const allWeaknesses = topicRepairHint
    ? [...preCheckResult.weaknesses, topicRepairHint]
    : preCheckResult.weaknesses;
  return allWeaknesses;
}

/** The gate: each answer (engages defaults to a pass on an opening turn), whether it all passes, and whether to retry. */
function qualityGateOf(input: StageRun['input'], preCheckResult: QualityResult) {
  const topicAligned = preCheckResult.topic_aligned !== false;
  const engages = preCheckResult.engages ?? true; // No opponent on opening turn — auto-pass
  const allPass = preCheckResult.grounded && preCheckResult.falsifiable && engages && topicAligned;
  const allWeaknesses = scopeHintedWeaknesses(input, preCheckResult, topicAligned);
  const triggeredRegen = !allPass && allWeaknesses.length > 0;
  const preRepairGate: DraftQualityGateResult = {
    grounded: preCheckResult.grounded,
    falsifiable: preCheckResult.falsifiable,
    engages,
    topic_aligned: topicAligned,
    pass: allPass,
    weaknesses: allWeaknesses,
  };
  return { topicAligned, allPass, allWeaknesses, triggeredRegen, preRepairGate };
}

function recordQualityGate(input: StageRun['input'], allPass: boolean, preRepairGate: DraftQualityGateResult, triggeredRegen: boolean): void {
  getGlobalRecorder()?.record({
    type: 'turn.quality_gate', component: 'turn-pipeline', level: allPass ? 'info' : 'warn',
    speaker: input.label,
    message: `Draft quality gate ${allPass ? 'passed' : 'failed'}`,
    data: {
      ...preRepairGate,
      triggered_regen: triggeredRegen,
    },
  });
}

/** The quality retry through the envelope generator: repair block and citation bank placed in the envelope. */
async function qualityRetryViaEnvelope(run: StageRun, d: PreCheckInputs, repairBlock: string): Promise<RetryCall> {
  const { input, stageInput } = run;
  const envelopeGenerate = run.envelopeGenerate!;
  const { briefJson, planJson, citationBankBlock, draftModel, temps } = d;
  let retryDraftPrompt: string;
  let retryDraftRaw: string;
  let retryDraftUsage: { inputTokens: number; outputTokens: number } | undefined;
  const env = draftStageEnvelope(withTargetedClaims(stageInput, planJson, 'plan'), briefJson, planJson);
  if (repairBlock) {
    env.layer4_variable = env.layer4_variable.replace(
      /Respond ONLY with a JSON/,
      `${repairBlock}\nRespond ONLY with a JSON`,
    );
    if (!env.layer4_variable.includes('CORRECTIONS REQUIRED') && !env.layer4_variable.includes('MANDATORY CORRECTION')) {
      env.layer4_variable += repairBlock;
    }
  }
  // Inject citation bank in quality retry
  if (citationBankBlock) {
    env.layer4_variable = env.layer4_variable.replace(
      /Respond ONLY with a JSON/,
      `${citationBankBlock}\n\nRespond ONLY with a JSON`,
    );
  }
  retryDraftPrompt = flattenEnvelope(env);
  const resp = await envelopeGenerate({ envelope: env, model: draftModel, options: { temperature: temps.draft_temperature } }, `${input.label} draft (quality retry)`);
  retryDraftRaw = resp.text;
  retryDraftUsage = resp.usage;
  return { retryDraftPrompt, retryDraftRaw, retryDraftUsage };
}

/** The quality retry through the prompt generator: repair block and citation bank placed in the prompt. */
async function qualityRetryViaPrompt(run: StageRun, d: PreCheckInputs, repairBlock: string): Promise<RetryCall> {
  const { input, stageInput, generate } = run;
  const { briefJson, planJson, citationBankBlock, draftModel, temps } = d;
  let retryDraftPrompt: string;
  let retryDraftRaw: string;
  let retryDraftUsage: { inputTokens: number; outputTokens: number } | undefined;
  retryDraftPrompt = draftStagePrompt(withTargetedClaims(stageInput, planJson, 'plan'), briefJson, planJson);
  if (repairBlock) {
    retryDraftPrompt = retryDraftPrompt.replace(
      /Respond ONLY with a JSON/,
      `${repairBlock}\nRespond ONLY with a JSON`,
    );
    if (!retryDraftPrompt.includes('CORRECTIONS REQUIRED') && !retryDraftPrompt.includes('MANDATORY CORRECTION')) {
      retryDraftPrompt += repairBlock;
    }
  }
  // Inject citation bank in quality retry
  if (citationBankBlock) {
    retryDraftPrompt = retryDraftPrompt.replace(
      /Respond ONLY with a JSON/,
      `${citationBankBlock}\n\nRespond ONLY with a JSON`,
    );
  }
  retryDraftRaw = await generate(retryDraftPrompt, draftModel, { temperature: temps.draft_temperature }, `${input.label} draft (quality retry)`);
  return { retryDraftPrompt, retryDraftRaw, retryDraftUsage };
}

/** The quality retry: the call, its diagnostic, and (when the reply is a usable draft) the new draft and its JSON. */
async function qualityRetry(run: StageRun, d: PreCheckInputs, draft: DraftWorkProduct, allWeaknesses: string[]): Promise<{ draft: DraftWorkProduct; draftJson: string | undefined }> {
  const { input, envelopeGenerate, isOuterRetry, stageDiags, promptComponentChars } = run;
  const { draftModel, temps } = d;
  let draftJson: string | undefined;
  let draftRepairHints: string[];
  console.log(`[pipeline] Draft quality pre-check failed: ${allWeaknesses.join('; ')}`);
  // Re-run just the draft with quality weaknesses as repair hints
  draftRepairHints = allWeaknesses;
  const repairBlock = buildRepairBlock(draftRepairHints, input.camps, draft.statement);
  const retryT0 = Date.now();
  const { retryDraftPrompt, retryDraftRaw, retryDraftUsage } = envelopeGenerate
    ? await qualityRetryViaEnvelope(run, d, repairBlock)
    : await qualityRetryViaPrompt(run, d, repairBlock);
  const retryElapsed = Date.now() - retryT0;
  const retryDraftParsed = parseStageResponse<DraftWorkProduct>(retryDraftRaw, 'draft');
  stageDiags.push({
    stage: 'draft', prompt: retryDraftPrompt, raw_response: retryDraftRaw,
    model: draftModel, temperature: temps.draft_temperature,
    response_time_ms: retryElapsed, work_product: retryDraftParsed.product as unknown as Record<string, unknown>,
    parse_error: retryDraftParsed.error,
    prompt_component_chars: promptComponentChars,
    input_tokens: retryDraftUsage?.inputTokens,
    output_tokens: retryDraftUsage?.outputTokens,
  });
  if (!retryDraftParsed.error && retryDraftParsed.product?.statement) {
    draft = tagProvenance(retryDraftParsed.product, {
      pipeline_run: isOuterRetry ? 1 : 0,
      stage: 'draft', attempt: 1, // quality retry is always attempt 1
      model: input.model, timestamp: new Date().toISOString(),
    });
    draftJson = toPromptJson(draft);
    console.log(`[pipeline] Draft quality retry produced new draft`);
  }
  return { draft, draftJson };
}

/** The re-check call and its diagnostic. */
async function requestRecheck(run: CheckRun, d: PreCheckInputs, postCheckPrompt: string, postCheckT0: number): Promise<QualityResult> {
  const { input, stageDiags, promptComponentChars } = run;
  const effectivePreCheckGenerate = d.preCheckGenerate!; // only reached once the gate has passed
  const postCheckRaw = await effectivePreCheckGenerate(
    postCheckPrompt,
    input.preCheckModel!,
    { temperature: 0.1 },
    `${input.label} draft-quality-recheck`,
  );
  const postCheckElapsed = Date.now() - postCheckT0;
  const postCheckParsed = parseDraftQualityResult(postCheckRaw);
  stageDiags.push({
    stage: 'draft_quality',
    prompt: postCheckPrompt,
    raw_response: postCheckRaw,
    model: input.preCheckModel!,
    temperature: 0.1,
    response_time_ms: postCheckElapsed,
    work_product: postCheckParsed as unknown as Record<string, unknown>,
    prompt_component_chars: promptComponentChars,
  });
  return postCheckParsed;
}

/** The re-check's gate, with the same defaults as the check's. */
function postRepairGateOf(postCheckParsed: QualityResult) {
  const postTopicAligned = postCheckParsed.topic_aligned !== false;
  const postEngages = postCheckParsed.engages ?? true;
  const postAllPass = postCheckParsed.grounded && postCheckParsed.falsifiable && postEngages && postTopicAligned;
  const postRepairGate: DraftQualityGateResult = {
    grounded: postCheckParsed.grounded,
    falsifiable: postCheckParsed.falsifiable,
    engages: postEngages,
    topic_aligned: postTopicAligned,
    pass: postAllPass,
    weaknesses: postCheckParsed.weaknesses,
  };
  return { postTopicAligned, postEngages, postAllPass, postRepairGate };
}

/** Fixed when the re-check passes, partial when more answers pass than before, else unchanged. */
function repairOutcomeOf(preRepairGate: DraftQualityGateResult, postCheckParsed: QualityResult, post: { postAllPass: boolean; postEngages: boolean; postTopicAligned: boolean }) {
  const { postAllPass, postEngages, postTopicAligned } = post;
  const prePassCount = [preRepairGate.grounded, preRepairGate.falsifiable, preRepairGate.engages, preRepairGate.topic_aligned].filter(Boolean).length;
  const postPassCount = [postAllPass ? 4 : [postCheckParsed.grounded, postCheckParsed.falsifiable, postEngages, postTopicAligned].filter(Boolean).length][0];
  const repairOutcome: 'fixed' | 'partial' | 'unchanged' =
    postAllPass ? 'fixed' :
    postPassCount > prePassCount ? 'partial' :
    'unchanged';
  return repairOutcome;
}

function recordRepairGate(input: StageRun['input'], postAllPass: boolean, repairOutcome: string, preRepairGate: DraftQualityGateResult, postRepairGate: DraftQualityGateResult): void {
  getGlobalRecorder()?.record({
    type: 'turn.quality_gate_repair', component: 'turn-pipeline',
    level: postAllPass ? 'info' : 'warn',
    speaker: input.label,
    message: `Post-repair quality gate: ${repairOutcome}`,
    data: {
      repair_outcome: repairOutcome,
      pre: preRepairGate,
      post: postRepairGate,
    },
  });
}

/** The post-repair re-check (t/393): its gate and outcome, or nothing new when the re-check call fails. */
async function postRepairRecheck(run: CheckRun, d: PreCheckInputs, draft: DraftWorkProduct, preRepairGate: DraftQualityGateResult): Promise<Pick<PreCheckState, 'qualityGateResult' | 'topicAlignmentResult'>> {
  const { input } = run;
  const { plan } = d;
  let qualityGateResult: PreCheckState['qualityGateResult'];
  let topicAlignmentResult: PreCheckState['topicAlignmentResult'];
  const postCheckPrompt = draftQualityCheckPrompt(
    draft.statement,
    input.lastOpponentStatement!,
    input.label,
    input.pov,
    input.phase,
    input.round ?? UNKNOWN_ROUND_DEFAULT,
    plan?.planned_moves,
    undefined,
    input.camps,
  );
  const postCheckT0 = Date.now();
  try {
    const postCheckParsed = await requestRecheck(run, d, postCheckPrompt, postCheckT0);
    const { postTopicAligned, postEngages, postAllPass, postRepairGate } = postRepairGateOf(postCheckParsed);
    const repairOutcome = repairOutcomeOf(preRepairGate, postCheckParsed, { postAllPass, postEngages, postTopicAligned });

    qualityGateResult = { pre_repair: preRepairGate, post_repair: postRepairGate, repair_outcome: repairOutcome };
    if (postTopicAligned) {
      topicAlignmentResult = { topic_aligned: true, repaired: true, draft_attempt: 2 };
    }

    recordRepairGate(input, postAllPass, repairOutcome, preRepairGate, postRepairGate);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Post-repair quality re-check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
  return { qualityGateResult, topicAlignmentResult };
}

/** The check, then (when it fails with weaknesses) the quality retry and its re-check, writing what they find into `state`. */
async function runQualityCheck(run: CheckRun, d: PreCheckInputs, state: PreCheckState, draft: DraftWorkProduct, preCheckPromptText: string, preCheckT0: number): Promise<void> {
  const { input } = run;
  let topicAlignmentResult: PreCheckState['topicAlignmentResult'];
  let qualityGateResult: PreCheckState['qualityGateResult'];
  const preCheckResult = await requestQualityCheck(run, d, preCheckPromptText, preCheckT0);
  const { topicAligned, allPass, allWeaknesses, triggeredRegen, preRepairGate } = qualityGateOf(input, preCheckResult);
  topicAlignmentResult = { topic_aligned: topicAligned, repaired: triggeredRegen, draft_attempt: 1 };
  state.topicAlignmentResult = topicAlignmentResult;
  qualityGateResult = { pre_repair: preRepairGate };
  state.qualityGateResult = qualityGateResult;
  recordQualityGate(input, allPass, preRepairGate, triggeredRegen);
  if (triggeredRegen) {
    const retried = await qualityRetry(run, d, draft, allWeaknesses);
    draft = retried.draft;
    state.draft = draft;
    if (retried.draftJson !== undefined) state.draftJson = retried.draftJson;

    // ── Post-repair quality re-check (t/393) ──
    // Re-run quality gate on the regenerated draft to verify repair effectiveness.
    if (draft?.statement) {
      const recheck = await postRepairRecheck(run, d, draft, preRepairGate);
      if (recheck.qualityGateResult) state.qualityGateResult = recheck.qualityGateResult;
      if (recheck.topicAlignmentResult) state.topicAlignmentResult = recheck.topicAlignmentResult;
    }
  }
}

function recordPreCheckFailure(input: StageRun['input'], err: unknown): void {
  getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Draft quality pre-check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  console.warn(`[pipeline] Draft quality pre-check failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
}

/** Stage 3.5: the draft quality pre-check. Returns `state`, changed by what the check, retry and re-check found. */
export async function preCheckStage(run: StageRun, d: PreCheckInputs, state: PreCheckState): Promise<PreCheckState> {
  const { input, isOuterRetry } = run;
  const effectivePreCheckGenerate = d.preCheckGenerate;
  const { draft } = state;
  // ── Stage 3.5: DRAFT QUALITY PRE-CHECK ──
  // Lightweight 3-question LLM evaluation: grounded, falsifiable, engages.
  // Only on first draft attempt within the per-stage loop, non-outer-retry, when pre-check is enabled.
  if (
    !isOuterRetry &&
    !input.skipPreCheck &&
    effectivePreCheckGenerate &&
    input.preCheckModel &&
    draft?.statement
  ) {
    const checkRun = run as CheckRun;
    const preCheckPromptText = announceQualityCheck(checkRun, draft, d.plan);
    const preCheckT0 = Date.now();
    try {
      await runQualityCheck(checkRun, d, state, draft, preCheckPromptText, preCheckT0);
    } catch (err) {
      // Pre-check failure is non-fatal — proceed to cite
      recordPreCheckFailure(input, err);
    }
  }
  return state;
}
