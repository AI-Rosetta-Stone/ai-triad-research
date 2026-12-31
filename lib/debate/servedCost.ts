// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { priceCall, type CallCost } from '../ai-client/servedPricing.js';
import { estimateCost, type ModelRegistry } from '../ai-client/registry.js';
import type { TokenUsage } from '../ai-client/types.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';

/**
 * `priceCall`, except that a model id no backend can be told from is priced by its own entry, if any: `priceCall` throws
 * there, and a cost that cannot be told is for the caller to handle, not a reason to lose a reply already paid for.
 */
export function replyCost(registry: ModelRegistry, model: string, served: string | undefined, usage: TokenUsage): CallCost {
  try {
    return priceCall(registry, model, served, usage);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'served-cost', level: 'warn', message: `WARN: priced '${model}' by the model named, not the one that answered: ${(err as Error).message}` });
    const estimatedUsd = estimateCost(registry, model, usage);
    return { estimatedUsd, limitUsd: estimatedUsd ?? 0 };
  }
}

/**
 * What a spending limit adds up for one reply (t/3912): priced by the model that answered, which on Azure can be a newer
 * one than the deployment named. With no price for that model, the highest Azure price; undefined when nothing can price
 * the call, which is never $0.
 */
export function limitCost(registry: ModelRegistry, model: string, served: string | undefined, usage: TokenUsage): number | undefined {
  const cost = replyCost(registry, model, served, usage);
  return cost.estimatedUsd ?? (cost.limitUsd > 0 ? cost.limitUsd : undefined);
}
