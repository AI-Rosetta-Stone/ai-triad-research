// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3056: the plan's `planned_claims` are kept on the turn result for the early Lookahead score, and reach no later stage's prompt.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runTurnPipeline } from '../turnPipeline.js';
import type { StageGenerateFn } from '../turnPipeline.js';
import { makeBaseInput, makeGenerate, VALID_PLAN } from './__tests__/testHarness.js';

const CLAIMS = [{ claim: 'ONLY-THE-SCORER-SEES-THIS', strength: 0.7, target: 'AN-1', relation: 'attacks' }];

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('runTurnPipeline and planned_claims (t/3056)', () => {
  it('returns them on the plan and leaves them out of the draft and cite prompts', async () => {
    const base = makeGenerate() as unknown as (...a: unknown[]) => Promise<string>;
    const gen = vi.fn(async (...a: unknown[]) => String(a[3]).endsWith(' plan') ? JSON.stringify({ ...VALID_PLAN, planned_claims: CLAIMS }) : base(...a));
    const result = await runTurnPipeline(makeBaseInput(), gen as unknown as StageGenerateFn);
    expect(result.plan.planned_claims).toEqual(CLAIMS);
    const later = gen.mock.calls.filter(c => !/ (plan|brief)$/.test(String(c[3])));
    expect(later.length).toBeGreaterThanOrEqual(2);
    for (const call of later) expect(String(call[0])).not.toContain('ONLY-THE-SCORER-SEES-THIS');
  });
});
