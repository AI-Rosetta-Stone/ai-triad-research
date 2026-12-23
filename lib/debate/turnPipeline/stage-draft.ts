// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's DRAFT stage (3), moved here unchanged from runTurn.ts and split so the call-and-retry loop is separate from
// each attempt's steps and from validation (Debate Engine, p/396#85). What the stage reads is the StageRun and DraftStageInputs in its
// signature; what it writes is the draft it returns and `run.stageDiags` (p/396#64). The retry-label literals stay here (p/396#77).

import type { CampSlice } from '../campSlice.js';
import type { DraftWorkProduct, PlanWorkProduct } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { validateDraftStage, resolveMoveName } from '../turnValidator.js';
import { wordOverlap, getMoveName } from '../helpers.js';
import type { MoveAnnotation } from '../helpers.js';
import { draftStagePrompt } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { draftStageEnvelope } from '../envelopes.js';
import { withTargetedClaims } from './targetedClaims.js';
import { parseStageResponse, tagProvenance } from './runTurn-stages.js';
import { classifyDraftHintFields, buildFieldFreezeBlock, mergeFrozenDraftFields, ALL_DRAFT_FIELDS } from './repair.js';
import type { DraftField } from './repair.js';
import { buildRepairBlock, trySpecificityMicroFix, tryInterventionMicroFix, tryDirectiveMicroFix } from './microFix.js';
import { extractDraftMeta } from './assemble.js';
import { ABSTRACT_CLAIMS_WARNING_EXEMPT_THROUGH_ROUND, DRAFT_VALIDATION_ROUND, type StageRun, type StageTemperatures } from './stage-context.js';

/** What DRAFT reads besides the StageRun: the brief and plan JSON, the plan, the evidence and citation-bank blocks, the model and temperatures. */
export interface DraftStageInputs {
  briefJson: string;
  planJson: string;
  plan: PlanWorkProduct;
  evidenceBlock: string;
  citationBankBlock: string;
  draftModel: string;
  temps: StageTemperatures;
}

type DraftUsage = { inputTokens: number; outputTokens: number } | undefined;
type ParsedDraft = { product: DraftWorkProduct; error?: string };

/** One attempt's progress event (the step advances on the first attempt only) and its DRAFT-enter record. */
function announceDraftAttempt(run: StageRun, draftAttempt: number): void {
  const { input, onProgress, totalStages } = run;
  onProgress?.('draft', `${input.label} is drafting${draftAttempt > 0 ? ` (retry ${draftAttempt})` : ''}...`, draftAttempt === 0 ? { step: run.nextStep(), total: totalStages } : undefined);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info',
    speaker: input.label,
    message: `${input.label} entering DRAFT stage (attempt ${draftAttempt})`,
    data: { stage: 'draft', action: 'enter', attempt: draftAttempt },
  });
}

/** The repair block and field-freeze block for this attempt, from the prior attempt's hints and draft. */
function draftRepairInputs(draftRepairHints: string[], camps: CampSlice, draft: DraftWorkProduct | undefined): { repairBlock: string; fieldFreezeBlock: string; targetedFields: Set<DraftField> } {
  // Build targeted repair block from prior failure — translates hints into
  // specific prompt modifications placed in the recency window, not generic appendix.
  const failedDraftStatement = draftRepairHints.length > 0 && draft?.statement ? draft.statement : undefined;
  // Field-level freeze: when hints target only specific fields, instruct the LLM
  // to preserve unflagged fields from the prior draft (prevents unnecessary regression).
  const targetedFields = draftRepairHints.length > 0 ? classifyDraftHintFields(draftRepairHints) : new Set<DraftField>();
  const repairBlock = buildRepairBlock(draftRepairHints, camps, failedDraftStatement, draft, targetedFields);
  const fieldFreezeBlock = draft && targetedFields.size > 0 && targetedFields.size < ALL_DRAFT_FIELDS.length
    ? buildFieldFreezeBlock(draft, targetedFields)
    : '';
  return { repairBlock, fieldFreezeBlock, targetedFields };
}

