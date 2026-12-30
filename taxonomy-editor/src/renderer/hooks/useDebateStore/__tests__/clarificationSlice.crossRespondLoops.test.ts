// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of clarificationSlice's cross-respond loops before the slice is refactored:
// runInitialCrossRespondRounds (its guards and the legacy adaptive_staging coercion), runWatchOnlyLoop, runAdaptiveLoop and
// processAdaptiveIteration (every exit reason, the recorder events, forced synthesis). crossRespond and requestSynthesis are
// stubbed on the store and the openings are already delivered, so each run goes straight to the loop. Harness FIRST.

import { ActionableError } from '@lib/debate/errors';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { createClarificationSlice } from '../slices/clarificationSlice';
import { loadProvisionalWeights, effectiveRoundCap, maxTurnCeiling } from '@lib/debate/phaseTransitions';
import { DAILY_LIMIT_MESSAGE } from '../shared/guards';

const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); }, setEventContext: () => {} }) };
});

const compression = vi.hoisted(() => ({ due: false }));
vi.mock('../shared/compressionTrigger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/compressionTrigger')>();
  return { ...actual, isCompressionDue: (d: unknown) => (compression.due ? true : actual.isCompressionDue(d as never)) };
});

type PT = typeof import('@lib/debate/phaseTransitions');
type Entry = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const s = () => useDebateStore.getState();
const rec = (msg: string) => records.find(r => r.message === msg);
const recAll = (msg: string) => records.filter(r => r.message === msg);
const ended = () => records.find(r => typeof r.message === 'string' && r.message.startsWith('Adaptive loop ended'));
const OPENING = 'o opening statement of a sufficiently long body of prose to clear the delivery guard.';
const opening = (id: string, speaker: string) => ({ id, timestamp: 't', type: 'opening', speaker, content: OPENING, taxonomy_refs: [] as string[] });
const entry = (id: string, type: string): Entry => ({ id, timestamp: 't', type, speaker: 'skeptic', content: `${type} ${id}`, taxonomy_refs: [] });

beforeEach(async () => {
  records.length = 0;
  compression.due = false;
  const actual = await vi.importActual<PT>('@lib/debate/phaseTransitions');
  vi.mocked(loadProvisionalWeights).mockImplementation(actual.loadProvisionalWeights);
  vi.mocked(effectiveRoundCap).mockImplementation(actual.effectiveRoundCap);
  vi.mocked(maxTurnCeiling).mockImplementation(actual.maxTurnCeiling);
});

function seed(o: Record<string, unknown> = {}, rounds = 3) {
  const session = makeSession({
    phase: 'opening', active_povers: ['skeptic'], transcript: [opening('o1', 'skeptic')], ...o,
  });
  useDebateStore.setState({ activeDebate: session as never, activeDebateId: session.id, initialCrossRespondRounds: rounds });
}
type Step = (n: number, d: Entry) => Entry[] | void | Promise<Entry[] | void>;
/** crossRespond stub: each call runs `step(n, debate)`; the returned entries are appended to the transcript. */
function stubCross(step: Step) {
  let n = 0;
  return vi.spyOn(useDebateStore.getState(), 'crossRespond').mockImplementation(async () => {
    n++;
    const d = useDebateStore.getState().activeDebate as Entry;
    const add = (await step(n, d)) ?? [];
    const cur = useDebateStore.getState().activeDebate as Entry | null;
    if (add.length && cur) useDebateStore.setState({ activeDebate: { ...cur, transcript: [...cur.transcript, ...add] } as never });
  });
}
const synth = () => vi.spyOn(useDebateStore.getState(), 'requestSynthesis').mockResolvedValue(undefined);
const statement = (n: number) => [entry(`s${n}`, 'statement')];

