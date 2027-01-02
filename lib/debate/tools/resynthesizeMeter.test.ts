// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2430 (TL p/32#922, CL p/183#311): the metered spend of the re-synthesis tool: tokens from the provider's usage, priced from the registry; a call without usable
// usage is counted at its worst case with a WARN, never as free.
import { describe, it, expect, vi } from 'vitest';
import { meterCall, totalsOf, priceSource, phaseOf, wouldPassCap } from './resynthesizeMeter.js';
import type { ModelRegistry } from '../../ai-client/registry.js';

const registry = {
  models: [{ id: 'm1', apiModelId: 'm1-api', backend: 'gemini' }],
  pricing: { m1: { inputPer1M: 1, outputPer1M: 4 } },
} as unknown as ModelRegistry;
const worst = 0.5;

describe('phaseOf', () => {
  it('reads the phase from the synthesis call labels', () => {
    expect(phaseOf('Synthesis Phase 1: Extract')).toBe(1);
    expect(phaseOf('Synthesis Phase 3: Evaluate')).toBe(3);
    expect(phaseOf('Synthesis Phase 2: Map (retry)')).toBe(2);
    expect(phaseOf('Something else')).toBeNull();
  });
});

describe('meterCall', () => {
  it('prices the reported tokens at the registry rates, thinking counted once inside the completion', () => {
    const warn = vi.fn();
    const u = meterCall(registry, 'm1', 'Synthesis Phase 1: Extract', { usage: { promptTokens: 1_000_000, completionTokens: 500_000 }, diagnostics: { thoughtsTokenCount: 250_000 } }, worst, warn);
    expect(u).toMatchObject({ phase: 1, promptTokens: 1_000_000, completionTokens: 500_000, thinkingTokens: 250_000, source: 'metered' });
    expect(u.costUsd).toBeCloseTo(1 + (500_000 / 1_000_000) * 4, 6); // 1M in at $1, 500k out (250k of it thinking) at $4/1M
    expect(warn).not.toHaveBeenCalled();
  });
  it('without a thinking count it prices the completion alone and says null', () => {
    const u = meterCall(registry, 'm1', 'Synthesis Phase 2: Map', { usage: { promptTokens: 100, completionTokens: 50 } }, worst, vi.fn());
    expect(u.thinkingTokens).toBeNull();
    expect(u.costUsd).toBeCloseTo((100 / 1e6) * 1 + (50 / 1e6) * 4, 9);
  });
  // t/4017: Claude leaves stored text out of its prompt count, so a meter that drops it counts too little against the cap.
  it('prices what Claude stored, and records the count', () => {
    const claude = { models: [{ id: 'c1', apiModelId: 'c1-api', backend: 'claude' }], pricing: { c1: { inputPer1M: 2, outputPer1M: 10, cacheWritePer1M: 2.5 } } } as unknown as ModelRegistry;
    const u = meterCall(claude, 'c1', 'Synthesis Phase 1: Extract', { usage: { promptTokens: 0, completionTokens: 0, cacheWriteTokens: 1_000_000 } }, worst, vi.fn());
    expect(u).toMatchObject({ cacheWriteTokens: 1_000_000, source: 'metered' });
    expect(u.costUsd).toBeCloseTo(2.5, 6);
  });
  it.each([
    ['no usage at all', {}],
    ['usage without completion tokens', { usage: { promptTokens: 10 } }],
    ['a negative count', { usage: { promptTokens: -1, completionTokens: 5 } }],
    ['a non-finite count', { usage: { promptTokens: Number.NaN, completionTokens: 5 } }],
  ])('%s: counted at the worst case with a WARN, not as free', (_n, res) => {
    const warn = vi.fn();
    const u = meterCall(registry, 'm1', 'Synthesis Phase 1: Extract', res, worst, warn);
    expect(u).toMatchObject({ costUsd: worst, source: 'worst-case' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('worst case');
  });
  it('a model with no pricing entry is counted at the worst case too', () => {
    const warn = vi.fn();
    const u = meterCall(registry, 'unpriced', 'Synthesis Phase 1: Extract', { usage: { promptTokens: 10, completionTokens: 5 } }, worst, warn);
    expect(u).toMatchObject({ costUsd: worst, source: 'worst-case' });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('totalsOf and priceSource', () => {
  const a = meterCall(registry, 'm1', 'Synthesis Phase 1: Extract', { usage: { promptTokens: 1000, completionTokens: 100 }, diagnostics: { thoughtsTokenCount: 40 } }, worst, vi.fn());
  const b = meterCall(registry, 'm1', 'Synthesis Phase 2: Map', { usage: { promptTokens: 2000, completionTokens: 200 } }, worst, vi.fn());
  const c = meterCall(registry, 'm1', 'Synthesis Phase 3: Evaluate', {}, worst, vi.fn());
  it('sums tokens and cost; the cap total is metered plus worst-case, meteredUsd is the metered calls only', () => {
    const t = totalsOf([a, b, c]);
    expect(t).toMatchObject({ calls: 3, meteredCalls: 2, worstCaseCalls: 1, promptTokens: 3000, completionTokens: 300, thinkingTokens: 40 });
    expect(t.meteredUsd).toBeCloseTo(a.costUsd + b.costUsd, 9);
    expect(t.spentUsd).toBeCloseTo(a.costUsd + b.costUsd + worst, 9);
  });
  it('thinking is null when no call reported it; an empty run is all zeros', () => {
    expect(totalsOf([b]).thinkingTokens).toBeNull();
    expect(totalsOf([])).toMatchObject({ calls: 0, spentUsd: 0, meteredUsd: 0, thinkingTokens: null });
  });
  it('says which price source it used', () => {
    expect(priceSource(registry, 'm1')).toContain('ai-models.json pricing["m1"]');
    expect(priceSource(registry, 'm1')).toContain('$1/1M input');
    expect(priceSource(registry, 'unpriced')).toContain('worst case');
  });
});

describe('wouldPassCap (t/2508: the run stops before a call that could pass --cap-usd)', () => {
  it('is true only when metered spend plus the worst case of the next call is MORE than the cap', () => {
    expect(wouldPassCap(0.25, 0.25, 0.5)).toBe(false); // equal does not pass
    expect(wouldPassCap(0.25, 0.26, 0.5)).toBe(true);
    expect(wouldPassCap(0, 0.51, 0.5)).toBe(true);
    expect(wouldPassCap(0.9, 0, 1)).toBe(false);
  });
  it('a cap of 1 refuses a call that a cap of 2 would allow: the cap is the cap, not a multiple of it', () => {
    expect(wouldPassCap(0.8, 0.3, 1)).toBe(true);
    expect(wouldPassCap(0.8, 0.3, 2)).toBe(false);
  });
  it('is checked against the METERED total of the calls so far: a metered call counts at its metered cost, a worst-case call at its worst case', () => {
    const warn = vi.fn();
    const metered = meterCall(registry, 'm1', 'Synthesis Phase 1: Extract', { usage: { promptTokens: 100_000, completionTokens: 25_000 } }, 0.6, warn); // 0.1 + 0.1 = 0.2
    const unmetered = meterCall(registry, 'm1', 'Synthesis Phase 2: Map', {}, 0.6, warn);                                                                // counted at 0.6
    expect(wouldPassCap(totalsOf([metered]).spentUsd, 0.3, 0.5)).toBe(false);          // 0.2 + 0.3
    expect(wouldPassCap(totalsOf([metered, unmetered]).spentUsd, 0.3, 0.5)).toBe(true); // 0.8 + 0.3
  });
});

describe('cached tokens are priced at the cached rate (t/2508)', () => {
  const cachedRegistry = { models: [{ id: 'm1', apiModelId: 'm1-api', backend: 'gemini' }], pricing: { m1: { inputPer1M: 1, outputPer1M: 4, cachedInputPer1M: 0.25 } } } as unknown as ModelRegistry;
  const call = { promptTokens: 1_000_000, completionTokens: 250_000 };
  it('prices cachedTokens of the prompt at cachedInputPer1M and the rest at the input rate', () => {
    const u = meterCall(cachedRegistry, 'm1', 'Synthesis Phase 1: Extract', { usage: { ...call, cachedTokens: 600_000 } }, worst, vi.fn());
    expect(u).toMatchObject({ cachedTokens: 600_000, source: 'metered' });
    expect(u.costUsd).toBeCloseTo(0.4 + 0.6 * 0.25 + 0.25 * 4, 6); // 400k input at $1, 600k cached at $0.25, 250k output at $4
  });
  it('without cachedTokens the same call is dearer: the cached path changes the number', () => {
    const plain = meterCall(cachedRegistry, 'm1', 'Synthesis Phase 1: Extract', { usage: call }, worst, vi.fn());
    const cached = meterCall(cachedRegistry, 'm1', 'Synthesis Phase 1: Extract', { usage: { ...call, cachedTokens: 600_000 } }, worst, vi.fn());
    expect(plain.cachedTokens).toBeNull();
    expect(cached.costUsd).toBeLessThan(plain.costUsd);
  });
  it('a negative or non-numeric cachedTokens is ignored, not priced', () => {
    const u = meterCall(cachedRegistry, 'm1', 'Synthesis Phase 1: Extract', { usage: { ...call, cachedTokens: -5 } }, worst, vi.fn());
    expect(u.cachedTokens).toBeNull();
    expect(u.costUsd).toBeCloseTo(1 + 1, 6);
  });
});