/** The draft call through the envelope generator, with the repair, field-freeze, evidence and citation-bank blocks injected. */
async function requestDraftViaEnvelope(run: StageRun, d: DraftStageInputs, repairBlock: string, fieldFreezeBlock: string): Promise<{ draftPromptText: string; draftRaw: string; draftUsage: DraftUsage }> {
  const { input, stageInput } = run;
  const envelopeGenerate = run.envelopeGenerate!;
  const { briefJson, planJson, evidenceBlock, citationBankBlock, draftModel, temps } = d;
  let draftPromptText: string;
  let draftRaw: string;
  let draftUsage: DraftUsage;
  const env = draftStageEnvelope(withTargetedClaims(stageInput, planJson, 'plan'), briefJson, planJson);
  // Inject repair block in primacy position (after identity/MUST, before SITUATION BRIEF)
  if (repairBlock) {
    env.layer4_variable = env.layer4_variable.replace(
      /=== SITUATION BRIEF ===/,
      `${repairBlock}\n\n=== SITUATION BRIEF ===`,
    );
    if (!env.layer4_variable.includes('CORRECTIONS REQUIRED') && !env.layer4_variable.includes('MANDATORY CORRECTION')) {
      env.layer4_variable += repairBlock;
    }
  }
  // Inject field-freeze block (preserve unflagged fields from prior draft)
  if (fieldFreezeBlock) {
    env.layer4_variable = env.layer4_variable.replace(
      /Respond ONLY with a JSON/,
      `${fieldFreezeBlock}\nRespond ONLY with a JSON`,
    );
  }
  // Inject source evidence — right before the output schema (Lost-in-the-Middle mitigation)
  if (evidenceBlock) {
    env.layer4_variable = env.layer4_variable.replace(
      /Respond ONLY with a JSON/,
      `${evidenceBlock}\n\nYou MUST cite at least one source from the evidence above by title in your statement.\n\nRespond ONLY with a JSON`,
    );
  }
  // Inject citation bank after evidence (constrains LLM to verified sources)
  if (citationBankBlock) {
    env.layer4_variable = env.layer4_variable.replace(
      /Respond ONLY with a JSON/,
      `${citationBankBlock}\n\nRespond ONLY with a JSON`,
    );
  }
  draftPromptText = flattenEnvelope(env);
  const resp = await envelopeGenerate({ envelope: env, model: draftModel, options: { temperature: temps.draft_temperature } }, `${input.label} draft`);
  draftRaw = resp.text;
  draftUsage = resp.usage;
  return { draftPromptText, draftRaw, draftUsage };
}

/** The draft call through the plain prompt, with the same four blocks injected. */
async function requestDraftViaPrompt(run: StageRun, d: DraftStageInputs, repairBlock: string, fieldFreezeBlock: string): Promise<{ draftPromptText: string; draftRaw: string; draftUsage: DraftUsage }> {
  const { input, stageInput, generate } = run;
  const { briefJson, planJson, evidenceBlock, citationBankBlock, draftModel, temps } = d;
  let draftPromptText: string;
  let draftRaw: string;
  draftPromptText = draftStagePrompt(withTargetedClaims(stageInput, planJson, 'plan'), briefJson, planJson);
  // Inject repair block in primacy position (after identity/MUST, before SITUATION BRIEF)
  if (repairBlock) {
    draftPromptText = draftPromptText.replace(
      /=== SITUATION BRIEF ===/,
      `${repairBlock}\n\n=== SITUATION BRIEF ===`,
    );
    if (!draftPromptText.includes('CORRECTIONS REQUIRED') && !draftPromptText.includes('MANDATORY CORRECTION')) {
      draftPromptText += repairBlock;
    }
  }
  // Inject field-freeze block (preserve unflagged fields from prior draft)
  if (fieldFreezeBlock) {
    draftPromptText = draftPromptText.replace(
      /Respond ONLY with a JSON/,
      `${fieldFreezeBlock}\nRespond ONLY with a JSON`,
    );
  }
  // Inject source evidence — right before the output schema
  if (evidenceBlock) {
    draftPromptText = draftPromptText.replace(
      /Respond ONLY with a JSON/,
      `${evidenceBlock}\n\nYou MUST cite at least one source from the evidence above by title in your statement.\n\nRespond ONLY with a JSON`,
    );
  }
  // Inject citation bank after evidence (constrains LLM to verified sources)
  if (citationBankBlock) {
    draftPromptText = draftPromptText.replace(
      /Respond ONLY with a JSON/,
      `${citationBankBlock}\n\nRespond ONLY with a JSON`,
    );
  }
  draftRaw = await generate(draftPromptText, draftModel, { temperature: temps.draft_temperature }, `${input.label} draft`);
  return { draftPromptText, draftRaw, draftUsage: undefined };
}

