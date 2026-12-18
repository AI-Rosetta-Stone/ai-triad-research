// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2576 (TL ruling c): claim specificity (Rule 9) is not asked of a first or second turn; every other rule, and Rule 9 from round 3 on, are unchanged.
import { describe, it, expect } from 'vitest';
import { validateDraftStage } from './turnValidator.js';
import { POVER_INFO } from './poverInfo.js';

const base = (over: Record<string, unknown> = {}) => ({
  statement: 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.',
  meta: { my_claims: [] as { claim: string }[] } as never,
  phase: 'argumentation' as const,
  priorTurns: [],
  speaker: 'accelerationist' as const,
  soul: POVER_INFO.accelerationist,
  ...over,
}) as Parameters<typeof validateDraftStage>[0];

const claimErrors = (r: ReturnType<typeof validateDraftStage>) => r.errorHints.filter(h => /my_claims/.test(h));
const claimWarnings = (r: ReturnType<typeof validateDraftStage>) => r.repairHints.filter(h => /my_claims/.test(h));

describe('claim specificity by round band (t/2576)', () => {
  it('skipped (rounds 1 and 2): no claims is no error and no hint, and the rule leaves no detail', () => {
    const r = validateDraftStage(base({ round: 3, skipClaimSpecificity: true }));
    expect(claimErrors(r)).toEqual([]);
    expect(claimWarnings(r)).toEqual([]);
    expect(r.details.some(d => d.rule === 'claim specificity')).toBe(false);
  });

  it('round 3 (the pinned validation round, not skipped): no claims is an error, abstract claims only a warning', () => {
    expect(claimErrors(validateDraftStage(base({ round: 3 })))).toHaveLength(1);
    const abstract = validateDraftStage(base({ round: 3, meta: { my_claims: [{ claim: 'something general happens' }] } as never }));
    expect(claimErrors(abstract)).toEqual([]);
    expect(claimWarnings(abstract)).toHaveLength(1);
  });

  it('round 4 and later (a caller that really validates at that round): abstract claims are an error', () => {
    const r = validateDraftStage(base({ round: 4, meta: { my_claims: [{ claim: 'something general happens' }] } as never }));
    expect(claimErrors(r)).toHaveLength(1);
  });

  it('the skip leaves every other rule running (a duplicated statement is still an error)', () => {
    const dup = 'x'.repeat(300) + ' ' + 'y'.repeat(120);
    const r = validateDraftStage(base({ round: 3, skipClaimSpecificity: true, statement: `${dup}\n\n${dup}\n\nz` }));
    expect(r.errorHints.some(h => /verbatim repeated/.test(h))).toBe(true);
  });
});
