// Copyright (c) 2026 Snover International LLC. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Price an Azure reply by the model that answered (t/3875, ruling t/3875#10). The Azure model id is the
 * customer's own deployment name, and Azure can move a deployment to a newer model underneath it, so
 * the invoked entry's price may no longer be what the call costs. Other backends price by the invoked id.
 */
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { estimateCost, resolveModel } from './registry.js';
import type { ModelRegistry } from './registry.js';
import type { TokenUsage } from './types.js';

export interface CallCost {
  /** What the call cost; `undefined` when unknown, which is never the same as $0. */
  estimatedUsd: number | undefined;
  /** What a spending limit adds up: the estimate, or the worst case when the cost is unknown. */
  limitUsd: number;
}

/** Drop a trailing release date (`gpt-4o-2024-08-06` -> `gpt-4o`); nothing else, so `-mini` stays. */
function undated(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

function known(estimatedUsd: number | undefined): CallCost {
  return { estimatedUsd, limitUsd: estimatedUsd ?? 0 };
}

function unknownAzureCost(registry: ModelRegistry, modelId: string, served: string, usage: TokenUsage): CallCost {
  const prices = registry.models
    .filter((m) => m.backend === 'azure')
    .map((m) => estimateCost(registry, m.id, usage) ?? 0);
  const limitUsd = Math.max(0, ...prices);
  const message = `${modelId} was answered by ${served}, which has no Azure price: cost unknown; `
    + `a spending limit counts $${limitUsd.toFixed(4)} (the highest Azure price)`;
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'ai-client.servedPricing',
    level: 'warn',
    message,
    data: { model: modelId, served, limitUsd },
  });
  console.warn(`[ai-client] WARN: ${message}`);
  return { estimatedUsd: undefined, limitUsd };
}

export function priceCall(
  registry: ModelRegistry,
  modelId: string,
  served: string | undefined,
  usage: TokenUsage,
): CallCost {
  const { apiModelId, backend } = resolveModel(registry, modelId);
  if (backend !== 'azure' || !served || undated(served) === undated(apiModelId)) {
    return known(estimateCost(registry, modelId, usage));
  }
  const entry = registry.models.find((m) => m.backend === 'azure' && undated(m.apiModelId ?? m.id) === undated(served));
  const estimatedUsd = entry ? estimateCost(registry, entry.id, usage) : undefined;
  return estimatedUsd != null ? known(estimatedUsd) : unknownAzureCost(registry, modelId, served, usage);
}