function recordDraftPromptSize(run: StageRun, d: DraftStageInputs, draftPromptText: string, repairBlock: string): void {
  const { input, stageInput } = run;
  const { evidenceBlock, citationBankBlock } = d;
  // Record prompt size for diagnostics
  getGlobalRecorder()?.record({
    type: 'turn.prompt_size', component: 'turn-pipeline', level: 'info',
    speaker: input.label,
    message: `Draft prompt: ${draftPromptText.length} chars`,
    data: {
      stage: 'draft',
      total_chars: draftPromptText.length,
      tokens_est: Math.round(draftPromptText.length / 4),
      components: {
        taxonomy: stageInput.taxonomyContext?.length ?? 0,
        transcript: stageInput.recentTranscript?.length ?? 0,
        evidence: evidenceBlock.length,
        hints: repairBlock?.length ?? 0,
        citation_bank: citationBankBlock.length,
      },
    },
  });
}

/** A non-JSON reply of substantial prose becomes the statement (mutates the parsed product). */
function salvageProseDraft(draftParsed: ParsedDraft, draftRaw: string): void {
  // Fallback: if JSON parse failed but raw has substantial text, use it as the statement.
  // The LLM sometimes produces prose instead of JSON — salvage the content.
  if (draftParsed.error && !draftParsed.product.statement && draftRaw.length > 100) {
    // Strip markdown fences if present
    let salvaged = draftRaw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
    // If it starts with a quote or letter (not { ), it's prose — use it directly
    if (salvaged.length > 50 && !salvaged.startsWith('{')) {
      draftParsed.product.statement = salvaged;
      console.log(`[pipeline] Draft JSON parse failed — salvaged ${salvaged.length} chars of prose as statement`);
    }
  }
}

function pushDraftDiag(run: StageRun, d: DraftStageInputs, attempt: { draftAttempt: number; draftRepairHints: string[]; elapsed: number }, call: { draftPromptText: string; draftRaw: string; draftUsage: DraftUsage }, draftParsed: ParsedDraft): void {
  const { isOuterRetry, promptComponentChars, stageDiags } = run;
  const { draftModel, temps } = d;
  const { draftAttempt, draftRepairHints, elapsed } = attempt;
  const { draftPromptText, draftRaw, draftUsage } = call;
  stageDiags.push({
    stage: 'draft', prompt: draftPromptText, raw_response: draftRaw,
    model: draftModel, temperature: temps.draft_temperature,
    response_time_ms: elapsed, work_product: draftParsed.product as unknown as Record<string, unknown>,
    parse_error: draftParsed.error,
    retry_trigger: draftAttempt === 0 && !isOuterRetry ? 'initial' : draftAttempt > 0 ? 'stage-retry' : 'orchestration-rerun',
    repair_hints_in: draftRepairHints.length > 0 ? [...draftRepairHints] : undefined,
    prompt_component_chars: promptComponentChars,
    input_tokens: draftUsage?.inputTokens,
    output_tokens: draftUsage?.outputTokens,
  });
}

function mergeFrozenFields(draft: DraftWorkProduct, priorDraft: DraftWorkProduct | undefined, fieldFreezeBlock: string, targetedFields: Set<DraftField>): DraftWorkProduct {
  // Merge frozen fields from prior draft to guarantee stability —
  // LLMs don't always follow field-freeze instructions perfectly.
  if (draft && priorDraft && fieldFreezeBlock) {
    draft = mergeFrozenDraftFields(draft, priorDraft, targetedFields);
    console.log(`[pipeline] Draft field-level merge: froze ${ALL_DRAFT_FIELDS.filter(f => !targetedFields.has(f)).join(', ')}, regenerated ${[...targetedFields].join(', ')}`);
  }
  return draft;
}

