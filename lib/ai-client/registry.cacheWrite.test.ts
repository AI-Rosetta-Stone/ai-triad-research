// Copyright (c) 2026 Snover International LLC. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3922: from 2027-01-12 Google charges 1.25x input to write Gemini 4's cache and the reply reports no
// written-token count, so all non-cached input is priced at 1.25x.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { estimateCost, findCacheWritePricingViolations, type ModelRegistry } from './registry.js';

const real = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../ai-models.json'), 'utf-8')) as ModelRegistry;
const usage = { promptTokens: 2_000_000, cachedTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 3_000_000 };
const priced = (extra: object) => ({
  models: [{ id: 'm', apiModelId: 'm', label: 'm', backend: 'gemini' }],
  pricing: { m: { inputPer1M: 4, outputPer1M: 20, cachedInputPer1M: 0.2, ...extra } },
}) as unknown as ModelRegistry;
const charged = priced({ uncountedCacheWriteMultiplier: 1.25, cacheWriteFrom: '2027-01-12' });

describe('cache-write surcharge (t/3922)', () => {
  it('prices non-cached input at the multiplier from the day it starts; reads and output are unchanged', () => {
    expect(estimateCost(charged, 'm', usage, new Date('2027-01-11T23:59:59Z'))).toBeCloseTo(4 + 0.2 + 20, 6);
    expect(estimateCost(charged, 'm', usage, new Date('2027-01-12T00:00:00Z'))).toBeCloseTo(5 + 0.2 + 20, 6);
  });

  it('a row without the fields is unchanged', () => {
    expect(estimateCost(priced({}), 'm', usage, new Date('2027-02-01T00:00:00Z'))).toBeCloseTo(24.2, 6);
  });

  it('every Gemini 4 price in the registry carries the surcharge', () => {
    const rows = ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium'];
    const gemini4 = real.models.filter((m) => m.backend === 'gemini' && /gemini-(4-|helium)/.test(m.apiModelId ?? m.id)).map((m) => m.id);
    expect(gemini4.sort()).toEqual([...rows].sort());
    for (const id of rows) {
      expect(real.pricing![id]).toMatchObject({ uncountedCacheWriteMultiplier: 1.25, cacheWriteFrom: '2027-01-12' });
    }
  });

  it('holds for the real registry, and refuses a half-set or lowering pair', () => {
    expect(findCacheWritePricingViolations(real)).toEqual([]);
    for (const bad of [
      { uncountedCacheWriteMultiplier: 1.25 },
      { cacheWriteFrom: '2027-01-12' },
      { uncountedCacheWriteMultiplier: 0.5, cacheWriteFrom: '2027-01-12' },
      { uncountedCacheWriteMultiplier: 1.25, cacheWriteFrom: 'Jan 12' },
      { uncountedCacheWriteMultiplier: 1.25, cacheWriteFrom: '2027-13-45' },
    ]) expect(findCacheWritePricingViolations(priced(bad))).toHaveLength(1);
  });
});
