// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Characterization of runModeratorStep (t/1574): the bounded backoff loop around moderator selection, pinned path by path before its complexity is reduced.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runModeratorSelection } from '@lib/debate/orchestration';
import { claimDebateDriver, makeCancellationError } from '../shared/guards';
import { runModeratorStep } from '../slices/debatePhaseSlice';

const { records } = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
const { recorderOn } = vi.hoisted(() => ({ recorderOn: { value: true } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => (recorderOn.value ? { record: (e: Record<string, unknown>) => { records.push(e); } } : null) }));
vi.mock('@lib/debate/orchestration', async (importOriginal) => ({ ...(await importOriginal<typeof import('@lib/debate/orchestration')>()), runModeratorSelection: vi.fn() }));

const debate = { id: 'd1' } as never;
const selectionResult = { agreementDetected: false, earlyReturn: false, responder: 'prometheus', modState: { marker: 1 } };
// parseRetryAfterMs reads 'Retry in Ns' from the message; no such text means the 5 second default
const rateLimit = (seconds?: number) => Object.assign(new Error(seconds === undefined ? 'rate limited' : `rate limited. Retry in ${seconds}s`), { httpStatus: 429 });

let sets: Array<Record<string, unknown>>;
let valid: boolean[];
let freshDebate: Record<string, unknown> | null;
const set = (patch: Record<string, unknown>) => { sets.push(patch); };
const get = () => ({ activeDebate: freshDebate }) as never;
const saveDebate = vi.fn(async () => {});
const isStillValid = () => (valid.length > 1 ? valid.shift()! : valid[0]);
const run = (round = 3) => runModeratorStep({} as never, {} as never, debate, round, 'debate' as never, isStillValid, get, set as never, saveDebate as never);
// The driver release is observed through its BroadcastChannel 'release' message (guards.ts): the test claims the driver first, so a release is visible exactly once.
let channelPosts: Array<{ type?: string }>;
const releases = () => channelPosts.filter(m => m.type === 'release').length;
const messages = () => records.map(r => r.message);