/** The length of an optional list or string, 0 when it is absent. */
function countOf(value: { length: number } | undefined): number {
  return value?.length ?? 0;
}

function recordDraftFields(input: StageRun['input'], draft: DraftWorkProduct | undefined): void {
  // Emit draft-field coverage event (t/3769) — _covered:true makes absence distinguishable from present-but-zero.
  if (draft) {
    getGlobalRecorder()?.record({
      type: 'debate.stage_draft_fields',
      component: 'turn-pipeline',
      level: 'info',
      speaker: input.label,
      phase: input.phase,
      data: {
        stage: 'draft',
        claim_sketches: countOf(draft.claim_sketches),
        prior_steelmans: countOf(draft.prior_steelmans),
        turn_symbols: countOf(draft.turn_symbols),
        statement_chars: countOf(draft.statement),
        position_update: !!draft.position_update,
        commitment: !!draft.commitment,
        _covered: true,
      },
    });
  }
}

type ClaimSketch = NonNullable<DraftWorkProduct['claim_sketches']>[number];

function bestPriorMatch(claimText: string, priorClaims: ClaimSketch[]): { pc: ClaimSketch; overlap: number } | undefined {
  // Find best-matching prior claim by text overlap
  return priorClaims
    .filter(pc => pc.targets && pc.targets.length > 0)
    .map(pc => ({ pc, overlap: wordOverlap(claimText, pc.claim) }))
    .sort((a, b) => b.overlap - a.overlap)[0];
}

/** A claim with no targets takes the targets of its best-matching prior claim (overlap 0.3 or more). Returns whether it did. */
function backfillOneClaim(claim: ClaimSketch, priorClaims: ClaimSketch[]): boolean {
  if (!claim.targets || claim.targets.length === 0) {
    const best = bestPriorMatch(claim.claim, priorClaims);
    if (best && best.overlap >= 0.3) {
      claim.targets = best.pc.targets;
      return true;
    }
  }
  return false;
}

function backfillClaimTargets(draft: DraftWorkProduct | undefined, priorDraft: DraftWorkProduct | undefined): void {
  // Backfill empty claim_sketches targets from prior draft — LLMs drop AN-ID
  // targets when regenerating claims because they focus on text, not ID mappings.
  if (draft?.claim_sketches && priorDraft?.claim_sketches) {
    let backfilled = 0;
    for (const claim of draft.claim_sketches) {
      if (backfillOneClaim(claim, priorDraft.claim_sketches)) backfilled++;
    }
    if (backfilled > 0) console.log(`[pipeline] Backfilled ${backfilled} claim target(s) from prior draft`);
  }
}

/** The stage validator's verdict on this attempt, recorded on the attempt's diagnostic. */
function validateDraftAttempt(run: StageRun, draft: DraftWorkProduct): ReturnType<typeof validateDraftStage> {
  const { input, stageInput, stageDiags } = run;
  const meta = extractDraftMeta(draft);
  const draftVal = validateDraftStage({
    statement: draft.statement ?? '',
    meta,
    phase: stageInput.phase ?? 'argumentation',
    round: DRAFT_VALIDATION_ROUND,
    skipAbstractClaimsWarning: input.round !== undefined && input.round <= ABSTRACT_CLAIMS_WARNING_EXEMPT_THROUGH_ROUND,
    priorTurns: (input as Record<string, unknown>).priorTurns as import('../types.js').TranscriptEntry[] ?? [],
    audience: stageInput.audience,
    pendingIntervention: stageInput.pendingIntervention as import('../types.js').ModeratorIntervention | undefined,
    suppressedHints: input.suppressedHints,
    speaker: input.pov as import('../types.js').SpeakerId,
    soul: stageInput.soul!,
  });
  // Record validation result on the stage diagnostic
  const lastDiag = stageDiags[stageDiags.length - 1];
  (lastDiag as Record<string, unknown>).stage_validation = {
    pass: draftVal.pass,
    hints: draftVal.repairHints,
    details: draftVal.details,
    directive_compliance: draftVal.directive_compliance,
  };
  return draftVal;
}

