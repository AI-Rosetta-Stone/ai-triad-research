// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293 (parent t/2252; TL p/16#1145, p/16#1147): the production side of the HOSTED round titles pass. The ONE pass is Debate Engine's
// `runRoundTitles` (lib/debate/roundTitles.ts); this file supplies what that pass takes from its caller and does not read itself:
//   - the model, `maxTokens` and timeout of the usage `debate.round-titles` (ai-usages.json), resolved HERE on the server, never by the client;
//   - the model's prices from the model registry (ai-models.json `pricing`), so the 1-cent guard and the spend gate use the same numbers;
//   - `generate`: ONE call to that model with `noFallback: true`. The usage names gemini-3.5-flash-lite and no other model may serve it
//     (TL t/2252#2: no silent switch), while the registry gives that model a fallback chain, which the glossary path would take.
// The caller's own key (BYOK) is passed through; without one the server's key serves it and the budget gate applies (the route's business).

import { runRoundTitles, roundTitlesTokenEstimate, ROUND_TITLES_USAGE_ID, type RoundTitleEntry, type RoundTitlesResult } from '../../../../lib/debate/roundTitles.js';
import { estimateCost, resolvePricingKey, type ModelPricing } from '../../../../lib/ai-client/registry.js';
import { getUsage } from '../../../../lib/ai-client/usageRegistry.js';
import { getProjectRoot } from '../config.js';
import { log } from '../logger.js';
import { generateText, getModelRegistry } from './aiBackends.js';
import { addTokenUsage, type CountedTokens } from './tokenUsage.js';

export interface RoundTitlesPlan {
  /** The model the usage resolves to; undefined when it does not resolve (the pass then records 'disabled' and calls nothing). */
  model: string | undefined;
  /** The usage's output cap; priced as fully spent. */
  maxTokens: number;
  timeoutMs: number | undefined;
  temperature: number | undefined;
  /** The registry's prices for the model; undefined when it has none (the pass then records 'skipped'). */
  pricing: ModelPricing | undefined;
  /** What the call is assumed to cost BEFORE it runs, in micro-dollars, for the spend gate; null when the model cannot be priced. */
  estimateMicroUsd: number | null;
}

export type RoundTitlesTokens = CountedTokens;
export interface RoundTitlesPassOutput { result: RoundTitlesResult; usage: RoundTitlesTokens; servedModel: string | undefined }

const FALLBACK_MAX_TOKENS = 2048;

/** Resolve the usage, the model's prices and the spend estimate for one debate. Never throws: an unresolvable usage is `model: undefined`. */
export function planRoundTitles(input: { topic: string; transcript: readonly RoundTitleEntry[] }): RoundTitlesPlan {
  let model: string | undefined;
  let maxTokens = FALLBACK_MAX_TOKENS;
  let timeoutMs: number | undefined;
  let temperature: number | undefined;
  try {
    const usage = getUsage(ROUND_TITLES_USAGE_ID, getProjectRoot());
    model = usage.model;
    maxTokens = usage.maxTokens ?? FALLBACK_MAX_TOKENS;
    timeoutMs = usage.timeoutMs;
    temperature = usage.temperature;
  } catch (err) {
    log.api.warn({ component: 'round-titles', usageId: ROUND_TITLES_USAGE_ID, code: (err as { code?: unknown } | null)?.code }, 'Round titles: the usage does not resolve; no run');
  }
  if (!model) return { model: undefined, maxTokens, timeoutMs, temperature, pricing: undefined, estimateMicroUsd: null };
  const registry = getModelRegistry();
  const key = resolvePricingKey(registry, model);
  const pricing = key ? registry.pricing?.[key] : undefined;
  if (!pricing) return { model, maxTokens, timeoutMs, temperature, pricing: undefined, estimateMicroUsd: null };
  const tokens = roundTitlesTokenEstimate(input.topic, input.transcript, maxTokens);
  const usd = estimateCost(registry, model, { promptTokens: tokens.inputTokens, completionTokens: tokens.outputTokens });
  const estimateMicroUsd = usd === undefined || !Number.isFinite(usd) || usd < 0 ? null : Math.max(1, Math.round(usd * 1_000_000));
  return { model, maxTokens, timeoutMs, temperature, pricing, estimateMicroUsd };
}

/** What a run really cost, in micro-dollars: USD per 1M tokens times tokens is exactly micro-dollars. Null when the prices or the counts are missing. */
export function actualMicroUsd(plan: RoundTitlesPlan, usage: RoundTitlesTokens): number | null {
  if (!plan.pricing || (usage.inputTokens === 0 && usage.outputTokens === 0)) return null;
  // t/4018: stored and re-read input have their own rates
  const split = usage.priced && plan.model ? estimateCost(getModelRegistry(), plan.model, usage.priced) : undefined;
  return Math.max(1, Math.round(split !== undefined ? split * 1_000_000 : usage.inputTokens * plan.pricing.inputPer1M + usage.outputTokens * plan.pricing.outputPer1M));
}

/** Run the pass for one debate. Never throws (runRoundTitles does not). `apiKey` is the caller's own key, or undefined for the server's. */
export async function runRoundTitlesPass(
  input: { topic: string; transcript: readonly RoundTitleEntry[] }, plan: RoundTitlesPlan, apiKey?: string,
): Promise<RoundTitlesPassOutput> {
  const usage: RoundTitlesTokens = { inputTokens: 0, outputTokens: 0 };
  let servedModel: string | undefined;
  const result = await runRoundTitles({
    topic: input.topic,
    transcript: input.transcript,
    model: plan.model,
    pricing: plan.pricing,
    maxTokens: plan.maxTokens,
    generate: async (prompt) => {
      const out = await generateText(prompt, plan.model, undefined, plan.timeoutMs, apiKey, {
        ...(plan.temperature !== undefined ? { temperature: plan.temperature } : {}),
        maxTokens: plan.maxTokens,
        noFallback: true, // only the usage's own model may serve this call (TL t/2252#2)
      });
      addTokenUsage(usage, out.tokenUsage);
      servedModel = out.servedModel;
      return { text: out.text, model: out.servedModel };
    },
    warn: (operation, error, recovery) => log.api.warn({ component: 'round-titles', operation, err: String(error).slice(0, 200), recovery }, 'Round titles pass'),
  });
  return { result, usage, servedModel };
}
