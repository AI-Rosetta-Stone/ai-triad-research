// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's PLAN stage (2), moved here unchanged from runTurn.ts. What the stage reads is the StageRun and the brief
// JSON in its signature; what it writes is its return value and `run.stageDiags` (Debate Engine, p/396#64).

import type { PlanWorkProduct } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { validatePlanStage } from '../turnValidator.js';
import { planStagePrompt } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { planStageEnvelope } from '../envelopes.js';
import { withTargetedClaims } from './targetedClaims.js';
import { parseStageResponse, tagProvenance, toPromptJson } from './runTurn-stages.js';
import { retryTrigger, type StageRun, type StageTemperatures } from './stage-context.js';

/** One attempt's progress event (the step advances on the first attempt only) and its PLAN-enter record. */
function announcePlanAttempt(run: StageRun, planAttempt: number): void {
  const { input, onProgress, totalStages } = run;
  onProgress?.('plan', `${input.label} is planning${planAttempt > 0 ? ` (retry ${planAttempt})` : ''}...`, planAttempt === 0 ? { step: run.nextStep(), total: totalStages } : undefined);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info',
    speaker: input.label,
    message: `${input.label} entering PLAN stage (attempt ${planAttempt})`,
    data: { stage: 'plan', action: 'enter', attempt: planAttempt },
  });
}

/** One plan model call, with the prior attempt's validation hints appended: the envelope when the caller gives an envelope generator, else the plain prompt. */
async function requestPlan(run: StageRun, briefJson: string, planRepairHints: string[], planModel: string, temps: StageTemperatures): Promise<{ planPromptText: string; planRaw: string; planUsage: { inputTokens: number; outputTokens: number } | undefined }> {
  const { input, stageInput, generate, envelopeGenerate } = run;
  let planPromptText: string;
  let planRaw: string;
  let planUsage: { inputTokens: number; outputTokens: number } | undefined;
  if (envelopeGenerate) {
    const env = planStageEnvelope(withTargetedClaims(stageInput, briefJson, 'brief'), briefJson);
    if (planRepairHints.length > 0) {
      env.layer4_variable += `\n\n=== REPAIR HINTS (from prior failed attempt) ===\n${planRepairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your revised plan.`;
    }
    planPromptText = flattenEnvelope(env);
    const resp = await envelopeGenerate({ envelope: env, model: planModel, options: { temperature: temps.plan_temperature } }, `${input.label} plan`);
    planRaw = resp.text;
    planUsage = resp.usage;
  } else {
    planPromptText = planStagePrompt(withTargetedClaims(stageInput, briefJson, 'brief'), briefJson);
    if (planRepairHints.length > 0) {
      planPromptText += `\n\n=== REPAIR HINTS (from prior failed attempt) ===\n${planRepairHints.map(h => '- ' + h).join('\n')}\nAddress these issues in your revised plan.`;
    }
    planRaw = await generate(planPromptText, planModel, { temperature: temps.plan_temperature }, `${input.label} plan`);
  }
  return { planPromptText, planRaw, planUsage };
}

function recordPlanParseRetry(input: StageRun['input'], planAttempt: number, error: string): void {
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `PLAN parse failed (attempt ${planAttempt}), retrying`,
    data: { stage: 'plan', attempt: planAttempt, error },
  });
  console.log(`[pipeline] Plan parse failed (attempt ${planAttempt}), retrying: ${error}`);
}

/** The exhausted-retries record and log, and the `degraded` mark on the last plan diagnostic. */
function recordPlanExhausted(input: StageRun['input'], stageDiags: StageRun['stageDiags'], planAttempt: number, error: string): void {
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `PLAN exhausted after ${planAttempt + 1} attempt(s) — degrading turn`,
    data: { stage: 'plan', attempt: planAttempt, error },
  });
  console.log(`[pipeline] Plan stage exhausted after ${planAttempt + 1} attempt(s) — degrading turn`);
  const lastPlanDiag = stageDiags[stageDiags.length - 1];
  (lastPlanDiag as Record<string, unknown>).degraded = true;
}

/** A failed validation that will be retried: marked on the attempt's diagnostic, recorded and logged. */
function recordPlanValidationRetry(input: StageRun['input'], lastPlanDiag: StageRun['stageDiags'][number], planAttempt: number, errorHints: string[]): void {
  (lastPlanDiag as Record<string, unknown>).validation_failed = true;
  (lastPlanDiag as Record<string, unknown>).validation_errors = [...errorHints];
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `PLAN repair attempt ${planAttempt}: ${errorHints.length} error(s)`,
    data: { stage: 'plan', attempt: planAttempt, hints: errorHints },
  });
  console.log(`[pipeline] Plan validation errors (attempt ${planAttempt}), retrying: ${errorHints.join('; ')}`);
}

