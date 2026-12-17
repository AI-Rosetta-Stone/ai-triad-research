// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2430 (TL p/32#922, CL p/183#311): the metered spend of the re-synthesis tool: tokens from the provider's usage, priced from the registry; a call without usable
// usage is counted at its worst case with a WARN, never as free.
import { describe, it, expect, vi } from 'vitest';
import { meterCall, totalsOf, priceSource, phaseOf } from './resynthesizeMeter.js';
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
  it('prices the reported tokens at the registry rates, thinking tokens as output', () => {
    const warn = vi.fn();
    const u = meterCall(registry, 'm1', 'Synthesis Phase 1: Extract', { usage: { promptTokens: 1_000_000, completionTokens: 250_000 }, diagnostics: { thoughtsTokenCount: 250_000 } }, worst, warn);
    expect(u).toMatchObject({ phase: 1, promptTokens: 1_000_000, completionTokens: 250_000, thinkingTokens: 250_000, source: 'metered' });
    expect(u.costUsd).toBeCloseTo(1 + (500_000 / 1_000_000) * 4, 6); // 1M in at $1, 250k + 250k out at $4/1M
    expect(warn).not.toHaveBeenCalled();
  });
  it('without a thinking count it prices the completion alone and says null', () => {
    const u = meterCall(registry, 'm1', 'Synthesis Phase 2: Map', { usage: { promptTokens: 100, completionTokens: 50 } }, worst, vi.fn());
    expect(u.thinkingTokens).toBeNull();
    expect(u.costUsd).toBeCloseTo((100 / 1e6) * 1 + (50 / 1e6) * 4, 9);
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
