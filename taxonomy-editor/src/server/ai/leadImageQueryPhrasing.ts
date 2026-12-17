// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2364: the production collaborators of ai/leadImageQueryPick.ts: the usage `debate.lead-image-query` resolved HERE on the server, the model's prices from
// the registry, and `generate` = ONE call to that model with `noFallback: true` (flash-lite is the only model that may serve it), reporting the tokens it used.

import { LEAD_IMAGE_QUERY_USAGE_ID, estimateLeadImagePhrasesCost } from '../../../../lib/debate/leadImagePhrases.js';
import { leadImagePhrasesPrompt } from '../../../../lib/debate/prompts/leadImagePhrases.js';
import { resolvePricingKey } from '../../../../lib/ai-client/registry.js';
import { getUsage } from '../../../../lib/ai-client/usageRegistry.js';
import type { PhraseCallDeps } from '../../../../lib/debate/leadImagePickWithPhrases.js';
import { getProjectRoot } from '../config.js';
import { log } from '../logger.js';
import { scrubReason } from '../reasonScrub.js'; // a model reply head can reach this text: never raw (Security p/93, t/2364#11 item 3)
import { generateText, getModelRegistry } from './aiBackends.js';
import type { PhraseQueryPlan, PhraseTokens } from './leadImageQueryPick.js';

const FALLBACK_MAX_TOKENS = 256;

/** Resolve the usage, the model's prices and the estimate for one title. Never throws: an unresolvable usage is `model: undefined`. */
export function planLeadImageQuery(title: string): PhraseQueryPlan {
  let model: string | undefined; let maxTokens = FALLBACK_MAX_TOKENS; let timeoutMs: number | undefined; let temperature: number | undefined;
  try {
    const usage = getUsage(LEAD_IMAGE_QUERY_USAGE_ID, getProjectRoot());
    model = usage.model; maxTokens = usage.maxTokens ?? FALLBACK_MAX_TOKENS; timeoutMs = usage.timeoutMs; temperature = usage.temperature;
  } catch (err) {
    log.api.warn({ component: 'lead-image', usageId: LEAD_IMAGE_QUERY_USAGE_ID, code: (err as { code?: unknown } | null)?.code }, 'Lead image phrases: the usage does not resolve; no phrase call');
  }
  if (!model) return { model: undefined, pricing: undefined, maxTokens, timeoutMs, temperature, estimateMicroUsd: null };
  const registry = getModelRegistry();
  const key = resolvePricingKey(registry, model);
  const pricing = key ? registry.pricing?.[key] : undefined;
  if (!pricing) return { model, pricing: undefined, maxTokens, timeoutMs, temperature, estimateMicroUsd: null };
  const usd = estimateLeadImagePhrasesCost(leadImagePhrasesPrompt(title).length, maxTokens, pricing);
  const estimateMicroUsd = Number.isFinite(usd) && usd >= 0 ? Math.max(1, Math.ceil(usd * 1_000_000)) : null;
  return { model, pricing, maxTokens, timeoutMs, temperature, estimateMicroUsd };
}

/** The phrase call's deps for an ADMITTED reservation: `generate` adds the tokens the provider reports into `tokens`. */
export function buildPhraseCallDeps(plan: PhraseQueryPlan, tokens: PhraseTokens): PhraseCallDeps {
  return {
    model: plan.model,
    pricing: plan.pricing,
    maxTokens: plan.maxTokens,
    generate: async (prompt) => {
      const out = await generateText(prompt, plan.model, undefined, plan.timeoutMs, undefined, {
        ...(plan.temperature !== undefined ? { temperature: plan.temperature } : {}),
        maxTokens: plan.maxTokens,
        noFallback: true, // only the usage's own model may serve this call
      });
      tokens.inputTokens += out.tokenUsage?.inputTokens ?? 0;
      tokens.outputTokens += out.tokenUsage?.outputTokens ?? 0;
      return { text: out.text, model: out.servedModel };
    },
    warn: (operation, error, recovery) => log.api.warn({ component: 'lead-image', operation, err: scrubReason(String(error)), recovery }, 'Lead image phrases'),
  };
}
