// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { StageDiagnostics, PlanWorkProduct, DraftWorkProduct, TurnPipelineResult, PromptComponentChars, DraftQualityGateResult, EditingMeta } from '../types.js';
import { ActionableError } from '../errors.js';
import { sanitizePlanTargetNodes } from './planTargetNodes.js';

import type { DocMetaMap } from '../evidenceFromSummaries.js';
import { buildStageInput, toPromptJson } from './runTurn-stages.js';
import { evidenceStage, buildCitationBankStage } from './stage-evidence.js';
import { briefStage, sanitizeBriefNodeIds } from './stage-brief.js';
import { planStage } from './stage-plan.js';
import { draftStage } from './stage-draft.js';
import { preCheckStage } from './stage-precheck.js';
import { citeStage } from './stage-cite.js';
import { postDraftStage } from './stage-postdraft.js';
import type { StageRun } from './stage-context.js';

export { AUTO_SPLIT_MIN_WORDS, keyPointText } from './stage-postdraft.js';
import { DEFAULT_STAGE_TEMPERATURES } from './types.js';
import type { TurnPipelineInput, StageGenerateFn, StageProgressFn, EnvelopeGenerateFn } from './types.js';

export async function runTurnPipeline(
  input: TurnPipelineInput,
  generate: StageGenerateFn,
  onProgress?: StageProgressFn,
  envelopeGenerate?: EnvelopeGenerateFn,
  preCheckGenerate?: StageGenerateFn,
): Promise<TurnPipelineResult> {
  // Default pre-check to the main generate callback so callers that don't
  // explicitly pass it still get the quality gate (t/317).
  const effectivePreCheckGenerate = preCheckGenerate ?? generate;

  const temps = {
    ...DEFAULT_STAGE_TEMPERATURES,
    ...input.stageTemperatures,
  };
  const briefModel = input.briefModel ?? input.model;
  const planModel = input.planModel ?? input.model;
  const draftModel = input.draftModel ?? input.model;
  const citeModel = input.citeModel ?? input.model;
  const stageInput = buildStageInput(input);
  const stageDiags: StageDiagnostics[] = [];
  const pipelineStart = Date.now();
  const isOuterRetry = (input.repairHints?.length ?? 0) > 0;
  const MAX_STAGE_RETRIES = isOuterRetry ? 0 : 3;
  let degradedTurn = false;
  let step = 0;
  const totalStages =
    6  // always: brief, plan, evidence, draft, postDraft, cite
    + ((!isOuterRetry && !input.skipPreCheck && input.preCheckModel) ? 1 : 0); // draft_quality

  // Per-component char counts for prompt growth forensics (t/221)
  const hintsChars =
    (input.concessionHint?.length ?? 0) +
    (input.strategicHints?.reduce((sum, h) => sum + h.length, 0) ?? 0) +
    (input.priorFlaggedHints?.reduce((sum, h) => sum + h.length, 0) ?? 0);
  const promptComponentChars: PromptComponentChars = {
    taxonomy_chars: input.taxonomyContext?.length ?? 0,
    transcript_chars: input.recentTranscript?.length ?? 0,
    hints_chars: hintsChars,
    edge_chars: input.edgeContext?.length ?? 0,
    commitment_chars: input.commitmentContext?.length ?? 0,
    an_summary_chars: input.establishedPoints?.length ?? 0,
  };

  // ── Stage 1: BRIEF ──
  const run: StageRun = {
    input, stageInput, generate, envelopeGenerate, onProgress, isOuterRetry, maxStageRetries: MAX_STAGE_RETRIES,
    promptComponentChars, totalStages, nextStep: () => ++step, currentStep: () => step, stageDiags,
  };
  const briefOut = await briefStage(run, briefModel, temps);
  const brief = briefOut.brief;
  let briefJson = briefOut.briefJson;
  if (briefOut.degraded) degradedTurn = true;

  // ── Stage 1.5: BRIEF node ID sanitization ──
  // LLMs sometimes hallucinate node ID prefixes (e.g., sit-cc-040 instead of cc-040).
  // Validate and correct all node IDs in the BRIEF output BEFORE they cascade into PLAN/DRAFT/CITE.
  const knownNodeIds = new Set(input.availablePovNodeIds ?? []);
  if (sanitizeBriefNodeIds(brief, knownNodeIds)) {
    // Re-serialize so downstream stages (PLAN/DRAFT) see the corrected IDs
    briefJson = toPromptJson(brief);
  }

  // ── Stage 2: PLAN (with per-stage validation + retry) ──
  const planOut = await planStage(run, briefJson, planModel, temps);
  let plan: PlanWorkProduct | undefined = planOut.plan;
  let planJson = planOut.planJson;
  if (planOut.degraded) degradedTurn = true;
  if (!plan) {
    plan = {} as PlanWorkProduct;
    planJson = '{}';
  }

  // ── Stage 2.1: PLAN target_nodes sanitization ──
  // Same as BRIEF — validate target_nodes against knownNodeIds before DRAFT/CITE.
  if (sanitizePlanTargetNodes(plan, knownNodeIds, input.label, (input as { debate_id?: string }).debate_id)) planJson = toPromptJson(plan);

  // ── Stages 2.5–3.5: EVIDENCE → DRAFT → PRE-CHECK ──
  // When frozenDraft is provided, skip evidence retrieval, draft generation,
  // linkification, citation verification, and quality pre-check entirely.
  let draft: DraftWorkProduct | undefined;
  let draftJson = '';
  let evidenceBlock = '';
  const evidenceDocIds = new Set<string>();
  const ignoredEvidenceDocIds: string[] = [];

  let topicAlignmentResult: { topic_aligned: boolean; repaired: boolean; draft_attempt: number } | undefined;
  let qualityGateResult: { pre_repair: DraftQualityGateResult; post_repair?: DraftQualityGateResult; repair_outcome?: 'fixed' | 'partial' | 'unchanged' } | undefined;
  let editingMeta: TurnPipelineResult['editing_meta'];

  if (input.frozenDraft) {
    draft = input.frozenDraft;
    draftJson = toPromptJson(draft);
    evidenceBlock = input.frozenEvidenceBlock ?? '';
    console.log(`[pipeline] Draft stage FROZEN — reusing prior output (skipping evidence, linkification, pre-check)`);
  } else {

  // ── Stage 2.5: EVIDENCE (deterministic — no LLM call) ──
  // Retrieve source document evidence for the plan's target nodes.
  onProgress?.('evidence', `${input.label} retrieving evidence...`, { step: ++step, total: totalStages });
  evidenceBlock = await evidenceStage(input, plan, evidenceDocIds, stageDiags);

  const { citationBank, citationBankBlock, citationBankBuildTime, citationPathUsed } = buildCitationBankStage(input, plan, evidenceDocIds);

  // ── Stage 3: DRAFT (with per-stage validation + retry) ──
  draft = await draftStage(run, { briefJson, planJson, plan, evidenceBlock, citationBankBlock, draftModel, temps });

  const postDraftOut = await postDraftStage(run, draft, { evidenceBlock, evidenceDocIds, citationBank, citationBankBuildTime, citationPathUsed, ignoredEvidenceDocIds });
  draftJson = postDraftOut.draftJson;
  editingMeta = postDraftOut.editingMeta;

  const preCheckOut = await preCheckStage(run, { briefJson, planJson, plan, citationBankBlock, draftModel, temps, preCheckGenerate: effectivePreCheckGenerate }, { draft, draftJson, topicAlignmentResult, qualityGateResult });
  draft = preCheckOut.draft;
  draftJson = preCheckOut.draftJson;
  topicAlignmentResult = preCheckOut.topicAlignmentResult;
  qualityGateResult = preCheckOut.qualityGateResult;

  } // end frozenDraft else

  // ── Stage 4: CITE (with per-stage validation + retry) ──
  const cite = await citeStage(run, { planJson, draftJson, plan, citeModel, temps });

  return {
    brief,
    plan,
    draft: draft!,
    cite,
    evidenceBlock,
    ignoredEvidenceDocIds: ignoredEvidenceDocIds.length > 0 ? ignoredEvidenceDocIds : undefined,
    stage_diagnostics: stageDiags,
    total_time_ms: Date.now() - pipelineStart,
    editing_meta: editingMeta,
    topicAlignmentResult,
    qualityGateResult,
    degraded_turn: degradedTurn || undefined,
  };
}
