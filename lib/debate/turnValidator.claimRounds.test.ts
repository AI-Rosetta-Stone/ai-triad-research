// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2576 (TL ruling c): a first or second turn does not get the abstract-claims WARNING (Rule 9), narrowed by Comp-Linguist's read; empty claims stay an error at every round, and every other rule is unchanged.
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
  const abstractMeta = { my_claims: [{ claim: 'something general happens' }] } as never;

  it('rounds 1 and 2 (flag set): abstract claims get no warning', () => {
    const r = validateDraftStage(base({ round: 3, skipAbstractClaimsWarning: true, meta: abstractMeta }));
    expect(claimErrors(r)).toEqual([]);
    expect(claimWarnings(r)).toEqual([]);
  });

  it('rounds 1 and 2 (flag set): empty claims are STILL an error', () => {
    const r = validateDraftStage(base({ round: 3, skipAbstractClaimsWarning: true }));
    expect(claimErrors(r)).toHaveLength(1);
  });

  it('round 3 (flag not set): empty claims are an error, abstract claims a warning', () => {
    expect(claimErrors(validateDraftStage(base({ round: 3 })))).toHaveLength(1);
    const abstract = validateDraftStage(base({ round: 3, meta: abstractMeta }));
    expect(claimErrors(abstract)).toEqual([]);
    expect(claimWarnings(abstract)).toHaveLength(1);
  });

  it('round 4 and later (a caller that really validates at that round): abstract claims are an error, flag or not', () => {
    expect(claimErrors(validateDraftStage(base({ round: 4, meta: abstractMeta })))).toHaveLength(1);
    expect(claimErrors(validateDraftStage(base({ round: 4, skipAbstractClaimsWarning: true, meta: abstractMeta })))).toHaveLength(1);
  });

  it('the flag leaves every other rule running (a duplicated statement is still an error)', () => {
    const dup = 'x'.repeat(300) + ' ' + 'y'.repeat(120);
    const r = validateDraftStage(base({ round: 3, skipAbstractClaimsWarning: true, statement: `${dup}\n\n${dup}\n\nz` }));
    expect(r.errorHints.some(h => /verbatim repeated/.test(h))).toBe(true);
  });
});