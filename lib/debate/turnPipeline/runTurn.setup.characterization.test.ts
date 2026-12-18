// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 (last step, pins for the gate's two survivors): runTurnPipeline's progress step count and its total time, as they
// are on main. The step count is 7 only when a pre-check will run (a check model, no skipPreCheck, not an orchestration
// re-run); every other combination is 6. The total time is the elapsed time since the turn started, never a sum.
// The readability edit is mocked as a pass-through.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./readabilityEditPass.js', () => ({
  runReadabilityEditPass: vi.fn(async (statement: string) => ({ statement, editing_meta: { edited: false } })),
}));

import { runTurnPipeline } from '../turnPipeline.js';
import type { TurnPipelineInput } from '../turnPipeline.js';
import { makeBaseInput, makeGenerate } from './__tests__/testHarness.js';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('runTurnPipeline set-up: the progress step count (t/2277 pins)', () => {
  it.each([
    ['a check model, skipPreCheck false', { skipPreCheck: false, preCheckModel: 'pc-model' }, 7],
    ['a check model, skipPreCheck true', { skipPreCheck: true, preCheckModel: 'pc-model' }, 6],
    ['a check model on an orchestration re-run', { skipPreCheck: false, preCheckModel: 'pc-model', repairHints: ['some hint'] }, 6],
    ['no check model', { skipPreCheck: false, preCheckModel: undefined }, 6],
  ] as const)('BRIEF is step 1 of the total with %s',async (_n, o, total) => {
    const onProgress = vi.fn();
    await runTurnPipeline(makeBaseInput(o as Partial<TurnPipelineInput>), makeGenerate(), onProgress);
    expect(onProgress.mock.calls[0][2]).toEqual({ step: 1, total });
  });
});

describe('runTurnPipeline result: total_time_ms (t/2277 pins)', () => {
  it('is the time elapsed during the turn', async () => {
    const before = Date.now();
    const r = await runTurnPipeline(makeBaseInput(), makeGenerate());
    const after = Date.now();
    expect(r.total_time_ms).toBeGreaterThanOrEqual(0);
    expect(r.total_time_ms).toBeLessThanOrEqual(after - before);
  });
});
