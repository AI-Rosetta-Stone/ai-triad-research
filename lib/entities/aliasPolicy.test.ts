// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import fixtures from './aliasPolicyFixtures.json' with { type: 'json' };
import { ALIAS_POLICY, hasRequiredContext, MASK_CHAR, maskText, matchMode, type AliasPolicy } from './aliasPolicy.js';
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

  it('acronyms that are also ordinary words are exact-case (t/3037)', () => {
    for (const s of ['FAIR', 'SCoRe', 'MASK', 'EVOLVE', 'APPS', 'MATH', 'STaR', 'TRIP', 'STAMP', 'HELM', 'Copilot']) expect(matchMode(s), s).toBe('exact_case');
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

  it('adjacent hits (one starts exactly where the other ends) do not overlap and are both kept, in either order of length (Quality t/1920)', () => {
    const hit = (ref: string, offset: number, length: number) => ({ ref, offset, length, quote: 'x'.repeat(length), surface: 'x' });
    // the longer hit is kept first; the shorter one starts at its end
    expect(resolveOverlaps([hit('long', 0, 3), hit('short', 3, 2)]).map((h) => h.ref)).toEqual(['long', 'short']);
    // the longer hit is kept first; the shorter one ends where it starts
    expect(resolveOverlaps([hit('long', 2, 3), hit('short', 0, 2)]).map((h) => h.ref)).toEqual(['short', 'long']);
    // one character of real overlap still loses the shorter hit
    expect(resolveOverlaps([hit('long', 0, 3), hit('short', 2, 2)]).map((h) => h.ref)).toEqual(['long']);
  });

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

describe('scanAliases: pins for the leading boundary, regex escaping, adjacency and the default status (Quality p/40#103)', () => {
  const only = (name: string, text: string) => scanAliases(text, buildAliasMatchers([{ id: 'e', name, aliases: [], status: 'approved' }])).map((h) => h.quote);

  it('needs a word boundary BEFORE the surface, not only after, and not ASCII-only', () => {
    expect(only('Anthropic', 'a Nonanthropic idea')).toEqual([]);
    expect(only('Anthropic', 'the _Anthropic lab')).toEqual([]);
    expect(only('Anthropic', 'the Anthropic lab')).toEqual(['Anthropic']);
    expect(only('Anthropic', 'über-Anthropic')).toEqual(['Anthropic']); // a hyphen is a boundary
    expect(only('Anthropic', 'éAnthropic')).toEqual([]); // a non-ASCII letter before is a word character
    expect(only('Pentagon', 'the Superpentagon plan')).toEqual([]);
  });

  it('a short surface inside a longer word is not a hit (AI in MAIN)', () => {
    expect(only('AI', 'The MAIN road, and PAIN.')).toEqual([]);
    expect(only('AI', 'The AI road')).toEqual(['AI']);
  });

  it('matches a surface with regex metacharacters literally', () => {
    expect(only('A.I', 'we met aXi and A.I today')).toEqual(['A.I']);
    expect(only('C++', 'we use C++ daily')).toEqual(['C++']);
    expect(only('Foo (Labs)', 'the Foo (Labs) team and Foo Labs')).toEqual(['Foo (Labs)']);
  });

  it('keeps two hits that touch (end === next start): only a real overlap drops one', () => {
    const hits = [
      { ref: 'a', offset: 0, length: 3, quote: 'C++', surface: 'C++' },
      { ref: 'b', offset: 3, length: 4, quote: '.NET', surface: '.NET' },
    ];
    expect(resolveOverlaps(hits).map((h) => h.ref)).toEqual(['a', 'b']);
    expect(resolveOverlaps([hits[0], { ...hits[1], offset: 2 }])).toHaveLength(1);
  });

  it("the default status is 'approved' only: proposed, absent and unknown statuses get no matcher", () => {
    expect(buildAliasMatchers([{ id: 'e', name: 'Zed', status: 'proposed' }])).toHaveLength(0);
    expect(buildAliasMatchers([{ id: 'e', name: 'Zed' }])).toHaveLength(0);
    expect(buildAliasMatchers([{ id: 'e', name: 'Zed', status: 'approved' }])).toHaveLength(1);
    expect(buildAliasMatchers([{ id: 'e', name: 'Zed', status: 'proposed' }], { statuses: ['proposed'] })).toHaveLength(1);
  });
});

describe('maskText and hasRequiredContext (t/1721)', () => {
  it('blanks every node id and situation id, keeping the length and everything else', () => {
    const ids = ['saf-beliefs-039', 'ACC-desires-001', 'skp-intentions-12345', 'cc-beliefs-007', 'sit-003'];
    const t = `a ${ids.join(', ')} b`;
    const m = maskText(t);
    expect(m.length).toBe(t.length);
    expect(m.split(MASK_CHAR).length - 1).toBe(ids.join('').length); // exactly the id characters, one mask char each
    expect(m.replace(new RegExp(MASK_CHAR, 'g'), '')).toBe('a , , , ,  b');
  });

  it('leaves text that is not an id: a missing number, a too-short number, glued letters, other pov prefixes', () => {
    for (const t of ['saf-beliefs', 'saf-beliefs-39', 'xsaf-beliefs-039', 'saf-beliefs-039x', 'sit-03', 'pol-desires-001', 'safe-beliefs-039']) expect(maskText(t), t).toBe(t);
  });

  it('is the identity for a policy without maskPatterns', () => {
    expect(maskText('saf-beliefs-039', policy({}))).toBe('saf-beliefs-039');
    expect(maskText('saf-beliefs-039', policy({ maskPatterns: [] }))).toBe('saf-beliefs-039');
  });

  it('needsContext: a surface with a rule needs a word within the window on either side; others need nothing', () => {
    const pol = policy({ needsContext: [{ surface: 'C4', window: 10, words: ['dataset'] }] });
    const at = (t: string): boolean => hasRequiredContext('C4', t.toLowerCase(), t.indexOf('C4'), 2, pol);
    expect(at('the DATASET C4')).toBe(true); // before, any case
    expect(at('C4 dataset')).toBe(true); // after
    expect(at('C4 and a dataset')).toBe(false); // the word ends outside the window
    expect(at('C4 only')).toBe(false);
    expect(hasRequiredContext('Other', 'other only', 0, 5, pol)).toBe(true);
  });

  it('the window counts from the edge of the hit: a word that starts exactly at the window edge counts, one character less does not', () => {
    const at = (window: number, t: string, offset: number): boolean => hasRequiredContext('C4', t, offset, 2, policy({ needsContext: [{ surface: 'C4', window, words: ['dataset'] }] }));
    expect(at(7, 'datasetC4', 7)).toBe(true);
    expect(at(6, 'datasetC4', 7)).toBe(false);
    expect(at(7, 'C4dataset', 0)).toBe(true);
    expect(at(6, 'C4dataset', 0)).toBe(false);
  });

  describe('the shipped C4 rule, through the real policy', () => {
    const c4 = buildAliasMatchers([{ id: 'ent-411', name: 'C4', aliases: [], status: 'approved' }]);
    const WORDS = ['dataset', 'corpus', 'corpora', 'crawl', 'pretraining', 'pre-training', 'training data', 'the pile', 'refinedweb', 'dolma', 'openwebtext', 'colossal', 'token', 'web'];

    it('has exactly this window and these context words (changing the list is a deliberate edit of this test)', () => {
      expect(ALIAS_POLICY.needsContext?.filter((r) => r.surface === 'C4')).toEqual([{ surface: 'C4', window: 100, words: WORDS }]);
      expect(ALIAS_POLICY.needsContext?.filter((r) => r.surface !== 'C4')).toEqual([
        { surface: 'Capital', window: 100, words: ['marx', 'das kapital'] },
        { surface: 'Nature', window: 60, words: ['journal', 'published', 'study', 'doi', 'pp.', 'nature communications', 'nature machine', 'in nature in'] },
      ]);
    });

    it.each(WORDS)('the context word "%s" next to C4 keeps the hit', (word) => {
      expect(scanAliases(`C4 ${word}`, c4)).toHaveLength(1);
      expect(scanAliases(`${word.toUpperCase()} C4`, c4)).toHaveLength(1);
    });

    it('a claim id with no context word has no hit', () => {
      expect(scanAliases('Supported by C4 (argument from consequences)', c4)).toHaveLength(0);
    });

    it('the 100-character window: a word ending exactly at the window edge counts, one character further does not (before and after)', () => {
      const pad = (n: number): string => '.'.repeat(n);
      expect(scanAliases(`dataset${pad(93)}C4`, c4)).toHaveLength(1);
      expect(scanAliases(`dataset${pad(94)}C4`, c4)).toHaveLength(0);
      expect(scanAliases(`C4${pad(93)}dataset`, c4)).toHaveLength(1);
      expect(scanAliases(`C4${pad(94)}dataset`, c4)).toHaveLength(0);
    });
  });

  it('situation ids are masked only as whole tokens: visit-123 and sit-12 are prose, sit-003 is an id (Quality p/40#160)', () => {
    for (const t of ['visit-123', 'revisit-0042', 'sit-12', 'sit-', 'sit-003x', 'xsit-003']) expect(maskText(t), t).toBe(t);
    expect(maskText('sit-003')).toBe(MASK_CHAR.repeat(7));
    expect(maskText('(sit-003)')).toBe('(' + MASK_CHAR.repeat(7) + ')');
    expect(maskText('see sit-0042.')).toBe('see ' + MASK_CHAR.repeat(8) + '.');
  });

  it('a masked span is not a letter: an entity whose name is one letter never matches inside a masked id, and the mask char is not a word character', () => {
    const a = buildAliasMatchers([{ id: 'ent-a', name: 'A', status: 'approved' }, { id: 'ent-s', name: 'S', status: 'approved' }]);
    expect(scanAliases('sit-003 and saf-beliefs-039 and acc-desires-001', a)).toHaveLength(0);
    // a mask character that was a letter would turn a masked id into a run of that letter: 'SSSSSSS' would then match the entity S
    const caps = buildAliasMatchers([{ id: 'ent-c', name: 'SSSSSSS', status: 'approved' }, { id: 'ent-d', name: 'SSSSSSSS', status: 'approved' }]);
    expect(scanAliases('sit-003 and SIT-003 and saf-beliefs-039', caps)).toHaveLength(0);
    // the mask is not whitespace either: a two-token surface cannot match across a masked id
    const two = buildAliasMatchers([{ id: 'ent-t', name: 'Foo Bar', status: 'approved' }]);
    expect(scanAliases('Foo sit-003 Bar', two)).toHaveLength(0);
    expect(scanAliases('Foo Bar', two)).toHaveLength(1);
  });

  it('the mask character is neither a letter, a digit, an underscore nor whitespace (the shape every boundary and token rule depends on)', () => {
    expect(MASK_CHAR).toHaveLength(1);
    expect(MASK_CHAR).not.toMatch(/[\p{L}\p{N}_]/u);
    expect(MASK_CHAR).not.toMatch(/[\t\n\v\f\r \u00a0]/);
  });

  it('needsContext is matched on the surface as registered: NFC-equivalent spellings and only the exact case share the rule', () => {
    const pol = policy({ exactCase: ['Café'], needsContext: [{ surface: 'Café', window: 20, words: ['dataset'] }] });
    const decomposed = 'Café'; // NFC-equivalent to Café
    const text = 'Café and dataset';
    // a registry surface spelled decomposed still gets the rule written with the composed spelling
    const m = buildAliasMatchers([{ id: 'e', name: decomposed, status: 'approved' }], { policy: pol });
    expect(m).toHaveLength(1);
    expect(scanAliases('Café alone', m, pol)).toHaveLength(0);
    expect(scanAliases(text, m, pol)).toHaveLength(1);
    // a different case is a different surface: no rule, so no context needed
    const other = buildAliasMatchers([{ id: 'f', name: 'café', status: 'approved' }], { policy: pol });
    expect(scanAliases('café alone', other, pol)).toHaveLength(1);
  });

  it('the shipped policy: C4 and SAF are exact-case and the policy masks ids', () => {
    expect(matchMode('C4')).toBe('exact_case');
    expect(matchMode('SAF')).toBe('exact_case');
    expect(ALIAS_POLICY.maskPatterns?.length).toBe(3);
  });
});
