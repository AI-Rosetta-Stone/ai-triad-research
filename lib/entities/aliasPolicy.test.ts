// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import fixtures from './aliasPolicyFixtures.json' with { type: 'json' };
import { ALIAS_POLICY, matchMode, type AliasPolicy } from './aliasPolicy.js';
import { buildAliasMatchers, resolveOverlaps, scanAliases, scanCandidates, type AliasSource } from './aliasScan.js';

const policy = (p: Partial<AliasPolicy>): AliasPolicy => ({ version: 1, commonWords: [], exactCase: [], stop: [], ...p });

describe('matchMode (t/1411)', () => {
  it('a single-token surface whose lowercase is a common word is exact-case', () => {
    for (const s of ['Capital', 'Nature', 'AIMS', 'Windows', 'RAISE', 'BIRD']) expect(matchMode(s), s).toBe('exact_case');
  });

  it('a multi-token or ordinary surface stays insensitive, even when it contains a common word', () => {
    expect(matchMode("Marx's Capital")).toBe('insensitive');
    expect(matchMode('Nature journal')).toBe('insensitive');
    expect(matchMode('Pentagon')).toBe('insensitive');
  });

  it('exactCase lists a surface regardless of commonWords; stop wins over both; blank is stop', () => {
    expect(matchMode('GPT')).toBe('exact_case');
    expect(matchMode('Scale AI')).toBe('exact_case');
    expect(matchMode('Foo', policy({ exactCase: ['Foo'], stop: ['Foo'] }))).toBe('stop');
    expect(matchMode('  ')).toBe('stop');
  });

  it('compares NFC forms', () => {
    expect(matchMode('Cafe\u0301', policy({ exactCase: ['Caf\u00e9'] }))).toBe('exact_case');
  });

  it('the shipped policy is well formed: lowercase commonWords, no duplicates', () => {
    expect(ALIAS_POLICY.version).toBeGreaterThanOrEqual(1);
    expect(ALIAS_POLICY.commonWords.every((w) => w === w.toLowerCase() && !/\s/.test(w))).toBe(true);
    expect(new Set(ALIAS_POLICY.commonWords).size).toBe(ALIAS_POLICY.commonWords.length);
    expect(new Set(ALIAS_POLICY.exactCase).size).toBe(ALIAS_POLICY.exactCase.length);
  });
});

describe('scanAliases: the cross-runtime fixtures (aliasPolicyFixtures.json)', () => {
  for (const c of fixtures.cases) {
    it(c.name, () => {
      const matchers = buildAliasMatchers(c.entities as AliasSource[]);
      const hits = scanAliases(c.text, matchers).map((h) => ({ ref: h.ref, quote: h.quote }));
      expect(hits).toEqual(c.quotes);
    });
  }
});

describe('scanAliases: mechanics', () => {
  const ent = (id: string, name: string, aliases: string[] = [], status = 'approved'): AliasSource => ({ id, name, aliases, status });

  it('offsets and lengths index the NFC text; the quote keeps the written case', () => {
    const text = 'See the PENTAGON now';
    const [h] = scanAliases(text, buildAliasMatchers([ent('e', 'Pentagon')]));
    expect(text.substr(h.offset, h.length)).toBe('PENTAGON');
    expect(h.quote).toBe('PENTAGON');
  });

  it('needs a word boundary on both sides', () => {
    const m = buildAliasMatchers([ent('e', 'AI')]);
    expect(scanAliases('said AI; maintain; AIMS; AI.', m).map((h) => h.offset)).toEqual([5, 25]);
  });

  it('null aliases and a blank surface are tolerated; a stop surface gets no matcher', () => {
    const m = buildAliasMatchers([{ id: 'e', name: 'X', aliases: null, status: 'approved' }, ent('f', 'Y', ['']), ent('g', 'Z', [], 'approved')], { policy: policy({ stop: ['Z'] }) });
    expect(m.map((x) => x.surface)).toEqual(['X', 'Y']);
  });

  it('overlap resolution: length desc, offset asc, ref asc; kept hits come back in offset order', () => {
    const hits = [
      { ref: 'b', offset: 0, length: 3, quote: 'abc', surface: 'abc' },
      { ref: 'a', offset: 0, length: 3, quote: 'abc', surface: 'abc' },
      { ref: 'c', offset: 2, length: 5, quote: 'cdefg', surface: 'cdefg' },
      { ref: 'd', offset: 10, length: 1, quote: 'x', surface: 'x' },
    ];
    expect(resolveOverlaps(hits).map((h) => h.ref)).toEqual(['c', 'd']);
    expect(resolveOverlaps(hits.slice(0, 2)).map((h) => h.ref)).toEqual(['a']);
  });

  it('scanCandidates returns every match before overlap resolution', () => {
    const m = buildAliasMatchers([ent('e1', 'GPT-4'), ent('e2', 'GPT', [], 'approved')]);
    expect(scanCandidates('GPT-4', m).length).toBe(2);
    expect(scanAliases('GPT-4', m)).toHaveLength(1);
  });
});
