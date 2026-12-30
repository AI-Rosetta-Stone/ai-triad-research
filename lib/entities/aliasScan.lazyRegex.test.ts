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
