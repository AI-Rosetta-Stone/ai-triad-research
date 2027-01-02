// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The server's token counts for a call, and the one place that turns a provider's counts into them (t/4018).
 *
 * Claude reports stored and re-read input apart from new input; every other provider counts re-read input inside
 * the prompt count. So `inputTokens` is always every input token (what the daily limits count), and `priced`
 * keeps Claude's own split (what `estimateCost` takes).
 */

import type { TokenUsage as ProviderUsage } from '../../../../lib/ai-client/types.js';

export interface CountedTokens {
  /** Every input token sent, stored and re-read input included. */
  inputTokens: number;
  outputTokens: number;
  /** The provider's own split, set only when it differs from the two counts above. */
  priced?: ProviderUsage;
}

export interface TokenUsage extends CountedTokens {
  totalTokens: number;
}

export function mapUsage(usage: ProviderUsage | undefined, backend: string): TokenUsage | undefined {
  if (!usage) return undefined;
  const promptTokens = usage.promptTokens ?? 0;
  const outputTokens = usage.completionTokens ?? 0;
  const apart = backend === 'claude' ? (usage.cachedTokens ?? 0) + (usage.cacheWriteTokens ?? 0) : 0;
  if (apart === 0) return { inputTokens: promptTokens, outputTokens, totalTokens: usage.totalTokens ?? promptTokens + outputTokens };
  const inputTokens = promptTokens + apart;
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, priced: usage };
}

/** What `estimateCost` takes for these counts. */
export function pricedUsageOf(u: CountedTokens): ProviderUsage {
  return u.priced ?? { promptTokens: u.inputTokens, completionTokens: u.outputTokens };
}

/** Add one call's counts to a running sum. */
export function addTokenUsage(sum: CountedTokens, u: CountedTokens | undefined): void {
  if (!u) return;
  if (sum.priced || u.priced) {
    const a = pricedUsageOf(sum);
    const b = pricedUsageOf(u);
    const add = (x: number | undefined, y: number | undefined): number => (x ?? 0) + (y ?? 0);
    sum.priced = {
      promptTokens: add(a.promptTokens, b.promptTokens),
      completionTokens: add(a.completionTokens, b.completionTokens),
      cachedTokens: add(a.cachedTokens, b.cachedTokens),
      cacheWriteTokens: add(a.cacheWriteTokens, b.cacheWriteTokens),
    };
  }
  sum.inputTokens += u.inputTokens;
  sum.outputTokens += u.outputTokens;
}
