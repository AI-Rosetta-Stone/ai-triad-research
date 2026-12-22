// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2758: the neutral wording and its helpers (Design, docs/ux/topic-copy-sort.md section 3), tested at two to five camps and outside that range.

import { describe, expect, it } from 'vitest';
import { allOf, listOf, neutralCopy, numberWord } from './neutralCopy.js';

const labels = (n: number): string[] => ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta', 'Eta'].slice(0, n);
const input = (n: number) => ({ name: 'Tidal Power', summary: 'Who builds tidal arrays, and how fast.', campLabels: labels(n) });

describe('helpers', () => {
  it('numberWord: words for two to five, digits outside, capital on request', () => {
    expect([1, 2, 3, 4, 5, 6, 0].map((n) => numberWord(n))).toEqual(['1', 'two', 'three', 'four', 'five', '6', '0']);
    expect(numberWord(3, { capital: true })).toBe('Three');
    expect(numberWord(7, { capital: true })).toBe('7');
  });
  it('allOf: both for two, all <word> after, digits outside the range', () => {
    expect([2, 3, 5, 7].map(allOf)).toEqual(['both', 'all three', 'all five', 'all 7']);
  });
  it('listOf: A, A and B, A, B and C', () => {
    expect(listOf([])).toBe('');
    expect(listOf(['A'])).toBe('A');
    expect(listOf(['A', 'B'])).toBe('A and B');
    expect(listOf(['A', 'B', 'C'])).toBe('A, B and C');
    expect(listOf(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, D and E');
  });
});

describe('neutralCopy', () => {
  for (const n of [2, 3, 4, 5]) {
    it(`reads right for ${n} camps`, () => {
      const c = neutralCopy(input(n));
      expect(c.heroTitle).toBe('Tidal Power');
      expect(c.heroBody).toBe('Who builds tidal arrays, and how fast.');
      expect(c.steps.map((s) => s.title)).toEqual(['Ask', 'Compare', 'Explore']);
      expect(c.steps[1].text).toBe(`${numberWord(n, { capital: true })} perspectives answer it: ${listOf(labels(n))}.`);
      expect(c.starters[2]).toBe(`What do ${allOf(n)} perspectives on Tidal Power accept?`);
      expect(c.debateTitle).toBe(`Argue it out across ${numberWord(n)} perspectives`);
      expect(c.debateBody).toBe(n === 2 ? 'Debates use both perspectives by default.' : `Debates use all ${numberWord(n)} perspectives by default.`);
      expect(c.llmsCampsLine).toBe(`Perspectives: ${listOf(labels(n))}`);
    });
  }
  it('uses digits outside two to five camps', () => {
    const c = neutralCopy(input(7));
    expect(c.steps[1].text.startsWith('7 perspectives answer it:')).toBe(true);
    expect(c.debateTitle).toBe('Argue it out across 7 perspectives');
  });
  it('names the topic in every starter and never invents a claim, a question or a camp', () => {
    const c = neutralCopy(input(3));
    for (const s of c.starters) expect(s).toContain('Tidal Power');
    expect(JSON.stringify(c)).not.toMatch(/\b(yet|coming soon)\b/i);
  });
});