/**
 * After a failed validation that the budget allows retrying: the three micro-fix passes (any may end the stage), then the hints for
 * the next attempt, recorded on the attempt's diagnostic. Returns 'break' when a micro-fix ended the stage, else the hints.
 */
async function prepareDraftRetry(run: StageRun, d: DraftStageInputs, draft: DraftWorkProduct, draftVal: ReturnType<typeof validateDraftStage>, draftAttempt: number, freeze: { fieldFreezeBlock: string; targetedFields: Set<DraftField> }): Promise<'break' | string[]> {
  const { input, stageInput, generate, onProgress, totalStages, stageDiags } = run;
  const { evidenceBlock, citationBankBlock } = d;
  const { fieldFreezeBlock, targetedFields } = freeze;
  const step = run.currentStep();
  let draftRepairHints: string[];
  // ── Micro-fix passes: try targeted fixes before full retry ──
  onProgress?.('micro-fix', `${input.label} refining...`, { step, total: totalStages });
  const specFix = await trySpecificityMicroFix(
    draft, draftVal.repairHints ?? [], stageDiags, input, generate,
    evidenceBlock, citationBankBlock,
  );
  if (specFix.shouldBreak) return 'break';

  const intFix = await tryInterventionMicroFix(
    draft, draftVal, stageDiags, input, generate,
    stageInput.pendingIntervention,
  );
  if (intFix.shouldBreak) return 'break';

  const dirFix = await tryDirectiveMicroFix(
    draft, draftVal, stageDiags, input, generate,
    stageInput.pendingIntervention,
  );
  if (dirFix.shouldBreak) return 'break';

  draftRepairHints = draftAttempt === 0 ? draftVal.repairHints : draftVal.errorHints;
  // Find the actual draft diagnostic (skip any micro-fix entries that were pushed after it)
  const lastDraftDiag = [...stageDiags].reverse().find(s => s.stage === 'draft') ?? stageDiags[stageDiags.length - 1];
  (lastDraftDiag as Record<string, unknown>).validation_failed = true;
  (lastDraftDiag as Record<string, unknown>).validation_errors = [...draftRepairHints];
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `DRAFT repair attempt ${draftAttempt}: ${draftRepairHints.length} hint(s)`,
    data: { stage: 'draft', attempt: draftAttempt, hints: draftRepairHints, frozen_fields: fieldFreezeBlock ? ALL_DRAFT_FIELDS.filter(f => !targetedFields.has(f)) : [] },
  });
  console.log(`[pipeline] Draft validation feedback (attempt ${draftAttempt}), retrying: ${draftRepairHints.join('; ')}`);
  return draftRepairHints;
}

function checkMoveConsistency(draft: DraftWorkProduct | undefined, plan: PlanWorkProduct, stageDiags: StageRun['stageDiags']): void {
  // ── PLAN→DRAFT move consistency check (warning only) ──
  // Compare draft's actual moves against plan's intended moves.
  // This is a quality signal — the LLM sometimes ignores the plan.
  if (draft?.move_types && plan?.planned_moves?.length) {
    const plannedMoves = plan.planned_moves.map(pm => resolveMoveName(pm.move));
    const draftMoves = (draft.move_types as Array<string | MoveAnnotation>).map(mt => resolveMoveName(getMoveName(mt)));
    const plannedSet = new Set(plannedMoves);
    const draftSet = new Set(draftMoves);
    const missingFromDraft = plannedMoves.filter(m => !draftSet.has(m));
    const addedInDraft = draftMoves.filter(m => !plannedSet.has(m));
    if (missingFromDraft.length > 0 || addedInDraft.length > 0) {
      const lastDraftDiag = stageDiags[stageDiags.length - 1];
      const moveConsistency = {
        planned: plannedMoves,
        actual: draftMoves,
        missing: missingFromDraft,
        added: addedInDraft,
      };
      (lastDraftDiag as Record<string, unknown>).move_consistency = moveConsistency;
      console.log(`[pipeline] PLAN→DRAFT move divergence: planned=[${plannedMoves.join(',')}] actual=[${draftMoves.join(',')}] missing=[${missingFromDraft.join(',')}] added=[${addedInDraft.join(',')}]`);
    }
  }
}

