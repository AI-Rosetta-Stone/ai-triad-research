// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { mapUsage, pricedUsageOf, addTokenUsage, type CountedTokens } from '../ai/tokenUsage.js';
import { estimateCost, type ModelRegistry } from '../../../../lib/ai-client/registry.js';
import { toPricedUsage } from '../ai/opedAdapter.js';
import { actualPhraseMicroUsd, type PhraseQueryPlan } from '../ai/leadImageQueryPick.js';

const price = { inputPer1M: 10, outputPer1M: 50, cachedInputPer1M: 1 };
const registry = {
  models: [{ id: 'claude-x', backend: 'claude' }, { id: 'gemini-x', backend: 'gemini' }],
  pricing: { 'claude-x': price, 'gemini-x': price },
} as unknown as ModelRegistry;

// New, re-read and stored input, plus output.
const claude = { promptTokens: 1000, completionTokens: 200, cachedTokens: 4000, cacheWriteTokens: 2000, totalTokens: 1200 };
// $10 new + $4 re-read + $25 stored (1.25x) + $10 output, per million tokens.
const claudeMicroUsd = 1000 * 10 + 4000 * 1 + 2000 * 10 * 1.25 + 200 * 50;

describe('server token counts (t/4018)', () => {
  it('prices a Claude reply with new, stored and re-read input, each once', () => {
    const u = mapUsage(claude, 'claude')!;
    expect(u).toMatchObject({ inputTokens: 7000, outputTokens: 200, totalTokens: 7200 });
    expect(estimateCost(registry, 'claude-x', pricedUsageOf(u))! * 1_000_000).toBeCloseTo(claudeMicroUsd, 6);
    expect(estimateCost(registry, 'claude-x', toPricedUsage(u))! * 1_000_000).toBeCloseTo(claudeMicroUsd, 6);
    expect(actualPhraseMicroUsd({ model: 'claude-x', pricing: price, registry } as unknown as PhraseQueryPlan, u)).toBe(claudeMicroUsd);
  });

  it('leaves a Gemini reply as it was, even with re-read input', () => {
    const gemini = { promptTokens: 5000, completionTokens: 200, cachedTokens: 4000, totalTokens: 5200 };
    expect(mapUsage(gemini, 'gemini')).toStrictEqual({ inputTokens: 5000, outputTokens: 200, totalTokens: 5200 });
  });

  it('leaves a Claude reply with nothing stored as it was', () => {
    expect(mapUsage({ promptTokens: 10, completionTokens: 2, totalTokens: 12 }, 'claude')).toStrictEqual({ inputTokens: 10, outputTokens: 2, totalTokens: 12 });
  });

  it('keeps the split when calls are added up, whichever comes first', () => {
    const plain = mapUsage({ promptTokens: 100, completionTokens: 10 }, 'claude')!;
    const split = mapUsage(claude, 'claude')!;
    for (const calls of [[plain, split], [split, plain]]) {
      const sum: CountedTokens = { inputTokens: 0, outputTokens: 0 };
      for (const c of calls) addTokenUsage(sum, c);
      expect(sum).toMatchObject({ inputTokens: 7100, outputTokens: 210 });
      expect(estimateCost(registry, 'claude-x', pricedUsageOf(sum))! * 1_000_000).toBeCloseTo(claudeMicroUsd + 100 * 10 + 10 * 50, 6);
    }
  });
});
