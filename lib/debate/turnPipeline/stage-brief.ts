// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277: runTurnPipeline's BRIEF stage (1) and its node-id sanitization (1.5), moved here unchanged from runTurn.ts. What the stage
// reads is the StageRun in its signature; what it writes is its return value and `run.stageDiags` (Debate Engine, p/396#64).

import { briefContextOf } from '../drafterRules.js';
import type { BriefWorkProduct } from '../types.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { briefStagePrompt, briefStagePromptV2 } from '../prompts.js';
import { flattenEnvelope } from '../cacheTypes.js';
import { briefStageEnvelope } from '../envelopes.js';
import { sanitizeNodeIdsIn } from '../nodeIdUtils.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import type { CampSlice } from '../campSlice.js';
import { parseStageResponse, tagProvenance, toPromptJson } from './runTurn-stages.js';
import { retryTrigger, type StageRun, type StageTemperatures } from './stage-context.js';

/** One attempt's progress event (the step advances on the first attempt only) and its BRIEF-enter record. */
function announceBriefAttempt(run: StageRun, briefAttempt: number): void {
  const { input, onProgress, totalStages } = run;
  onProgress?.('brief', `${input.label} is briefing${briefAttempt > 0 ? ` (retry ${briefAttempt})` : ''}...`, briefAttempt === 0 ? { step: run.nextStep(), total: totalStages } : undefined);
  getGlobalRecorder()?.record({
    type: 'turn.stage', component: 'turn-pipeline', level: 'info',
    speaker: input.label, debate_id: (input as any).debate_id, turn_id: (input as any).turn_id,
    message: `${input.label} entering BRIEF stage (attempt ${briefAttempt})`,
    data: { stage: 'brief', action: 'enter', attempt: briefAttempt },
  });
}

/** One brief model call: the envelope when the caller gives an envelope generator, else the plain (or background) prompt. */
async function requestBrief(run: StageRun, briefModel: string, temps: StageTemperatures): Promise<{ briefPrompt: string; briefRaw: string; briefUsage: { inputTokens: number; outputTokens: number } | undefined }> {
  const { input, stageInput, generate, envelopeGenerate } = run;
  let briefPrompt: string;
  let briefRaw: string;
  let briefUsage: { inputTokens: number; outputTokens: number } | undefined;
  if (envelopeGenerate) {
    const env = briefStageEnvelope({ ...stageInput, taxonomyContext: briefContextOf(stageInput.taxonomyContext) });
    briefPrompt = flattenEnvelope(env);
    const resp = await envelopeGenerate({ envelope: env, model: briefModel, options: { temperature: temps.brief_temperature } }, `${input.label} brief`);
    briefRaw = resp.text;
    briefUsage = resp.usage;
  } else {
    briefPrompt = stageInput.useBackgroundPrompt ? briefStagePromptV2(stageInput) : briefStagePrompt(stageInput);
    briefRaw = await generate(briefPrompt, briefModel, { temperature: temps.brief_temperature }, `${input.label} brief`);
  }
  return { briefPrompt, briefRaw, briefUsage };
}

function recordBriefParseRetry(input: StageRun['input'], briefAttempt: number, error: string): void {
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `BRIEF parse failed (attempt ${briefAttempt}), retrying`,
    data: { stage: 'brief', attempt: briefAttempt, error },
  });
  console.log(`[pipeline] Brief parse failed (attempt ${briefAttempt}), retrying: ${error}`);
}

/** The exhausted-retries record and log, and the `degraded` mark on the last brief diagnostic. */
function recordBriefExhausted(input: StageRun['input'], stageDiags: StageRun['stageDiags'], briefAttempt: number, error: string): void {
  getGlobalRecorder()?.record({
    type: 'turn.repair', component: 'turn-pipeline', level: 'warn',
    speaker: input.label,
    message: `BRIEF exhausted after ${briefAttempt + 1} attempt(s) — degrading turn`,
    data: { stage: 'brief', attempt: briefAttempt, error },
  });
  console.log(`[pipeline] Brief stage exhausted after ${briefAttempt + 1} attempt(s) — degrading turn`);
  const lastBriefDiag = stageDiags[stageDiags.length - 1];
  (lastBriefDiag as Record<string, unknown>).degraded = true;
}