/** Whether a validated attempt is retried: it has feedback that counts for its attempt, and the budget (larger for a directive failure) allows it. */
function shouldRetryDraft(draftVal: ReturnType<typeof validateDraftStage>, draftAttempt: number, MAX_STAGE_RETRIES: number): boolean {
  // First draft: any feedback (errors + warnings) triggers retry — address everything.
  // Subsequent drafts: only errors trigger retry — don't chase diminishing returns.
  // Directive failures get an extra attempt (max 2 retries) since they're structural.
  const isDirectiveFailure = draftVal.failedDimension === 'directive';
  const maxDraftRetries = isDirectiveFailure ? 2 : MAX_STAGE_RETRIES;
  const draftShouldRetry = draftAttempt === 0
    ? draftVal.repairHints.length > 0
    : draftVal.errorHints.length > 0;
  return draftShouldRetry && draftAttempt < maxDraftRetries;
}

/** Stage 3: the draft, with per-attempt validation, micro-fixes and retries. Returns the last attempt's draft. */
export async function draftStage(run: StageRun, d: DraftStageInputs): Promise<DraftWorkProduct | undefined> {
  const { input, envelopeGenerate, isOuterRetry } = run;
  const MAX_STAGE_RETRIES = run.maxStageRetries;
  let draft: DraftWorkProduct | undefined;
  let t0: number;
  let elapsed: number;
  let draftRepairHints: string[] = input.repairHints?.filter(h =>
    !/taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i.test(h)
  ) ?? [];

  const MAX_DRAFT_RETRIES = isOuterRetry ? 1 : 2; // outer retry gets 1 inner retry; normal gets up to 2
  for (let draftAttempt = 0; draftAttempt <= MAX_DRAFT_RETRIES; draftAttempt++) {
    announceDraftAttempt(run, draftAttempt);
    t0 = Date.now();
    const { repairBlock, fieldFreezeBlock, targetedFields } = draftRepairInputs(draftRepairHints, run.input.camps, draft);
    const call = envelopeGenerate
      ? await requestDraftViaEnvelope(run, d, repairBlock, fieldFreezeBlock)
      : await requestDraftViaPrompt(run, d, repairBlock, fieldFreezeBlock);
    elapsed = Date.now() - t0;
    recordDraftPromptSize(run, d, call.draftPromptText, repairBlock);
    const priorDraft = draft; // save before reassign for field-level merge
    const draftParsed = parseStageResponse<DraftWorkProduct>(call.draftRaw, 'draft');
    salvageProseDraft(draftParsed, call.draftRaw);
    pushDraftDiag(run, d, { draftAttempt, draftRepairHints, elapsed }, call, draftParsed);
    draft = tagProvenance(draftParsed.product, {
      pipeline_run: isOuterRetry ? 1 : 0,
      stage: 'draft', attempt: draftAttempt,
      model: input.model, timestamp: new Date().toISOString(),
    });
    draft = mergeFrozenFields(draft, priorDraft, fieldFreezeBlock, targetedFields);
    recordDraftFields(input, draft);
    backfillClaimTargets(draft, priorDraft);

    // Per-stage draft validation
    if (draft) {
      const draftVal = validateDraftAttempt(run, draft);
      if (shouldRetryDraft(draftVal, draftAttempt, MAX_STAGE_RETRIES)) {
        const next = await prepareDraftRetry(run, d, draft, draftVal, draftAttempt, { fieldFreezeBlock, targetedFields });
        if (next === 'break') break;
        draftRepairHints = next;
        continue;
      }
    }
    checkMoveConsistency(draft, d.plan, run.stageDiags);

    // Draft passed validation — clear repair hints so they don't persist
    // as stale noise into subsequent orchestration retry cycles.
    draftRepairHints = [];
    break;
  }
  return draft;
}