/** The diagnostic's `repair_hints_in`: the hints this attempt was given, or undefined when there were none. */
function hintsIn(planRepairHints: string[]): string[] | undefined {
  return planRepairHints.length > 0 ? planRepairHints : undefined;
}

/** The plan as the later stages read it: without `planned_claims` (t/3056), which only the early score uses. */
export function planJsonForLaterStages(plan: PlanWorkProduct): string {
  const { planned_claims: _scoredOnly, ...rest } = plan;
  return toPromptJson(rest);
}

/** An attempt that parsed and passed validation: the plan tagged with its provenance, its prompt JSON, and the PLAN-exit record. */
function acceptPlan(input: StageRun['input'], product: PlanWorkProduct, isOuterRetry: boolean, planAttempt: number, planModel: string, elapsed: number): { plan: PlanWorkProduct; planJson: string } {
  const plan = tagProvenance(product, {
    pipeline_run: isOuterRetry ? 1 : 0,
    stage: 'plan', attempt: planAttempt,
    model: planModel, timestamp: new Date().toISOString(),
  });
  const planJson = planJsonForLaterStages(plan);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info',
    speaker: input.label, duration_ms: elapsed,
    message: `${input.label} completed PLAN stage (attempt ${planAttempt})`,
    data: { stage: 'plan', action: 'exit', attempt: planAttempt, duration_ms: elapsed },
  });
  return { plan, planJson };
}

/** Stage 2: the plan, generated with per-attempt validation and retries, or reused when frozen. `plan` is undefined only when no attempt produced one; `degraded` is true when every attempt failed to parse (t/2229). */
export async function planStage(run: StageRun, briefJson: string, planModel: string, temps: StageTemperatures): Promise<{ plan: PlanWorkProduct | undefined; planJson: string; degraded: boolean }> {
  const { input, isOuterRetry, promptComponentChars, stageDiags } = run;
  const MAX_STAGE_RETRIES = run.maxStageRetries;
  const isFirstRound = (input.priorMoves ?? []).length === 0;
  let plan: PlanWorkProduct | undefined;
  let planJson = '';
  let t0: number;
  let elapsed: number;
  let degraded = false;

  if (input.frozenPlan) {
    // Frozen from prior pipeline run — skip generation, reuse output
    plan = input.frozenPlan;
    planJson = planJsonForLaterStages(plan);
    console.log(`[pipeline] Plan stage FROZEN — reusing prior output`);
  } else {
    let planRepairHints: string[] = [];
    for (let planAttempt = 0; planAttempt <= MAX_STAGE_RETRIES; planAttempt++) {
      announcePlanAttempt(run, planAttempt);
      t0 = Date.now();
      const { planPromptText, planRaw, planUsage } = await requestPlan(run, briefJson, planRepairHints, planModel, temps);
      elapsed = Date.now() - t0;
      const planParsed = parseStageResponse<PlanWorkProduct>(planRaw, 'plan');
      stageDiags.push({
        stage: 'plan', prompt: planPromptText, raw_response: planRaw,
        model: planModel, temperature: temps.plan_temperature,
        response_time_ms: elapsed, work_product: planParsed.product as unknown as Record<string, unknown>,
        parse_error: planParsed.error,
        retry_trigger: retryTrigger(isOuterRetry, planAttempt),
        repair_hints_in: hintsIn(planRepairHints),
        prompt_component_chars: promptComponentChars,
        input_tokens: planUsage?.inputTokens,
        output_tokens: planUsage?.outputTokens,
      });
      if (planParsed.error) {
        if (planAttempt < MAX_STAGE_RETRIES) {
          recordPlanParseRetry(input, planAttempt, planParsed.error);
          continue;
        }
        // Retries exhausted — degrade the turn rather than aborting the debate (t/2229).
        recordPlanExhausted(input, stageDiags, planAttempt, planParsed.error);
        plan = planParsed.product;
        planJson = '{}';
        degraded = true;
        break;
      }

      // Validate plan
      const planVal = validatePlanStage({ plan: planParsed.product, isFirstRound });
      const lastPlanDiag = stageDiags[stageDiags.length - 1];
      (lastPlanDiag as Record<string, unknown>).stage_validation = { pass: planVal.pass, hints: planVal.repairHints, details: planVal.details };

      if (planVal.errorHints.length > 0 && planAttempt < MAX_STAGE_RETRIES) {
        planRepairHints = planVal.errorHints;
        recordPlanValidationRetry(input, lastPlanDiag, planAttempt, planVal.errorHints);
        continue;
      }

      ({ plan, planJson } = acceptPlan(input, planParsed.product, isOuterRetry, planAttempt, planModel, elapsed));
      break;
    }
  }
  return { plan, planJson, degraded };
}
