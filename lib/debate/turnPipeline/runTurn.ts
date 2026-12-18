// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { StageDiagnostics, PlanWorkProduct, DraftWorkProduct, CiteWorkProduct, TurnPipelineResult, PromptComponentChars, DraftQualityGateResult, EditingMeta } from '../types.js';
import { ActionableError } from '../errors.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { sanitizePlanTargetNodes } from './planTargetNodes.js';

import { validateCiteStage, isFillerRelevance, parseDraftQualityResult } from '../turnValidator.js';
import { draftStagePrompt, citeStagePrompt, citeRetryPrompt, draftQualityCheckPrompt, classifyOffScopeDrift, offScopeRepairHint } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { draftStageEnvelope, citeStageEnvelope } from '../envelopes.js';
import type { DocMetaMap } from '../evidenceFromSummaries.js';
import { buildStageInput, parseStageResponse, tagProvenance, toPromptJson } from './runTurn-stages.js';
import { evidenceStage, buildCitationBankStage } from './stage-evidence.js';
import { briefStage, sanitizeBriefNodeIds } from './stage-brief.js';
import { planStage } from './stage-plan.js';
import { draftStage } from './stage-draft.js';
import { postDraftStage } from './stage-postdraft.js';
import type { StageRun } from './stage-context.js';
import { buildRepairBlock } from './microFix.js';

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
  let t0: number;
  let elapsed: number;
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
  let draftRepairHints: string[] = [];
  draft = await draftStage(run, { briefJson, planJson, plan, evidenceBlock, citationBankBlock, draftModel, temps });

  const postDraftOut = await postDraftStage(run, draft, { evidenceBlock, evidenceDocIds, citationBank, citationBankBuildTime, citationPathUsed, ignoredEvidenceDocIds });
  draftJson = postDraftOut.draftJson;
  editingMeta = postDraftOut.editingMeta;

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
    onProgress?.('draft_quality', `${input.label} is quality-checking draft...`, { step: ++step, total: totalStages });
    const preCheckPromptText = draftQualityCheckPrompt(
      draft.statement,
      input.lastOpponentStatement,
      input.label,
      input.pov,
      input.phase,
      typeof (stageInput as Record<string, unknown>).round === 'number'
        ? (stageInput as Record<string, unknown>).round as number
        : 3,
      plan?.planned_moves,
    );
    const preCheckT0 = Date.now();
    try {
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

      const topicAligned = preCheckResult.topic_aligned !== false;
      const engages = preCheckResult.engages ?? true; // No opponent on opening turn — auto-pass
      const allPass = preCheckResult.grounded && preCheckResult.falsifiable && engages && topicAligned;
      const topicRepairHint = !topicAligned && input.topicScope
        ? offScopeRepairHint(classifyOffScopeDrift(preCheckResult.weaknesses, input.topicScope), input.topicScope)
        : undefined;
      const allWeaknesses = topicRepairHint
        ? [...preCheckResult.weaknesses, topicRepairHint]
        : preCheckResult.weaknesses;
      const triggeredRegen = !allPass && allWeaknesses.length > 0;
      topicAlignmentResult = { topic_aligned: topicAligned, repaired: triggeredRegen, draft_attempt: 1 };
      const preRepairGate: DraftQualityGateResult = {
        grounded: preCheckResult.grounded,
        falsifiable: preCheckResult.falsifiable,
        engages,
        topic_aligned: topicAligned,
        pass: allPass,
        weaknesses: allWeaknesses,
      };
      qualityGateResult = { pre_repair: preRepairGate };
      getGlobalRecorder()?.record({
        type: 'turn.quality_gate', component: 'turn-pipeline', level: allPass ? 'info' : 'warn',
        speaker: input.label,
        message: `Draft quality gate ${allPass ? 'passed' : 'failed'}`,
        data: {
          ...preRepairGate,
          triggered_regen: triggeredRegen,
        },
      });
      if (triggeredRegen) {
        console.log(`[pipeline] Draft quality pre-check failed: ${allWeaknesses.join('; ')}`);
        // Re-run just the draft with quality weaknesses as repair hints
        draftRepairHints = allWeaknesses;
        const repairBlock = buildRepairBlock(draftRepairHints, draft.statement);
        let retryDraftPrompt: string;
        let retryDraftRaw: string;
        let retryDraftUsage: { inputTokens: number; outputTokens: number } | undefined;
        const retryT0 = Date.now();
        if (envelopeGenerate) {
          const env = draftStageEnvelope(stageInput, briefJson, planJson);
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
        } else {
          retryDraftPrompt = draftStagePrompt(stageInput, briefJson, planJson);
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
        }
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

        // ── Post-repair quality re-check (t/393) ──
        // Re-run quality gate on the regenerated draft to verify repair effectiveness.
        if (draft?.statement) {
          const postCheckPrompt = draftQualityCheckPrompt(
            draft.statement,
            input.lastOpponentStatement!,
            input.label,
            input.pov,
            input.phase,
            typeof (stageInput as Record<string, unknown>).round === 'number'
              ? (stageInput as Record<string, unknown>).round as number
              : 3,
            plan?.planned_moves,
          );
          const postCheckT0 = Date.now();
          try {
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

            const prePassCount = [preRepairGate.grounded, preRepairGate.falsifiable, preRepairGate.engages, preRepairGate.topic_aligned].filter(Boolean).length;
            const postPassCount = [postAllPass ? 4 : [postCheckParsed.grounded, postCheckParsed.falsifiable, postEngages, postTopicAligned].filter(Boolean).length][0];
            const repairOutcome: 'fixed' | 'partial' | 'unchanged' =
              postAllPass ? 'fixed' :
              postPassCount > prePassCount ? 'partial' :
              'unchanged';

            qualityGateResult = { pre_repair: preRepairGate, post_repair: postRepairGate, repair_outcome: repairOutcome };
            if (postTopicAligned) {
              topicAlignmentResult = { topic_aligned: true, repaired: true, draft_attempt: 2 };
            }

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
          } catch (err) {
            getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Post-repair quality re-check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
          }
        }
      }
    } catch (err) {
      // Pre-check failure is non-fatal — proceed to cite
      getGlobalRecorder()?.record({ type: 'ai.error', component: 'turn-pipeline', level: 'warn', debate_id: (input as any).debate_id, message: 'Draft quality pre-check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      console.warn(`[pipeline] Draft quality pre-check failed: ${err instanceof Error ? err.message.slice(0, 100) : err}`);
    }
  }

  } // end frozenDraft else

  // ── Stage 4: CITE (with per-stage validation + retry) ──
  let citeRepairHints: string[] = input.repairHints?.filter(h =>
    /taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i.test(h)
  ) ?? [];
  let citeParsed: ReturnType<typeof parseStageResponse<CiteWorkProduct>>;
  let citeStep = 0; // captured on first attempt; filler-retry re-emits the same step (TL t/3845#1)

  for (let citeAttempt = 0; citeAttempt <= MAX_STAGE_RETRIES; citeAttempt++) {
    onProgress?.('cite', `${input.label} is citing${citeAttempt > 0 ? ` (retry ${citeAttempt})` : ''}...`, citeAttempt === 0 ? { step: (citeStep = ++step), total: totalStages } : { step: citeStep, total: totalStages });
    getGlobalRecorder()?.record({
      type: 'turn.stage', component: 'turn-pipeline', level: 'info',
      speaker: input.label,
      message: `${input.label} entering CITE stage (attempt ${citeAttempt})`,
      data: { stage: 'cite', action: 'enter', attempt: citeAttempt },
    });
    let citePromptText: string;
    let citeRaw: string;
    let citeUsage: { inputTokens: number; outputTokens: number } | undefined;
    t0 = Date.now();
    if (envelopeGenerate) {
      const env = citeStageEnvelope(stageInput, planJson, draftJson);
      if (citeRepairHints.length > 0) {
        env.layer4_variable += `\n\n=== CITATION REPAIR HINTS (from prior failed attempt) ===\n${citeRepairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your taxonomy references.`;
      }
      citePromptText = flattenEnvelope(env);
      const resp = await envelopeGenerate({ envelope: env, model: citeModel, options: { temperature: temps.cite_temperature } }, `${input.label} cite`);
      citeRaw = resp.text;
      citeUsage = resp.usage;
    } else {
      citePromptText = citeStagePrompt(stageInput, planJson, draftJson);
      if (citeRepairHints.length > 0) {
        citePromptText += `\n\n=== CITATION REPAIR HINTS (from prior failed attempt) ===\n${citeRepairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your taxonomy references.`;
      }
      citeRaw = await generate(citePromptText, citeModel, { temperature: temps.cite_temperature }, `${input.label} cite`);
    }
    elapsed = Date.now() - t0;
    citeParsed = parseStageResponse<CiteWorkProduct>(citeRaw, 'cite');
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

    // Per-stage cite validation
    if (citeParsed.product) {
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

      if (citeVal.errorHints.length > 0 && citeAttempt < MAX_STAGE_RETRIES) {
        citeRepairHints = citeVal.errorHints;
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
        continue;
      }
    }
    break;
  }
  let cite = citeParsed!.product;

  // ── Cite filler retry: strengthen or drop weak refs ──
  const weakRefs = (cite.taxonomy_refs ?? []).filter(
    r => (r.relevance ?? '').trim().length < 40 || isFillerRelevance((r.relevance ?? '').trim()),
  );
  if (weakRefs.length > 0) {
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
  }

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
  }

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
