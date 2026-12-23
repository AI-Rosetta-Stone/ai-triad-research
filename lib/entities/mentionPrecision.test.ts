// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { ALIAS_POLICY } from './aliasPolicy.js';
import { NO_POLICY, mentionKey, precisionOf, rescan, sample, wilson } from './mentionPrecision.js';

describe('sample', () => {
  const items = Array.from({ length: 50 }, (_, i) => i);
  it('is seeded, without replacement, in source order', () => {
    const a = sample(items, 10, 7);
    expect(a).toEqual(sample(items, 10, 7));
    expect(new Set(a).size).toBe(10);
    expect([...a].sort((x, y) => x - y)).toEqual(a);
    expect(sample(items, 10, 8)).not.toEqual(a);
  });
  it('returns everything when n is larger than the population', () => {
    expect(sample([1, 2, 3], 10, 1)).toEqual([1, 2, 3]);
  });
});

describe('wilson', () => {
  it('matches a known value: 90 of 100 at z 1.645 has a lower bound near 0.8396 (by hand: centre 0.8895, half-width 0.0498)', () => {
    const w = wilson(90, 100);
    expect(w.point).toBeCloseTo(0.9);
    expect(w.lower).toBeCloseTo(0.8396, 3);
    expect(w.upper).toBeLessThanOrEqual(1);
  });
  it('handles the edges', () => {
    expect(wilson(0, 0)).toEqual({ lower: 0, upper: 1, point: 0 });
    expect(wilson(10, 10).upper).toBe(1);
    expect(wilson(0, 10).lower).toBe(0);
  });
});

describe('precisionOf', () => {
  it('counts true labels and compares the Wilson lower bound with the target', () => {
    const keys = Array.from({ length: 200 }, (_, i) => `k${i}`);
    const labels = Object.fromEntries(keys.map((k, i) => [k, i >= 12]));
    const r = precisionOf(keys, labels);
    expect(r).toMatchObject({ n: 200, correct: 188, target: 0.9 });
    expect(r.precision).toBeCloseTo(0.94);
    expect(r.meetsTarget).toBe(r.wilsonLower >= 0.9);
  });
  it('refuses a missing label', () => {
    expect(() => precisionOf(['a', 'b'], { a: true })).toThrow(/no label/);
  });
});

describe('rescan: before and after the policy on a fixture corpus', () => {
  const entities = [
    { id: 'e-cap', name: 'Capital', aliases: [], status: 'approved' },
    { id: 'e-nat', name: 'Nature', aliases: ['Nature journal'], status: 'approved' },
    { id: 'e-doj', name: 'Pentagon', aliases: [], status: 'approved' },
  ];
  const containers = { b: 'The nature of capital, said Marx. A study published in Nature said the Pentagon agreed.', a: 'Capital again, wrote Marx, with more capital and nature, the journal said.' };

  it('with no policy every ordinary word matches; with the shipped policy only the proper spellings do', () => {
    const before = rescan(containers, entities, NO_POLICY);
    const after = rescan(containers, entities, ALIAS_POLICY);
    expect(before).toHaveLength(7);
    expect(before.map((m) => m.quote).sort()).toEqual(['Capital', 'Nature', 'Pentagon', 'capital', 'capital', 'nature', 'nature']);
    expect(after.map((m) => m.quote)).toEqual(['Capital', 'Nature', 'Pentagon']);
    expect(after.every((m) => containers[m.cid as 'a' | 'b'].substr(m.offset, m.length) === m.quote)).toBe(true);
  });

  it('is container-ordered and a label key identifies one mention', () => {
    const rows = rescan(containers, entities, ALIAS_POLICY);
    expect(rows.map((r) => r.cid)).toEqual(['a', 'b', 'b']);
    expect(new Set(rows.map(mentionKey)).size).toBe(rows.length);
  });
});
