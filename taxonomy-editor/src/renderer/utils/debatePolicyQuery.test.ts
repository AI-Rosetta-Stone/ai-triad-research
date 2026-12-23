// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2892: the desktop debaters' policy list is ranked against the debate topic, as the engine does; and every desktop `formatTaxonomyContext` caller of a debate passes it.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { debatePolicyQuery } from './debatePolicyQuery';

describe('debatePolicyQuery (t/2892)', () => {
  it('joins the topic, title, description and background, and drops URLs', () => {
    const q = debatePolicyQuery({ topic: { original: 'o', refined: null, final: 'Should labs self-regulate? https://example.org/paper', title: 'Lab rules', description: 'Binding rules for labs', background: 'Context text' } } as never);
    expect(q).toContain('Should labs self-regulate?');
    expect(q).toContain('Lab rules');
    expect(q).toContain('Binding rules for labs');
    expect(q).toContain('Context text');
    expect(q).not.toMatch(/https?:/);
  });

  it('leaves out absent parts', () => {
    expect(debatePolicyQuery({ topic: { original: 'o', refined: null, final: 'Only the topic' } } as never)).toBe('Only the topic');
  });

  it('no debate, no query: the fixed list stays', () => {
    expect(debatePolicyQuery(null)).toBeUndefined();
    expect(debatePolicyQuery(undefined)).toBeUndefined();
  });
});

describe('the debate callers of formatTaxonomyContext pass the policy query (t/2892)', () => {
  const src = (rel: string) => readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
  it.each([
    ['hooks/useDebateStore/slices/clarificationSlice.ts', 1],
    ['hooks/useDebateStore/slices/debateLoopTurn.ts', 1],
    ['hooks/useDebateStore/slices/debatePhaseSlice.ts', 2],
    ['utils/promptPreview.ts', 1],
  ])('%s passes policyQuery at each of its %i call(s)', (rel, n) => {
    const calls = src(rel).match(/formatTaxonomyContext\([^;]*;/g) ?? [];
    expect(calls).toHaveLength(n);
    // t/2895: the turn call sites take both options from desktopPolicyOptions, which builds the query with debatePolicyQuery (desktopPolicyRank.test.ts).
    for (const c of calls) expect(c).toMatch(/policyQuery:\s*debatePolicyQuery\(|await desktopPolicyOptions\(/);
  });
});