/** Stage 1: the brief, generated with retries or reused when frozen. `degraded` is true when every attempt failed to parse (t/2229). */
export async function briefStage(run: StageRun, briefModel: string, temps: StageTemperatures): Promise<{ brief: BriefWorkProduct; briefJson: string; degraded: boolean }> {
  const { input, isOuterRetry, promptComponentChars, stageDiags } = run;
  const MAX_STAGE_RETRIES = run.maxStageRetries;
  let brief!: BriefWorkProduct;
  let briefJson!: string;
  let t0: number;
  let elapsed: number;
  let degraded = false;

  if (input.frozenBrief) {
    // Frozen from prior pipeline run — skip generation, reuse output
    brief = input.frozenBrief;
    briefJson = toPromptJson(brief, true); // compact: the hand-off is not for reading (t/2853)
    console.log(`[pipeline] Brief stage FROZEN — reusing prior output`);
  } else {
    for (let briefAttempt = 0; briefAttempt <= MAX_STAGE_RETRIES; briefAttempt++) {
      announceBriefAttempt(run, briefAttempt);
      t0 = Date.now();
      const { briefPrompt, briefRaw, briefUsage } = await requestBrief(run, briefModel, temps);
      elapsed = Date.now() - t0;
      const briefParsed = parseStageResponse<BriefWorkProduct>(briefRaw, 'brief');
      stageDiags.push({
        stage: 'brief', prompt: briefPrompt, raw_response: briefRaw,
        model: briefModel, temperature: temps.brief_temperature,
        response_time_ms: elapsed, work_product: briefParsed.product as unknown as Record<string, unknown>,
        parse_error: briefParsed.error,
        retry_trigger: retryTrigger(isOuterRetry, briefAttempt),
        prompt_component_chars: promptComponentChars,
        input_tokens: briefUsage?.inputTokens,
        output_tokens: briefUsage?.outputTokens,
      });
      if (briefParsed.error) {
        if (briefAttempt < MAX_STAGE_RETRIES) {
          recordBriefParseRetry(input, briefAttempt, briefParsed.error);
          continue;
        }
        // Retries exhausted — degrade the turn rather than aborting the debate (t/2229).
        recordBriefExhausted(input, stageDiags, briefAttempt, briefParsed.error);
        brief = briefParsed.product;
        briefJson = '{}';
        degraded = true;
        break;
      }
      brief = tagProvenance(briefParsed.product, {
        pipeline_run: isOuterRetry ? 1 : 0,
        stage: 'brief', attempt: briefAttempt,
        model: briefModel, timestamp: new Date().toISOString(),
      });
      briefJson = toPromptJson(brief, true); // compact: the hand-off is not for reading (t/2853)
      getGlobalRecorder()?.record({
        type: 'turn.stage', component: 'turn-pipeline', level: 'info',
        speaker: input.label, duration_ms: elapsed,
        message: `${input.label} completed BRIEF stage (attempt ${briefAttempt})`,
        data: { stage: 'brief', action: 'exit', attempt: briefAttempt, duration_ms: elapsed },
      });
      break;
    }
  }
  return { brief, briefJson, degraded };
}

/**
 * Stage 1.5: correct or remove the brief's grounding node ids that are not known. Mutates the brief's claims; returns true when any
 * id was corrected or removed, so the caller re-serializes the brief.
 */
export function sanitizeBriefNodeIds(brief: BriefWorkProduct, knownNodeIds: Set<string>, camps: CampSlice = BUILTIN_AI_CONTEXT): boolean {
  if (knownNodeIds.size > 0 && brief.key_claims_to_address) {
    let briefCorrected = false;
    for (const claim of brief.key_claims_to_address) {
      if (!claim.grounding?.length) continue;
      const groundingIds = claim.grounding.map(g => g.node_id);
      const result = sanitizeNodeIdsIn(camps, groundingIds, knownNodeIds);
      if (result.corrections.length > 0 || result.removed.length > 0) {
        briefCorrected = true;
        for (const c of result.corrections) {
          console.log(`[pipeline] Brief ID correction: ${c.from} → ${c.to}`);
        }
        for (const r of result.removed) {
          console.log(`[pipeline] Brief ID removed (unknown): ${r}`);
        }
        // Rebuild grounding with corrected IDs only
        claim.grounding = claim.grounding
          .map(g => {
            const correction = result.corrections.find(c => c.from === g.node_id);
            if (correction) return { ...g, node_id: correction.to };
            if (result.removed.includes(g.node_id)) return null;
            return g;
          })
          .filter((g): g is NonNullable<typeof g> => g !== null);
      }
    }
    return briefCorrected;
  }
  return false;
}