beforeEach(() => {
  recorderOn.value = true;
  records.length = 0; sets = []; valid = [true]; freshDebate = null;
  vi.mocked(runModeratorSelection).mockReset();
  channelPosts = [];
  vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation((m: unknown) => { channelPosts.push(m as { type?: string }); });
  claimDebateDriver();
  channelPosts = [];
  saveDebate.mockClear();
  vi.useFakeTimers();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('runModeratorStep', () => {
  it('returns the selection and clears the progress when it succeeds and the debate is still valid', async () => {
    vi.mocked(runModeratorSelection).mockResolvedValue(selectionResult as never);
    expect(await run()).toBe(selectionResult);
    expect(sets).toEqual([{ debateProgress: null }]);
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
    expect(releases()).toBe(0);
    expect(records).toEqual([]);
  });

  it('stops with null when the debate is no longer valid after the selection: driver released, progress cleared, an info record', async () => {
    valid = [false];
    vi.mocked(runModeratorSelection).mockResolvedValue(selectionResult as never);
    expect(await run()).toBeNull();
    expect(releases()).toBe(1);
    expect(sets).toEqual([{ debateProgress: null }]);
    expect(records).toEqual([expect.objectContaining({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: 'd1', message: 'crossRespond aborted post-moderator — debate no longer valid' })]);
  });

  it('a cancellation clears generating, activity and progress and returns null without a record', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(makeCancellationError());
    expect(await run()).toBeNull();
    expect(releases()).toBe(1);
    expect(sets).toEqual([{ debateGenerating: null, debateActivity: null, debateProgress: null }]);
    expect(records).toEqual([]);
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
  });

  it('a rate limit backs off, records a warn with round, attempt and delay, sets the retry progress, then succeeds', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValueOnce(rateLimit(1)).mockResolvedValueOnce(selectionResult as never);
    const pending = run(7);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(selectionResult);
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(2);
    expect(records[0]).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', debate_id: 'd1', level: 'warn', message: 'Cross-respond moderator selection rate-limited — backing off', data: { round: 7, attempt: 1, retry_in_ms: 1000 } });
    expect(sets[0]).toEqual({ debateProgress: { attempt: 1, maxRetries: 2, backoffSeconds: 1, phase: 'retry' } });
    expect(sets[1]).toEqual({ debateProgress: null });
  });

  it('without a retry-after the delay is 5 seconds', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValueOnce(rateLimit()).mockResolvedValueOnce(selectionResult as never);
    const pending = run();
    await vi.advanceTimersByTimeAsync(4999);
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe(selectionResult);
    expect(records[0]).toMatchObject({ data: { retry_in_ms: 5000 } });
    expect(sets[0]).toMatchObject({ debateProgress: { backoffSeconds: 5 } });
  });

  it('returns null, releasing the driver, when the debate went invalid during the backoff', async () => {
    valid = [false];
    vi.mocked(runModeratorSelection).mockRejectedValueOnce(rateLimit(1));
    const pending = run();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBeNull();
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
    expect(releases()).toBe(1);
    expect(sets[sets.length - 1]).toEqual({ debateGenerating: null, debateProgress: null });
  });

  it('retries at most twice: the third failure is terminal (error record, driver released, banner, no more calls)', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(rateLimit(1));
    const pending = run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toBeNull();
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(3);
    expect(records.filter(r => r.level === 'warn')).toHaveLength(2);
    expect(records.some(r => r.message === 'Cross-respond moderator selection failed')).toBe(true);
    expect(sets.some(p => p.debateRetryAction === 'crossRespond')).toBe(true);
  });

  it('a delay over the 30 second cap, or over what is left of the two-minute budget, is not retried', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(rateLimit(31));
    expect(await run()).toBeNull();
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);

    vi.mocked(runModeratorSelection).mockReset();
    vi.mocked(runModeratorSelection).mockRejectedValue(rateLimit(30));
    const pending = run();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pending).toBeNull();
    expect(vi.mocked(runModeratorSelection).mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('no retry when what is left of the two-minute budget is shorter than the delay, however little the debate has used elsewhere', async () => {
    // the selection call itself takes 115.001 s: 4.999 s are left, the default delay is 5 s
    vi.mocked(runModeratorSelection).mockImplementation(async () => { vi.setSystemTime(Date.now() + 115_001); throw rateLimit(); });
    expect(await run()).toBeNull();
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
    expect(records.some(r => r.message === 'Cross-respond moderator selection failed')).toBe(true);
  });

  it('a retry still happens when exactly the delay is left of the budget', async () => {
    vi.mocked(runModeratorSelection)
      .mockImplementationOnce(async () => { vi.setSystemTime(Date.now() + 115_000); throw rateLimit(); })
      .mockResolvedValueOnce(selectionResult as never);
    const pending = run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toBe(selectionResult);
  });

  it('works without a flight recorder on every path', async () => {
    recorderOn.value = false;
    vi.mocked(runModeratorSelection).mockRejectedValueOnce(rateLimit(1)).mockResolvedValueOnce(selectionResult as never);
    const pending = run();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBe(selectionResult);
    valid = [false];
    vi.mocked(runModeratorSelection).mockResolvedValue(selectionResult as never);
    sets = [];
    expect(await run()).toBeNull();
    expect(sets).toEqual([{ debateProgress: null }]); // the abort path itself, not the terminal-error path a thrown recorder call would reach
    freshDebate = { id: 'd1' };
    valid = [true];
    vi.mocked(runModeratorSelection).mockResolvedValue({ ...selectionResult, earlyReturn: true, agreementDetected: true } as never);
    expect(await run()).toBeNull();
    vi.mocked(runModeratorSelection).mockRejectedValue(new Error('boom'));
    expect(await run()).toBeNull();
  });

  it('a non-retryable error ends the step at once with the banner and the retry action', async () => {
    vi.mocked(runModeratorSelection).mockRejectedValue(Object.assign(new Error('bad request'), { httpStatus: 400 }));
    expect(await run()).toBeNull();
    expect(vi.mocked(runModeratorSelection)).toHaveBeenCalledTimes(1);
    expect(releases()).toBe(1);
    expect(sets).toContainEqual({ debateProgress: null });
    expect(sets.find(p => p.debateRetryAction)).toMatchObject({ debateRetryAction: 'crossRespond', debateGenerating: null });
    expect(messages()).toContain('debate.ended');
  });

  it('an early-return agreement stops the round: records, stores the moderator state, releases, saves and returns null', async () => {
    freshDebate = { id: 'd1', phase: 'debate' };
    const agreed = { ...selectionResult, earlyReturn: true, agreementDetected: true, focusPoint: 'fp' };
    vi.mocked(runModeratorSelection).mockResolvedValue(agreed as never);
    expect(await run(4)).toBeNull();
    expect(sets).toContainEqual({ activeDebate: { id: 'd1', phase: 'debate', moderator_state: { marker: 1 } } });
    expect(sets).toContainEqual({ debateGenerating: null });
    expect(releases()).toBe(1);
    expect(saveDebate).toHaveBeenCalledWith('crossRespond:agreement');
    expect(records[0]).toMatchObject({ message: 'Agreement detected — skipping debater turn', data: { round: 4, phase: 'debate', focus: 'fp' } });
    expect(records[1]).toMatchObject({ message: 'debate.ended', data: { reason: 'agreement_detected', round: 4 } });
  });

  it('earlyReturn without agreement, or agreement without earlyReturn, returns the selection', async () => {
    vi.mocked(runModeratorSelection).mockResolvedValue({ ...selectionResult, earlyReturn: true } as never);
    expect(await run()).toMatchObject({ earlyReturn: true });
    vi.mocked(runModeratorSelection).mockResolvedValue({ ...selectionResult, agreementDetected: true } as never);
    expect(await run()).toMatchObject({ agreementDetected: true });
    expect(saveDebate).not.toHaveBeenCalled();
  });
});
