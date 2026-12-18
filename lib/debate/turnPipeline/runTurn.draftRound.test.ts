// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2576 (from t/2575, Quality's surviving mutants on #7892): DRAFT validation runs at the pinned round, DRAFT_VALIDATION_ROUND (3), whatever round the caller
// passes. A turn at round 6 is still validated as round 3 until the real round goes into validation as its own change, with its own calibration.
import { describe, it, expect, vi } from 'vitest';

const seen = vi.hoisted(() => ({ rounds: [] as unknown[], skips: [] as unknown[] }));
vi.mock('../turnValidator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../turnValidator.js')>();
  return { ...actual, validateDraftStage: (p: Parameters<typeof actual.validateDraftStage>[0]) => { seen.rounds.push(p.round); seen.skips.push(p.skipAbstractClaimsWarning); return actual.validateDraftStage(p); } };
});
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));
vi.mock('./readabilityEditPass.js', () => ({
  runReadabilityEditPass: vi.fn(async (statement: string) => ({ statement, editing_meta: { edited: false } })),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import { DRAFT_VALIDATION_ROUND } from './stage-context.js';
import { makeBaseInput, makeGenerate, VALID_PLAN, SPECIFIC_DRAFT } from './__tests__/testHarness.js';

describe('DRAFT validation round (t/2576)', () => {
  it('is 3, as a named constant', () => {
    expect(DRAFT_VALIDATION_ROUND).toBe(3);
  });

  it.each([1, 6, undefined])('validates at round 3 when the caller passes round %s', async (round) => {
    seen.rounds.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const gen = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: ['acc-beliefs-001'] })], ['draft', JSON.stringify(SPECIFIC_DRAFT)]]);
    await runTurnPipeline(makeBaseInput({ availablePovNodeIds: ['acc-beliefs-001'], skipPreCheck: true, round }), gen);
    expect(seen.rounds.length).toBeGreaterThan(0);
    expect(new Set(seen.rounds)).toEqual(new Set([3]));
  });

  // t/2576 (TL ruling c): the abstract-claims warning is skipped for rounds 1 and 2 only, and only when the caller passes the round.
  it.each([[1, true], [2, true], [3, false], [6, false], [undefined, false]])('round %s: abstract-claims warning skipped = %s', async (round, skipped) => {
    seen.rounds.length = 0;
    seen.skips.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const gen = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: ['acc-beliefs-001'] })], ['draft', JSON.stringify(SPECIFIC_DRAFT)]]);
    await runTurnPipeline(makeBaseInput({ availablePovNodeIds: ['acc-beliefs-001'], skipPreCheck: true, round }), gen);
    expect(seen.skips.length).toBeGreaterThan(0);
    expect(new Set(seen.skips)).toEqual(new Set([skipped]));
  });
});