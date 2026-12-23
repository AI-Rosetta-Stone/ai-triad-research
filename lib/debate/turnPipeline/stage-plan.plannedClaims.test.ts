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

  // Tech Lead review of #8438: correcting a target node re-serializes the plan, which put the claims back.
  it.each([
    ['a plan whose target node had to be dropped', () => ({ input: makeBaseInput(), plan: { ...VALID_PLAN, target_nodes: ['acc-beliefs-999999'], planned_claims: CLAIMS } })],
    ['an outer retry with a frozen plan', () => ({ input: makeBaseInput({ frozenPlan: { ...VALID_PLAN, target_nodes: ['acc-beliefs-999999'], planned_claims: CLAIMS } } as never), plan: VALID_PLAN })],
  ])('keeps them out of later prompts for %s', async (_name, make) => {
    const { input, plan } = make();
    const base = makeGenerate() as unknown as (...a: unknown[]) => Promise<string>;
    const gen = vi.fn(async (...a: unknown[]) => String(a[3]).endsWith(' plan') ? JSON.stringify(plan) : base(...a));
    const result = await runTurnPipeline(input, gen as unknown as StageGenerateFn);
    expect(result.plan.planned_claims).toEqual(CLAIMS);
    expect(result.plan.target_nodes ?? []).not.toContain('acc-beliefs-999999');
    const later = gen.mock.calls.filter(c => !/ (plan|brief)$/.test(String(c[3])));
    expect(later.length).toBeGreaterThanOrEqual(2);
    for (const call of later) expect(String(call[0])).not.toContain('ONLY-THE-SCORER-SEES-THIS');
  });
});
