// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (TL p/16#833): what one admin glossary draft costs, priced from the model registry AT CALL TIME, never from numbers
// written in this code. The usage id synthesis.glossary (ai-usages.json, Debate Engine t/1527) names the model; ai-models.json
// `pricing` gives its USD per 1M tokens. The $1/day cap therefore tightens by itself when a price changes (the current promo
// rate doubles on 2027-01-01 and someone then updates ai-models.json): the same dollars buy fewer drafts.
// Costs are counted in MICRO-dollars (integers), since USD per 1M tokens times tokens is exactly micro-dollars.
// Unpriced or unknown is a refusal, never $0 (the rule in lib/ai-client/registry.estimateCost).

import { getProjectRoot } from '../config.js';
import { log } from '../logger.js';
import type { ModelRegistry } from '../../../../lib/ai-client/registry.js';

export const GLOSSARY_USAGE_ID = 'synthesis.glossary';

export interface GlossaryTokenUsage { inputTokens: number; outputTokens: number }

export interface GlossaryPrice {
  /** What a draft is assumed to cost before it runs: the configured input and output token estimates, at the current price. */
  estimateMicroUsd(estimate: GlossaryTokenUsage): Promise<number>;
  /** What a draft really cost, from the tokens the pass reported, at the current price. `servedModel` is the model that actually answered
   *  (a failover can serve a pricier one than the usage id names): it is priced when the registry has a price for it. When it has none the charge is the LARGER of the usage id model's price and
   *  `floorMicroUsd` (the reservation), with a WARN, so an unpriced failover model can never settle cheaper than it was reserved (t/1571). */
  costMicroUsd(usage: GlossaryTokenUsage, servedModel?: string, floorMicroUsd?: number): Promise<number>;
}

export interface GlossaryPriceSources {
  /** The model id the glossary usage id runs on. */
  modelFor(usageId: string): Promise<string>;
  registry(): Promise<ModelRegistry>;
}

/** Thrown when the price cannot be established; the route answers 503 (fail closed) and the budget is not touched. */
export function priceUnavailable(problem: string): Error {
  return Object.assign(new Error(problem), { glossaryUnavailable: 'The glossary draft price' });
}

async function microUsdOf(sources: GlossaryPriceSources, usage: GlossaryTokenUsage, servedModel?: string, floorMicroUsd = 0): Promise<number> {
  const { estimateCost, resolvePricingKey } = await import('../../../../lib/ai-client/registry.js');
  let model: string;
  try { model = await sources.modelFor(GLOSSARY_USAGE_ID); } catch (err) {
    log.api.warn({ component: 'glossary-price', usageId: GLOSSARY_USAGE_ID, err: String(err).slice(0, 200) }, 'Glossary draft price: the usage id is not defined; the draft is refused (503)');
    throw priceUnavailable(`The usage id ${GLOSSARY_USAGE_ID} is not defined (${String(err).slice(0, 120)})`);
  }
  const registry = await sources.registry();
  let floor = 0;
  if (servedModel && servedModel !== model) {
    if (resolvePricingKey(registry, servedModel)) model = servedModel;
    else {
      floor = Number.isFinite(floorMicroUsd) && floorMicroUsd > 0 ? Math.floor(floorMicroUsd) : 0;
      log.api.warn({ component: 'glossary-price', usageId: GLOSSARY_USAGE_ID, servedModel: servedModel.slice(0, 80), floorMicroUsd: floor }, 'Glossary draft price: the model that answered has no price; settling at the larger of the usage-id model price and the reservation');
    }
  }
  if (!resolvePricingKey(registry, model)) throw priceUnavailable(`The model ${model} has no price in ai-models.json`);
  const usd = estimateCost(registry, model, { promptTokens: usage.inputTokens, completionTokens: usage.outputTokens });
  if (usd === undefined || !Number.isFinite(usd) || usd < 0) throw priceUnavailable(`The model ${model} could not be priced`);
  return Math.max(1, floor, Math.round(usd * 1_000_000)); // rounded, not ceiled: float noise must not add a micro-dollar
}

export function glossaryPriceFrom(sources: GlossaryPriceSources): GlossaryPrice {
  return {
    estimateMicroUsd: (estimate) => microUsdOf(sources, estimate),
    costMicroUsd: (usage, servedModel, floorMicroUsd) => microUsdOf(sources, usage, servedModel, floorMicroUsd),
  };
}

/** The production sources: the usage registry for the model, and the live model registry for the price. Lazy imports. */
export function productionPriceSources(): GlossaryPriceSources {
  return {
    modelFor: async (usageId) => (await import('../../../../lib/ai-client/usageRegistry.js')).getUsage(usageId, getProjectRoot()).model,
    registry: async () => (await import('./aiBackends.js')).getModelRegistry(),
  };
}
