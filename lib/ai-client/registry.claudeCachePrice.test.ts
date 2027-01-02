// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4016: Claude's input count leaves cache reads and writes out, so its price adds them; the others include the reads.

import { describe, expect, it } from 'vitest';
import realRegistry from '../../ai-models.json';
import { estimateCost, type ModelRegistry } from './registry.js';

const registry = realRegistry as unknown as ModelRegistry;
const M = 1_000_000;

describe('Claude cache prices', () => {
  it('prices new, stored and re-read input each at its own rate', () => {
    // Sonnet 5.6 per million: input 2, five-minute store 2.50, re-read 0.10, output 10.
    const cost = estimateCost(registry, 'claude-sonnet-5-6',
      { promptTokens: M, cacheWriteTokens: 2 * M, cachedTokens: 3 * M, completionTokens: M });
    expect(cost).toBeCloseTo(2 + 5 + 0.3 + 10, 10);
  });

  it('does not take re-read input out of the new input', () => {
    expect(estimateCost(registry, 'claude-sonnet-5-6', { promptTokens: 1000, cachedTokens: 50_000 }))
      .toBeCloseTo((1000 * 2 + 50_000 * 0.1) / M, 12);
  });

  it.each(['gemini-3.8-flash', 'openai-gpt-6-luna'])('leaves %s as before: re-read input is part of the input', (id) => {
    const p = registry.pricing![id];
    expect(estimateCost(registry, id, { promptTokens: 2 * M, cachedTokens: M, cacheWriteTokens: M }))
      .toBeCloseTo(p.inputPer1M + p.cachedInputPer1M!, 10);
  });
});
