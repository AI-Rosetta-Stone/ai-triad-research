// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { findGlossaryMatches } from './glossaryMatcher.js';
import type { DebateGlossaryEntry } from './debateGlossary.js';

const entry = (term: string, over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id: 'g-' + term.toLowerCase().replace(/[^a-z0-9]+/g, '-'), term, aliases: [], kind: 'text',
  definition: 'A definition.', origin: 'ai', source_turns: [1], updated_at: '2026-12-07T00:00:00.000Z', ...over,
});
const slices = (text: string, entries: DebateGlossaryEntry[]) =>
  findGlossaryMatches(text, entries).map(m => [text.slice(m.start, m.end), m.entryId]);

describe('findGlossaryMatches', () => {
  it('finds every occurrence, case-insensitively, with offsets into the original text', () => {
    const text = 'The Merged Design helps. We accept the merged design. MERGED DESIGN!';
    const r = findGlossaryMatches(text, [entry('the merged design', { aliases: ['merged design'] })]);
    expect(r.map(m => text.slice(m.start, m.end))).toEqual(['The Merged Design', 'the merged design', 'MERGED DESIGN']);
  });

  it('respects word boundaries', () => {
    expect(slices('redesigned, designer, design', [entry('design')])).toEqual([['design', 'g-design']]);
    expect(slices('a_design b-design', [entry('design')])).toEqual([['design', 'g-design']]);
  });

  it('longest match first, no overlaps', () => {
    const r = slices('the merged design and the design', [entry('design'), entry('the merged design')]);
    expect(r).toEqual([['the merged design', 'g-the-merged-design'], ['design', 'g-design']]);
  });

  it('matches aliases and reports the owning entry', () => {
    expect(slices('The floor payments start. Floor payment too.', [entry('floor payments', { aliases: ['floor payment'] })]))
      .toEqual([['floor payments', 'g-floor-payments'], ['Floor payment', 'g-floor-payments']]);
  });

  it('a term that starts or ends with a non-word character needs no boundary there', () => {
    expect(slices('We use C++ and C++, not C.', [entry('C++')]).length).toBe(2);
  });

  it('suppressed entries never match; an empty term never matches', () => {
    expect(findGlossaryMatches('merged design', [entry('merged design', { origin: 'admin', suppressed: true })])).toEqual([]);
    expect(findGlossaryMatches('anything', [entry('   ')])).toEqual([]);
  });

  it('empty or odd input gives []', () => {
    expect(findGlossaryMatches('', [entry('x')])).toEqual([]);
    expect(findGlossaryMatches('x', [])).toEqual([]);
    expect(findGlossaryMatches(undefined as unknown as string, [entry('x')])).toEqual([]);
  });

  it('matches non-ASCII terms and does not shift offsets when a character changes length when lower-cased', () => {
    const text = 'İstanbul is a Café. The CAFÉ opens.';
    const r = findGlossaryMatches(text, [entry('café')]);
    expect(r.map(m => text.slice(m.start, m.end))).toEqual(['Café', 'CAFÉ']);
  });

  describe('ties (condition 3)', () => {
    it('admin beats generated for the same surface form', () => {
      const r = findGlossaryMatches('the merged design', [
        entry('merged design', { id: 'g-a', origin: 'ai' }),
        entry('Merged Design', { id: 'g-z', origin: 'admin' }),
      ]);
      expect(r.map(m => m.entryId)).toEqual(['g-z']);
    });
    it('then the longer term wins', () => {
      const r = findGlossaryMatches('the design', [
        entry('design', { id: 'g-short' }),
        entry('the design team', { id: 'g-long', aliases: ['design'] }),
      ]);
      expect(r.map(m => m.entryId)).toEqual(['g-long']);
    });
    it('then the first id wins, whatever the input order', () => {
      const a = entry('floor', { id: 'g-a', aliases: ['payments'] });
      const b = entry('pay', { id: 'g-b', aliases: ['payments'] });
      expect(findGlossaryMatches('payments', [a, b])[0].entryId).toBe(findGlossaryMatches('payments', [b, a])[0].entryId);
      const c = entry('same term', { id: 'g-c', aliases: ['x1'] });
      const d = entry('same term', { id: 'g-b2', aliases: ['x1'] });
      expect(findGlossaryMatches('same term', [c, d])[0].entryId).toBe('g-b2');
    });
  });

  describe('no user text is compiled into a regular expression (condition 3)', () => {
    const nasty = ['a.*b(c', '[x]', '(a+)+$', '^start', 'end$', 'a|b', '\\d+', '(?<n>x)', '$&', '{1,}', '*', '?'];
    it.each(nasty)('treats %j as a literal', term => {
      const text = `before ${term} after`;
      const r = findGlossaryMatches(text, [entry(term, { id: 'g-nasty' })]);
      expect(r.length).toBeGreaterThanOrEqual(1);
      expect(text.slice(r[0].start, r[0].end).toLowerCase()).toBe(term.toLowerCase());
    });
    it('metacharacters do not act as wildcards', () => {
      expect(findGlossaryMatches('axxb and a-b', [entry('a.b')])).toEqual([]);
      expect(findGlossaryMatches('aaa', [entry('(a+)+$')])).toEqual([]);
    });
  });

  describe('bounded time (condition 3)', () => {
    it('52k characters at 200 entries with aliases and a pathological repeat, in under 2 seconds', () => {
      const words = ['merged', 'design', 'floor', 'payment', 'custodian', 'record', 'reversion', 'fiduciary', 'collective', 'test'];
      const parts: string[] = [];
      let seed = 7;
      while (parts.join(' ').length < 52_000) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        parts.push(words[seed % words.length]);
      }
      const text = parts.join(' ') + ' ' + 'a'.repeat(2000);
      const entries: DebateGlossaryEntry[] = Array.from({ length: 200 }, (_, i) =>
        entry(`${words[i % 10]} ${words[(i * 3) % 10]} ${i}`, {
          id: `g-e${i}`,
          aliases: [words[i % 10], `${words[i % 10]} ${i}`, 'a'.repeat(40 + (i % 5)), `(${words[i % 10]}+)+$ ${i}`],
        }));
      const t0 = performance.now();
      const r = findGlossaryMatches(text, entries);
      const ms = performance.now() - t0;
      expect(ms).toBeLessThan(2000);
      expect(r.length).toBeGreaterThan(0);
      for (let i = 1; i < r.length; i++) expect(r[i].start).toBeGreaterThanOrEqual(r[i - 1].end);
    });
  });

  const DEBATE = 'C:/Users/jsnov/repos/ai-triad-data/debates/debate-b6fd58f0-638d-4bc6-9004-644d8ab5accd.json';
  describe.skipIf(!existsSync(DEBATE))('on the b6fd58f0 transcript (local data only)', () => {
    it('finds "merged design" in turns 30, 35, the synthesis (5) and the closing system entry', () => {
      const d = JSON.parse(readFileSync(DEBATE, 'utf8')) as { transcript: { content: string }[] };
      const g = [entry('the merged design', { aliases: ['merged design'] })];
      const counts = d.transcript.map(e => findGlossaryMatches(e.content, g).length);
      expect([30, 35, 37, 38].map(i => counts[i])).toEqual([1, 1, 5, 1]);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(8);
    });
  });
});
