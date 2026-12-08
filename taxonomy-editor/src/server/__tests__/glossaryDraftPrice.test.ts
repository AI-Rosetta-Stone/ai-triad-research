// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (TL p/16#833): the draft's cost is read from the model registry at call time, so the $1/day cap follows a price change.
// Uses the real lib/ai-client estimateCost over a fake registry; Debate Engine's numbers (t/1527#4): synthesis.glossary runs
// gemini-3.6-flash at $0.75 in / $3.75 out per 1M tokens, doubling on 2027-01-01.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const warnMock = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn() } } }));
import { glossaryPriceFrom, GLOSSARY_USAGE_ID, type GlossaryPriceSources } from '../ai/glossaryDraftPrice.js';
import type { ModelRegistry } from '../../../../lib/ai-client/registry.js';

const registryAt = (inputPer1M: number, outputPer1M: number): ModelRegistry => ({
  models: [{ id: 'gemini-3.6-flash', apiModelId: 'gemini-3.6-flash', backend: 'gemini' }],
  pricing: { 'gemini-3.6-flash': { inputPer1M, outputPer1M, cachedInputPer1M: inputPer1M / 10 } },
} as unknown as ModelRegistry);

let current = registryAt(0.75, 3.75);
beforeEach(() => warnMock.mockClear());
const sources: GlossaryPriceSources = {
  modelFor: async (usageId) => { if (usageId !== GLOSSARY_USAGE_ID) throw new Error('unknown usage'); return 'gemini-3.6-flash'; },
  registry: async () => current,
};
const estimate = { inputTokens: 15_000, outputTokens: 4_096 };

describe('glossaryPriceFrom (t/1529, p/16#833)', () => {
  it('prices a draft in micro-dollars at the registry rate: 15,000 in + 4,096 out = $0.02661 today', async () => {
    current = registryAt(0.75, 3.75);
    expect(await glossaryPriceFrom(sources).estimateMicroUsd(estimate)).toBe(26_610);
  });

  it('reads the registry on EVERY call: when the price doubles the same draft costs twice as much, with no code change', async () => {
    const price = glossaryPriceFrom(sources);
    current = registryAt(0.75, 3.75);
    const before = await price.estimateMicroUsd(estimate);
    current = registryAt(1.5, 7.5);
    const after = await price.estimateMicroUsd(estimate);
    expect(after).toBe(before * 2);
    expect(Math.floor(1_000_000 / before)).toBe(37);
    expect(Math.floor(1_000_000 / after)).toBe(18);
  });

  it('the real cost uses the tokens the pass reported', async () => {
    current = registryAt(0.75, 3.75);
    expect(await glossaryPriceFrom(sources).costMicroUsd({ inputTokens: 1000, outputTokens: 100 })).toBe(1125);
  });

  it('settles at the model that ANSWERED when it is priced (a failover to a pricier model must not slip under the cap), t/1562', async () => {
    current = { models: [{ id: 'gemini-3.6-flash', apiModelId: 'gemini-3.6-flash', backend: 'gemini' }, { id: 'big-model', apiModelId: 'big-model', backend: 'gemini' }],
      pricing: { 'gemini-3.6-flash': { inputPer1M: 0.75, outputPer1M: 3.75, cachedInputPer1M: 0.075 }, 'big-model': { inputPer1M: 7.5, outputPer1M: 37.5, cachedInputPer1M: 0.75 } } } as unknown as ModelRegistry;
    const usage = { inputTokens: 1000, outputTokens: 100 };
    const price = glossaryPriceFrom(sources);
    expect(await price.costMicroUsd(usage, 'gemini-3.6-flash')).toBe(1125);
    expect(await price.costMicroUsd(usage, 'big-model')).toBe(11250); // ten times the usage id's model
    expect(await price.costMicroUsd(usage)).toBe(1125); // no served model reported: the usage id's model
  });

  it('a served model with no price settles at the LARGER of the usage id model price and the reservation, never cheaper (t/1571)', async () => {
    current = registryAt(0.75, 3.75);
    const price = glossaryPriceFrom(sources);
    const usage = { inputTokens: 1000, outputTokens: 100 }; // 1125 at the usage id model
    expect(await price.costMicroUsd(usage, 'mystery-model')).toBe(1125); // no reservation known: the usage id price
    expect(await price.costMicroUsd(usage, 'mystery-model', 26_610)).toBe(26_610); // the reservation is larger
    expect(await price.costMicroUsd(usage, 'mystery-model', 500)).toBe(1125); // the usage id price is larger
    expect(await price.costMicroUsd(usage, 'mystery-model', Number.NaN)).toBe(1125);
  });

  it('the reservation floor is used only when it is a finite positive number, and is rounded DOWN to a whole micro-dollar (t/1571, Quality survivors)', async () => {
    current = registryAt(0.75, 3.75);
    const price = glossaryPriceFrom(sources);
    const usage = { inputTokens: 1000, outputTokens: 100 }; // 1125 at the usage id model
    for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 0, -5, -26_610]) {
      expect(await price.costMicroUsd(usage, 'mystery-model', bad)).toBe(1125);
    }
    expect(await price.costMicroUsd(usage, 'mystery-model', 26_610.9)).toBe(26_610); // whole micro-dollars, never 26610.9
  });

  it('the WARN for an unpriced served model carries the floor that applies', async () => {
    current = registryAt(0.75, 3.75);
    await glossaryPriceFrom(sources).costMicroUsd({ inputTokens: 1000, outputTokens: 100 }, 'mystery-model', 26_610);
    const [fields] = warnMock.mock.calls[0];
    expect(fields).toMatchObject({ component: 'glossary-price', servedModel: 'mystery-model', floorMicroUsd: 26_610 });
    warnMock.mockClear();
    await glossaryPriceFrom(sources).costMicroUsd({ inputTokens: 1000, outputTokens: 100 }, 'mystery-model', Number.NaN);
    expect(warnMock.mock.calls[0][0].floorMicroUsd).toBe(0);
  });

  it('the reservation floor applies ONLY to an unpriced served model: a priced one, or none, settles at its own price', async () => {
    current = registryAt(0.75, 3.75);
    const price = glossaryPriceFrom(sources);
    const usage = { inputTokens: 1000, outputTokens: 100 };
    expect(await price.costMicroUsd(usage, 'gemini-3.6-flash', 26_610)).toBe(1125);
    expect(await price.costMicroUsd(usage, undefined, 26_610)).toBe(1125);
  });

  it('a model with no price in the registry is a refusal, never $0 (503 GLOSSARY_UNAVAILABLE)', async () => {
    current = { models: [{ id: 'gemini-3.6-flash', apiModelId: 'gemini-3.6-flash', backend: 'gemini' }], pricing: {} } as unknown as ModelRegistry;
    await expect(glossaryPriceFrom(sources).estimateMicroUsd(estimate)).rejects.toMatchObject({ glossaryUnavailable: 'The glossary draft price' });
  });

  it('a usage id that is not defined yet (t/1527 not wired in) is the same refusal', async () => {
    const missing: GlossaryPriceSources = { modelFor: async () => { throw new Error('Unknown UsageID'); }, registry: async () => current };
    await expect(glossaryPriceFrom(missing).costMicroUsd(estimate)).rejects.toMatchObject({ glossaryUnavailable: 'The glossary draft price' });
  });
});
