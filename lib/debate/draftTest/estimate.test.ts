// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { draftEstimate, type DraftEstimateOptions } from './estimate.js';
import type { DraftTest } from './types.js';

const part = (id: string, fixed?: boolean) => ({ id, title: id, text: 'x'.repeat(1_600), after: '', state: 'not_started' as const, entry_ids: [], ...(fixed ? { fixed } : {}) });
const test = { agenda: ['P1', 'P2', 'P3', 'P4'], parts: [part('P1'), part('P2'), part('P3'), part('P4')] } as unknown as DraftTest;
/** claude-sonnet-5-6's price in ai-models.json. */
const sonnet = (_model: string, tokensIn: number, tokensOut: number) => (tokensIn * 2 + tokensOut * 10) / 1_000_000;
const options: DraftEstimateOptions = { debaters: 3, model: 'claude-sonnet-5-6', checkModel: 'claude-sonnet-5-6', price: sonnet };

describe('the estimate before a test', () => {
  it('gives a range that holds what the S. 2691 run cost and took', () => {
    const { usd, seconds, calls } = draftEstimate(test, ['P1', 'P2', 'P3', 'P4'], options);
    // The run: $2.52, $0.09 for the passage with nothing to object to and about $0.81 for each of the other three.
    expect(usd!.low).toBeLessThan(0.5);
    expect(usd!.high).toBeGreaterThan(2.52);
    expect(usd!.high).toBeLessThan(2.52 * 1.5);
    // One passage's top covers the dearest passage of that run ($0.83), so a retest is not under-quoted.
    expect(usd!.high / 4).toBeGreaterThan(0.83);
    expect(usd!.high / 4).toBeLessThan(0.83 * 1.25);
    expect(usd!.low / 4).toBeCloseTo(0.09, 1);
    expect(seconds!.high).toBeGreaterThan(600);
    expect(seconds!.high).toBeLessThan(1_200);
    expect(calls).toMatchObject({ fewest: 12, most: 64 });
  });

  it('is smaller for one passage, and for a passage the author has fixed', () => {
    const one = draftEstimate(test, ['P1'], options);
    const four = draftEstimate(test, ['P1', 'P2', 'P3', 'P4'], options);
    expect(one.usd!.high).toBeCloseTo(four.usd!.high / 4, 6);
    const fixed = { ...test, parts: [part('P1', true)] } as unknown as DraftTest;
    expect(draftEstimate(fixed, ['P1'], options).usd!.high).toBeLessThan(one.usd!.high);
  });

  it('prices the second reading with its own model', () => {
    const seen = new Set<string>();
    draftEstimate(test, ['P1'], { ...options, checkModel: 'gemini-3.8-flash', price: m => { seen.add(m); return 0; } });
    expect([...seen].sort()).toEqual(['claude-sonnet-5-6', 'gemini-3.8-flash']);
  });

  it('gives no dollars without a price and no time for a model never timed', () => {
    expect(draftEstimate(test, ['P1'], { ...options, price: () => undefined }).usd).toBeUndefined();
    expect(draftEstimate(test, ['P1'], { ...options, checkModel: 'unpriced', price: (m, i, o) => (m === 'unpriced' ? undefined : sonnet(m, i, o)) }).usd).toBeUndefined();
    const other = draftEstimate(test, ['P1'], { ...options, model: 'gemini-3.8-flash' });
    expect(other.seconds).toBeUndefined();
    expect(other.usd).toBeDefined();
  });
});