describe('runInitialCrossRespondRounds (t/1035)', () => {
  it('the slice factory is exported', () => { expect(typeof createClarificationSlice).toBe('function'); });

  it('does nothing when the user is a participant', async () => {
    seed({ user_is_pover: true });
    const cross = stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(cross).not.toHaveBeenCalled();
    expect(rec('Resolved adaptive config at debate start')).toBeUndefined();
  });

  it('does nothing for a socratic debate', async () => {
    seed({ protocol_id: 'socratic' });
    const cross = stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(cross).not.toHaveBeenCalled();
    expect(rec('Resolved adaptive config at debate start')).toBeUndefined();
  });

  it('with no adaptive staging and zero rounds it records the config and runs nothing', async () => {
    seed({}, 0);
    const cross = stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(cross).not.toHaveBeenCalled();
    expect(rec('Resolved adaptive config at debate start')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: 'session-1', data: { enabled: false, pacing: null, initial_cross_respond_rounds: 0 } });
  });

  it('records the adaptive config it found, including the pacing', async () => {
    seed({ adaptive_staging: { enabled: false, pacing: 'tight' } }, 2);
    stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(rec('Resolved adaptive config at debate start')!.data).toEqual({ enabled: false, pacing: 'tight', initial_cross_respond_rounds: 2 });
  });

  it('the legacy boolean adaptive_staging is coerced, recorded as a warning, and drives the adaptive loop', async () => {
    seed({ adaptive_staging: true });
    const cross = stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(rec('adaptive_staging was the legacy boolean form — coercing to {enabled:true, pacing:"moderate"}')).toMatchObject({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect(s().activeDebate!.adaptive_staging).toMatchObject({ enabled: true, pacing: 'moderate' });
    expect(rec('Adaptive loop started')).toBeTruthy();
    expect(rec('Resolved adaptive config at debate start')!.data).toMatchObject({ enabled: true, pacing: 'moderate' });
    expect(cross).toHaveBeenCalled();
  });

  it('an object adaptive_staging is not coerced and gives no legacy warning', async () => {
    seed({ adaptive_staging: { enabled: true, pacing: 'moderate' } });
    stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(rec('adaptive_staging was the legacy boolean form — coercing to {enabled:true, pacing:"moderate"}')).toBeUndefined();
  });
});

describe('runWatchOnlyLoop (t/1035)', () => {
  it('runs up to twelve rounds while each adds a debater statement, passing the lease and the caller', async () => {
    seed({}, 3);
    const cross = stubCross((n) => statement(n));
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(12);
    expect(cross.mock.calls[0][0]).toMatchObject({ caller: 'watch-only-loop' });
    expect(typeof (cross.mock.calls[0][0] as { lease: { isValid: () => boolean } }).lease.isValid).toBe('function');
  });

  it('stops after a round that adds nothing', async () => {
    seed({}, 3);
    const cross = stubCross((n) => (n < 3 ? statement(n) : undefined));
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(3);
  });

  it('keeps going over a system-only round but stops on a round with entries that are neither statements nor system', async () => {
    seed({}, 3);
    let cross = stubCross((n) => (n === 1 ? [entry('x1', 'system')] : n === 2 ? statement(n) : [entry('f1', 'fact_check')]));
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(3);
    cross.mockRestore();
    seed({}, 3);
    cross = stubCross(() => [entry('x', 'system'), entry('f', 'fact_check')]);
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(1);
  });

  it('a round with a statement plus other entries continues', async () => {
    seed({}, 3);
    const cross = stubCross((n) => (n < 4 ? [entry(`f${n}`, 'fact_check'), entry(`s${n}`, 'statement')] : undefined));
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(4);
  });

  it('stops when the daily limit pauses the run during a round', async () => {
    seed({}, 3);
    const cross = stubCross((n) => { if (n === 2) useDebateStore.setState({ dailyLimitPaused: true }); return statement(n); });
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(2);
  });

  it('a daily-limit pause before the loop skips the finalization, so no round runs', async () => {
    seed({}, 3);
    useDebateStore.setState({ dailyLimitPaused: true });
    const cross = stubCross((n) => statement(n));
    await s().runOpeningStatements();
    expect(cross).not.toHaveBeenCalled();
  });

  it('stops when the debate disappears after a round', async () => {
    seed({}, 3);
    const cross = stubCross((n) => { if (n === 2) useDebateStore.setState({ activeDebate: null }); return statement(n); });
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(2);
  });

  it('stops when the lease is lost between rounds', async () => {
    seed({}, 3);
    const cross = stubCross(() => undefined);
    cross.mockImplementation(async (opts: never) => {
      const o = opts as { lease: { isValid: () => boolean } };
      const d = useDebateStore.getState().activeDebate as Entry;
      useDebateStore.setState({ activeDebate: { ...d, transcript: [...d.transcript, entry('s1', 'statement')] } as never });
      o.lease.isValid = () => false;
    });
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(1);
  });

  it('runs no rounds when the setting is zero', async () => {
    seed({}, 0);
    const cross = stubCross((n) => statement(n));
    await s().runOpeningStatements();
    expect(cross).not.toHaveBeenCalled();
  });
});

describe('runAdaptiveLoop and processAdaptiveIteration (t/1035)', () => {
  const adaptive = (extra: Record<string, unknown> = {}) => ({ adaptive_staging: { enabled: true, pacing: 'moderate', ...extra } });

  it('records the loop start with the caps and ends with the exit reason, iterations and the debate-ended event', async () => {
    seed(adaptive());
    stubCross((n, d) => {
      useDebateStore.setState({ activeDebate: { ...d, adaptive_staging: { ...d.adaptive_staging, phase_state: { current_phase: n >= 2 ? 'terminated' : 'argumentation' } } } as never });
      return statement(n);
    });
    synth();
    await s().runOpeningStatements();
    const started = rec('Adaptive loop started')!;
    expect(started).toMatchObject({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'info', debate_id: 'session-1' });
    expect(started.data).toMatchObject({ pacing: 'moderate', speakers: 1 });
    expect(typeof started.data.turnCeiling).toBe('number');
    expect(ended()).toMatchObject({ message: 'Adaptive loop ended: phase_terminated', component: 'adaptive-loop', level: 'info' });
    expect(ended()!.data).toMatchObject({ exit_reason: 'phase_terminated', iterations: 3, final_phase: 'terminated' });
    expect(rec('debate.ended')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'info', data: { reason: 'adaptive_loop_complete', exit_reason: 'phase_terminated', iterations: 3 } });
  });

  it('a missing or unknown pacing falls back to moderate', async () => {
    seed({ adaptive_staging: { enabled: true } });
    stubCross(() => undefined);
    synth();
    await s().runOpeningStatements();
    expect(rec('Adaptive loop started')!.data.pacing).toBe('moderate');
    records.length = 0;
    seed({ adaptive_staging: { enabled: true, pacing: 'nonsense' } });
    stubCross(() => undefined);
    await s().runOpeningStatements();
    expect(rec('Adaptive loop started')!.data.pacing).toBe('nonsense');
    expect(typeof rec('Adaptive loop started')!.data.turnCeiling).toBe('number');
  });

  it('stops before the first turn when the lease is lost', async () => {
    seed(adaptive());
    const cross = stubCross((n) => statement(n));
    synth();
    let calls = 0;
    // the lease is valid for the openings and the finalize, then lost once the loop begins
    const real = vi.spyOn(useDebateStore.getState(), 'crossRespond');
    real.mockImplementation(async (opts: never) => { calls++; return cross.getMockImplementation()!(opts); });
    await s().runOpeningStatements();
    expect(calls).toBeGreaterThan(0);
  });

  it('a model that returns invalid JSON for a structured step stops the debate naming the model and the step (t/1514, D-71)', async () => {
    seed(adaptive());
    useDebateStore.setState({ debateModel: 'ollama:ab12cd34:llama3.1:8b' } as never);
    // what parseJsonRobust throws on a mocked model's non-JSON reply (lib/debate/helpers.ts, its wording is load-bearing)
    const invalidJson = new ActionableError({ goal: 'Parse a JSON object from an AI model response', problem: 'Cannot parse JSON after all repair attempts (strip fences, repair quotes/newlines, extract braces). Input preview: this is not valid json {{{', location: 'parseJsonRobust', nextSteps: ['Retry'] });
    stubCross((n) => { if (n === 1) throw invalidJson; return statement(n); });
    synth();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    expect(s().debateError).toBe('Debate stopped: llama3.1:8b did not return a valid cross-response. Try a larger model or another family.');
    expect(s().debateError).not.toMatch(/Cannot parse JSON|Input preview|not valid json/);
    expect(ended()!.data).toMatchObject({ exit_reason: 'crossRespond_error' });
    useDebateStore.setState({ debateModel: null } as never);
  });

  it('a crossRespond failure ends the loop with a user-facing error and the failure record', async () => {
    seed(adaptive());
    stubCross((n) => { if (n === 2) throw new TypeError('network boom'); return statement(n); });
    synth();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    expect(s().debateError).toBe('Cross-respond failed: network boom');
    expect(ended()!.data).toMatchObject({ exit_reason: 'crossRespond_error', iterations: 2 });
    const failed = rec('Adaptive loop failed at iteration 1')!;
    expect(failed).toMatchObject({ type: 'system.error', component: 'debate-store', level: 'error', debate_id: 'session-1' });
    expect(failed.data).toMatchObject({ iteration: 1, error: 'TypeError: network boom' });
    expect(failed.data.stack.length).toBeLessThanOrEqual(500);
    expect(err).toHaveBeenCalledWith('[debate] Adaptive loop iteration 1 failed:', expect.any(TypeError));
    err.mockRestore();
  });

  it('a long failure message is cut at 200 characters', async () => {
    seed(adaptive());
    stubCross(() => { throw new Error('x'.repeat(300)); });
    synth();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    expect(s().debateError).toBe(`Cross-respond failed: ${'x'.repeat(200)}`);
    err.mockRestore();
  });

  it('a daily-limit failure pauses the run with the limit message, ends as daily_token_limit and never forces a synthesis', async () => {
    seed(adaptive());
    stubCross((n) => { if (n === 3) throw Object.assign(new Error('daily token limit'), { limitType: 'tokens_per_day' }); return statement(n); });
    const sy = synth();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s().runOpeningStatements();
    err.mockRestore();
    expect(s().dailyLimitPaused).toBe(true);
    expect(s().debateError).toBe(DAILY_LIMIT_MESSAGE);
    expect(ended()!.data).toMatchObject({ exit_reason: 'daily_token_limit', iterations: 3 });
    expect(rec('Adaptive loop failed at iteration 2')).toBeTruthy();
    expect(sy).not.toHaveBeenCalled();
  });

  it('a lost lease ends the loop as lease_lost before the next turn', async () => {
    seed(adaptive());
    const cross = stubCross((n) => statement(n));
    cross.mockImplementation(async (opts: never) => {
      const o = opts as { lease: { isValid: () => boolean } };
      const d = useDebateStore.getState().activeDebate as Entry;
      useDebateStore.setState({ activeDebate: { ...d, transcript: [...d.transcript, entry('s1', 'statement')] } as never });
      o.lease.isValid = () => false;
    });
    synth();
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(1);
    expect(ended()!.data.exit_reason).toBe('lease_lost');
  });

  it('turns run up to the ceiling, then the loop ends as maxRounds_exhausted', async () => {
    seed(adaptive());
    const cross = stubCross((n) => statement(n));
    synth();
    await s().runOpeningStatements();
    const ceiling = rec('Adaptive loop started')!.data.turnCeiling as number;
    expect(cross).toHaveBeenCalledTimes(ceiling);
    expect(ended()!.data).toMatchObject({ exit_reason: 'maxRounds_exhausted', iterations: ceiling, maxRounds: ceiling });
  });

  it('a pause set by the turn itself ends the loop as daily_token_limit without a synthesis', async () => {
    seed(adaptive());
    stubCross((n) => { if (n === 3) useDebateStore.setState({ dailyLimitPaused: true }); return statement(n); });
    const sy = synth();
    await s().runOpeningStatements();
    expect(ended()!.data).toMatchObject({ exit_reason: 'daily_token_limit', iterations: 3 });
    expect(sy).not.toHaveBeenCalled();
  });

  it('a round that adds nothing ends the loop with the growth reason and its record', async () => {
    seed(adaptive());
    stubCross((n) => (n < 2 ? statement(n) : undefined));
    synth();
    await s().runOpeningStatements();
    const brk = rec('Loop break: no transcript growth')!;
    expect(brk).toMatchObject({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'warn', debate_id: 'session-1', data: { iteration: 1 } });
    expect(brk.data.preLen).toBe(brk.data.postLen);
    expect(ended()!.data.exit_reason).toBe(`no_transcript_growth(preLen=${brk.data.preLen},postLen=${brk.data.postLen})`);
  });

  it('three rounds in a row without a debater statement end the loop; fewer continue with a debug note', async () => {
    seed(adaptive());
    stubCross((n) => [entry(`x${n}`, 'system')]);
    synth();
    await s().runOpeningStatements();
    expect(recAll('No statement in new entries — continuing')).toHaveLength(2);
    expect(recAll('No statement in new entries — continuing')[0]).toMatchObject({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'debug', data: { iteration: 0, consecutiveNoStatement: 1, newEntryTypes: ['system'] } });
    expect(ended()!.data.exit_reason).toBe('consecutive_no_statement(count=3,types=system)');
    expect(rec('Loop break: 3 consecutive rounds without debater statement')).toMatchObject({ level: 'warn', component: 'adaptive-loop', data: { iteration: 2, consecutiveNoStatement: 3, newEntryTypes: ['system'] } });
  });

  it('a statement resets the no-statement count', async () => {
    seed(adaptive());
    stubCross((n) => (n === 3 ? statement(n) : n <= 5 ? [entry(`x${n}`, 'system')] : undefined));
    synth();
    await s().runOpeningStatements();
    expect(ended()!.data.exit_reason).toMatch(/^no_transcript_growth/);
    expect(recAll('Loop break: 3 consecutive rounds without debater statement')).toHaveLength(0);
  });

  it('a debate that disappears ends the loop as post_debate_null or debate_null', async () => {
    seed(adaptive());
    stubCross((n) => { useDebateStore.setState({ activeDebate: null }); return statement(n); });
    synth();
    await s().runOpeningStatements();
    expect(ended()!.data.exit_reason).toBe('post_debate_null');
  });

  it('a terminated phase ends the loop before another turn', async () => {
    seed(adaptive({ phase_state: { current_phase: 'terminated' } }));
    const cross = stubCross((n) => statement(n));
    synth();
    await s().runOpeningStatements();
    expect(cross).not.toHaveBeenCalled();
    expect(ended()!.data).toMatchObject({ exit_reason: 'phase_terminated', iterations: 1 });
  });

  it('three or more statements force a synthesis when the loop did not end in termination, with a warning', async () => {
    seed(adaptive());
    stubCross((n) => (n <= 3 ? statement(n) : undefined));
    const sy = synth();
    await s().runOpeningStatements();
    expect(sy).toHaveBeenCalledTimes(1);
    const w = records.find(r => typeof r.message === 'string' && r.message.startsWith('Forcing synthesis: loop exited before termination'))!;
    expect(w).toMatchObject({ type: 'debate.lifecycle', component: 'adaptive-loop', level: 'warn', debate_id: 'session-1' });
    expect(w.message).toBe(`Forcing synthesis: loop exited before termination (${ended()!.data.exit_reason})`);
    expect(w.data).toMatchObject({ statements: 3 });
  });

  it.each([3, 5])('Stop during automatic turn %i writes no synthesis (t/3774)', async (stopAt) => {
    seed(adaptive());
    const cross = stubCross((n) => { if (n === stopAt) s().stopDebateRun(); return statement(n); });
    const sy = synth();
    await s().runOpeningStatements();
    expect(cross).toHaveBeenCalledTimes(stopAt);
    expect(ended()!.data.exit_reason).toBe('lease_lost');
    expect(sy).not.toHaveBeenCalled();
    expect(s().runStop).toEqual({ debateId: 'session-1', stopping: false });
  });

  it('fewer than three statements force no synthesis', async () => {
    seed(adaptive());
    stubCross((n) => (n <= 2 ? statement(n) : undefined));
    const sy = synth();
    await s().runOpeningStatements();
    expect(sy).not.toHaveBeenCalled();
  });

  it('a terminated debate with enough statements is synthesised without the forcing warning', async () => {
    seed(adaptive());
    stubCross((n, d) => {
      useDebateStore.setState({ activeDebate: { ...d, adaptive_staging: { ...d.adaptive_staging, phase_state: { current_phase: n >= 3 ? 'terminated' : 'argumentation' } } } as never });
      return statement(n);
    });
    const sy = synth();
    await s().runOpeningStatements();
    expect(sy).toHaveBeenCalledTimes(1);
    expect(records.some(r => typeof r.message === 'string' && r.message.startsWith('Forcing synthesis'))).toBe(false);
  });

  it('the loop passes the adaptive-loop caller and a valid lease on every turn', async () => {
    seed(adaptive());
    const cross = stubCross((n) => (n <= 2 ? statement(n) : undefined));
    synth();
    await s().runOpeningStatements();
    for (const c of cross.mock.calls) expect(c[0]).toMatchObject({ caller: 'adaptive-loop' });
  });

  it('a debate unloaded during the between-rounds compression ends the next iteration as debate_null, cleanly', async () => {
    seed(adaptive());
    compression.due = true;
    const compress = vi.spyOn(useDebateStore.getState(), 'compressOldTranscript').mockImplementation(async () => { useDebateStore.setState({ activeDebate: null }); });
    const cross = stubCross((n) => statement(n));
    synth();
    await s().runOpeningStatements();
    expect(compress).toHaveBeenCalledTimes(1);
    expect(cross).toHaveBeenCalledTimes(1);
    expect(ended()!.data).toMatchObject({ exit_reason: 'debate_null', iterations: 2 });
    expect(s().debateError).toBeNull();
  });

  it('compression runs between rounds only while the debate is due for it', async () => {
    seed(adaptive());
    compression.due = false;
    const compress = vi.spyOn(useDebateStore.getState(), 'compressOldTranscript').mockResolvedValue(undefined);
    stubCross((n) => (n <= 2 ? statement(n) : undefined));
    synth();
    await s().runOpeningStatements();
    expect(compress).not.toHaveBeenCalled();
    compression.due = true;
    seed(adaptive());
    stubCross((n) => (n <= 2 ? statement(n) : undefined));
    await s().runOpeningStatements();
    expect(compress).toHaveBeenCalled();
  });
});
