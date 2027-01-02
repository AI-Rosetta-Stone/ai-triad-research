// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, describe, expect, it } from 'vitest';
import { draftCallCounts, draftFurtherCounts, draftRelistCounts, draftWording } from './callCount.js';
import { draftEstimate, type DraftEstimateOptions } from './estimate.js';
import type { DraftTest } from './types.js';

const part = (id: string, fixed?: boolean) => ({ id, title: id, text: 'x'.repeat(1_600), after: '', state: 'not_started' as const, entry_ids: [], ...(fixed ? { fixed } : {}) });
const test = { agenda: ['P1', 'P2', 'P3', 'P4'], parts: [part('P1'), part('P2'), part('P3'), part('P4')] } as unknown as DraftTest;
/** claude-sonnet-5-6's price in ai-models.json. */
const sonnet: DraftEstimateOptions['price'] = (_model, u) =>
  (u.promptTokens! * 2 + (u.cacheWriteTokens ?? 0) * 2.5 + (u.cachedTokens ?? 0) * 0.1 + u.completionTokens! * 10) / 1_000_000;
const options: DraftEstimateOptions = { debaters: 3, model: 'claude-sonnet-5-6', checkModel: 'claude-sonnet-5-6', price: sonnet };

describe('the estimate before a test', () => {
  // The two paid runs (t/4009#7, t/4013#3): each passage's length, cost and call seconds, and the whole draft's length.
  const runs = [
    { bill: 'S. 2691', draftChars: 12_405, passages: [[1_109, 0.09, 7], [5_704, 0.825, 219], [2_466, 0.798, 192], [3_126, 0.807, 199]] },
    { bill: 'S. 3312', draftChars: 75_956, passages: [[1_605, 1.12, 164], [2_936, 1.28, 226], [3_046, 1.33, 247], [1_397, 1.35, 202], [3_312, 1.29, 212]] },
  ] as const;

  /** The run's passages, and one more holding the rest of the draft, which every reader is sent too. */
  const asRun = (run: (typeof runs)[number]): { test: DraftTest; ids: string[] } => {
    const ids = run.passages.map((_, i) => `P${i + 1}`);
    const rest = run.draftChars - run.passages.reduce((sum, [chars]) => sum + chars, 0);
    const parts = [...run.passages.map(([chars], i) => ({ ...part(ids[i]), text: 'x'.repeat(chars) })), { ...part('rest'), text: 'x'.repeat(Math.max(0, rest)) }];
    return { test: { agenda: parts.map(p => p.id), parts } as unknown as DraftTest, ids };
  };

  it.each(runs)('holds what each passage of $bill cost and took, and the whole run', run => {
    const { test: bill, ids } = asRun(run);
    run.passages.forEach(([, cost, took], i) => {
      const one = draftEstimate(bill, [ids[i]], options);
      expect(one.usd!.low).toBeLessThan(cost);
      expect(one.usd!.high).toBeGreaterThan(cost);
      expect(one.seconds!.low).toBeLessThanOrEqual(took);
      expect(one.seconds!.high).toBeGreaterThan(took);
    });
    const all = draftEstimate(bill, ids, options);
    const total = (column: 1 | 2): number => run.passages.reduce((sum, p) => sum + p[column], 0);
    expect(all.usd!.low).toBeLessThan(total(1));
    expect(all.usd!.high).toBeGreaterThan(total(1));
    expect(all.usd!.high).toBeLessThan(total(1) * 1.6);
    expect(all.seconds!.high).toBeGreaterThan(total(2));
    expect(all.seconds!.high).toBeLessThan(total(2) * 2);
  });

  // t/4017. The nine passages above were paid without storing. With it, a passage with problems re-reads the draft in 9
  // calls and stores it in 3, so its cost is the measured one less those 9 reads' saving plus the 3 stores' extra
  // (calculated). S. 3312 P12 was also run with storing: $0.55 for a passage on its own (t/4017#5).
  it.each(runs)('with storing, holds what each passage of $bill would cost, and asks less than without', run => {
    const { test: bill, ids } = asRun(run);
    const shared = (run.draftChars + 25_000) / 3.2;
    run.passages.forEach(([, cost], i) => {
      const problems = cost > 0.2 && !(run.bill === 'S. 2691' && i === 0);
      const withStoring = cost + (problems ? -9 * shared * 1.9e-6 : 0) + 3 * shared * 0.5e-6;
      const one = draftEstimate(bill, [ids[i]], { ...options, stores: true });
      expect(one.usd!.low).toBeLessThan(withStoring);
      expect(one.usd!.high).toBeGreaterThan(withStoring);
      expect(one.usd!.high).toBeLessThan(draftEstimate(bill, [ids[i]], options).usd!.high);
    });
  });

  it('with storing, the low end pays to store each draft and re-reads nothing', () => {
    const used: Array<{ stored?: number; reread?: number }> = [];
    const quiet = { ...options, stores: true, price: (_m: string, u: { cacheWriteTokens?: number; cachedTokens?: number }) => { used.push({ stored: u.cacheWriteTokens, reread: u.cachedTokens }); return 0; } };
    draftEstimate(test, ['P1'], quiet);
    // The low figure is priced first: one call per critic.
    expect(used.slice(0, options.debaters).every(u => (u.stored ?? 0) > 0 && u.reread === undefined)).toBe(true);
  });

  it('with storing, holds the passage that was run that way, without far overshooting it', () => {
    const one = draftEstimate(asRun(runs[1]).test, ['P1'], { ...options, stores: true }).usd!;
    expect(one.low).toBeLessThan(0.55);
    expect(one.high).toBeGreaterThan(0.55);
    expect(one.high).toBeLessThan(0.55 * 1.8);
  });

  it('quotes more for the same passage in a longer draft', () => {
    const [short, long] = runs.map(run => draftEstimate(asRun(run).test, ['P2'], options).usd!.high);
    expect(long).toBeGreaterThan(short * 1.3);
    expect(draftEstimate(test, ['P1', 'P2', 'P3', 'P4'], options).calls).toMatchObject({ fewest: 12, most: 64 });
  });

  it('is smaller for one passage, and for a passage the author has fixed', () => {
    const one = draftEstimate(test, ['P1'], options);
    const four = draftEstimate(test, ['P1', 'P2', 'P3', 'P4'], options);
    expect(one.usd!.high).toBeCloseTo(four.usd!.high / 4, 6);
    expect(one.seconds!.high).toBeLessThan(four.seconds!.high);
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
    expect(draftEstimate(test, ['P1'], { ...options, checkModel: 'unpriced', price: (m, u) => (m === 'unpriced' ? undefined : sonnet(m, u)) }).usd).toBeUndefined();
    const other = draftEstimate(test, ['P1'], { ...options, model: 'gemini-3.8-flash' });
    expect(other.seconds).toBeUndefined();
    expect(other.usd).toBeDefined();
  });
});

