// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3725: a matcher's pattern is built when first read, not when the matcher is made.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildAliasMatchers, makeAliasMatcher, scanAliases } from './aliasScan.js';

/** Counts the patterns built for the test's surfaces. */
function countBuilds(): () => number {
  const Real = RegExp;
  let built = 0;
  vi.stubGlobal('RegExp', new Proxy(Real, {
    construct(target, args: [string, string?]) {
      if (/open|anthropic|mistral/.test(String(args[0]))) built++;
      return new target(...args);
    },
  }));
  return () => built;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('makeAliasMatcher', () => {
  it('builds no pattern until one is read, then builds it once', () => {
    const builds = countBuilds();
    const m = makeAliasMatcher('ent-1', 'Open Phil', 'insensitive')!;
    expect(builds()).toBe(0);
    const first = m.regex;
    expect(m.regex).toBe(first);
    expect(builds()).toBe(1);
    expect(first.flags).toBe('gu');
  });

  it('scans as before, building only the matchers it runs', () => {
    const builds = countBuilds();
    const matchers = buildAliasMatchers([
      { id: 'ent-1', name: 'Anthropic', status: 'approved' },
      { id: 'ent-2', name: 'Mistral', status: 'approved' },
    ]);
    expect(builds()).toBe(0);
    const only = matchers.filter((m) => m.ref === 'ent-1');
    expect(scanAliases('Anthropic and Anthropic.', only).map((h) => h.offset)).toEqual([0, 14]);
    expect(builds()).toBe(1);
  });
});

describe('scanCandidates word filter', () => {
  const entity = (name: string, exact = false) => ({ id: 'ent-1', name, status: 'approved', exact_case_aliases: exact ? [name] : [] });
  const offsets = (text: string, name: string, exact = false) => scanAliases(text, buildAliasMatchers([entity(name, exact)])).map((h) => h.offset);

  it('neither runs nor builds a pattern whose words are not all in the text', () => {
    const builds = countBuilds();
    const matchers = buildAliasMatchers([entity('Anthropic'), { id: 'ent-2', name: 'Mistral Anthropic', status: 'approved' }]);
    expect(scanAliases('Anthropic said so.', matchers).map((h) => h.ref)).toEqual(['ent-1']);
    expect(builds()).toBe(1);
  });

  it.each(['\u00a0', '\u2003', '\n\n', '\t', '\u0085', '\ufeff'])('keeps the match across whitespace %j, as the pattern does', (space) => {
    // the odd character in the text, then inside the registered name itself
    for (const [text, name] of [[`see Future${space}of Life`, 'Future of Life'], ['see Future of Life', `Future${space}of Life`]]) {
      const pattern = makeAliasMatcher('ent-1', name, 'insensitive')!.regex;
      expect(offsets(text, name)).toEqual([...text.toLowerCase().matchAll(pattern)].map((m) => m.index));
    }
  });

  it('filters in the case and normal form the pattern uses', () => {
    expect(offsets('the ANTHROPIC paper', 'Anthropic')).toEqual([4]);
    expect(offsets('the Cafe\u0301 group', 'CAF\u00c9')).toEqual([4]);
    expect(offsets('we SAW it', 'SAW', true)).toEqual([3]);
    expect(offsets('we saw it', 'SAW', true)).toEqual([]);
  });
});