describe('the suggested wording call in the counts and the estimate (t/4030)', () => {
  afterEach(() => { draftWording.inApp = false; });
  const fixed = { ...test, parts: [part('P1', true)] } as unknown as DraftTest;
  const figures = (t: DraftTest) => ({
    counts: draftCallCounts(t, ['P1'], 3).most,
    further: draftFurtherCounts(3).most,
    relist: draftRelistCounts(3).most,
    estimate: draftEstimate(t, ['P1'], options),
  });

  it('is in neither while the switch is off, and one more call a part when it is on', () => {
    expect(draftWording.inApp).toBe(false);
    const off = figures(test);
    draftWording.inApp = true;
    const on = figures(test);
    expect([on.counts - off.counts, on.further - off.further, on.relist - off.relist]).toEqual([1, 1, 1]);
    expect(on.estimate.calls.most).toBe(off.estimate.calls.most + 1);
    expect(on.estimate.usd!.high - off.estimate.usd!.high).toBeCloseTo((Math.ceil(1_600 / 3.2) + 3_500) * 2e-6 * 1.15 + 3_000 * 10e-6 * 1.15, 6);
    expect(on.estimate.usd!.low).toBe(off.estimate.usd!.low);
    expect(on.estimate.seconds!.high).toBeCloseTo(off.estimate.seconds!.high + 18 * 1.15, 6);
  });

  it('is never counted for a part the author has fixed, which has no changes to word', () => {
    const off = figures(fixed);
    draftWording.inApp = true;
    expect(figures(fixed).counts).toBe(off.counts);
    expect(figures(fixed).estimate.usd!.high).toBe(off.estimate.usd!.high);
  });
});
