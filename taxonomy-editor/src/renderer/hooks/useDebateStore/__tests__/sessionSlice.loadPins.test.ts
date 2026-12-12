// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 3, mutation-gate pins (RefactorerComplex, #6768): the load bodies of sessionSlice.ts call a set of
// resets, a latch and two labelled helpers whose effects the characterization in sessionSlice.load.test.ts did not
// observe. Each test below names the mutant it kills.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRecord, resets } = vi.hoisted(() => ({
  mockRecord: vi.fn(),
  resets: { doctrinal: vi.fn(), neutral: vi.fn(), gap: vi.fn() },
}));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: mockRecord, setEventContext: vi.fn() }) };
});
vi.mock('../shared/taxonomyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/taxonomyContext')>();
  return { ...actual, resetDoctrinalAnchoringCache: () => { resets.doctrinal(); actual.resetDoctrinalAnchoringCache(); } };
});
vi.mock('../shared/neutralCheckpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/neutralCheckpoint')>();
  return { ...actual, resetNeutralMapping: () => { resets.neutral(); actual.resetNeutralMapping(); } };
});
vi.mock('../shared/diagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/diagnostics')>();
  return { ...actual, resetGapInjectionCount: () => { resets.gap(); actual.resetGapInjectionCount(); } };
});

import { makeSession, mockApi, resetStore } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

const state = () => useDebateStore.getState();
const entry = (id: string, speaker = 'accelerationist') =>
  ({ id, timestamp: '2026-05-01T00:00:00.000Z', type: 'statement', speaker, content: `content-${id}`, taxonomy_refs: [] as string[] });
const records = () => mockRecord.mock.calls.map(c => c[0] as Record<string, unknown>);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  resetStore();
  mockRecord.mockClear();
  resets.doctrinal.mockClear();
  resets.neutral.mockClear();
  resets.gap.mockClear();
  mockApi.loadDebateSession.mockReset();
  mockApi.setDebateTemperature.mockReset().mockResolvedValue(undefined);
  mockApi.loadDictionary.mockReset().mockResolvedValue({ standardized: [], colloquial: [], lintViolations: [] });
  await flush(); // let a dictionary request of an earlier test finish (module-level in-flight promise)
});

describe('loadDebate resets the per-debate caches before it loads', () => {
  it('calls resetNeutralMapping, resetDoctrinalAnchoringCache and resetGapInjectionCount once (kills the L831 resetNeutralMapping drop and the other two in runLoad)', async () => {
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-r1', transcript: [entry('a')] }));
    await state().loadDebate('d-r1');
    expect(resets.neutral).toHaveBeenCalledTimes(1);
    expect(resets.doctrinal).toHaveBeenCalledTimes(1);
    expect(resets.gap).toHaveBeenCalledTimes(1);
  });

  it('records the in-flight load promise in _loadInFlight while it is pending and removes it after (kills the L869 set drop)', async () => {
    let release!: (s: unknown) => void;
    mockApi.loadDebateSession.mockReturnValue(new Promise((r) => { release = r; }));
    const pending = state().loadDebate('d-r2');
    expect(state()._loadInFlight['d-r2']).toBeInstanceOf(Promise);
    release(makeSession({ id: 'd-r2', transcript: [entry('a')] }));
    await pending;
    expect(state()._loadInFlight['d-r2']).toBeUndefined();
  });
});

describe('loadDebate: the load guard names its component and its caller', () => {
  const aheadInMemory = () => useDebateStore.setState({
    activeDebateId: 'd-g',
    activeDebate: makeSession({ id: 'd-g', phase: 'debate', transcript: [entry('a'), entry('b'), entry('c')] }) as never,
  });

  it('the state.load-guard record carries component debate-store and level warn (kills the L845 component mutant)', async () => {
    aheadInMemory();
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-g', phase: 'opening', transcript: [entry('a')] }));
    await state().loadDebate('d-g');
    const guard = records().find(r => r.type === 'state.load-guard');
    expect(guard).toMatchObject({ component: 'debate-store', level: 'warn', debate_id: 'd-g' });
  });

  it('still shows the in-memory debate, so the vocabulary request is made under the caller loadDebate:load-guard (kills the L848 label mutant)', async () => {
    aheadInMemory();
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-g', phase: 'opening', transcript: [entry('a')] }));
    await state().loadDebate('d-g');
    await flush();
    const empty = records().find(r => typeof r.message === 'string' && (r.message as string).startsWith('Dictionary loaded empty'));
    expect(empty?.message).toContain('(loadDebate:load-guard)');
  });
});

describe('loadDebateFromData resets, latches and labels like loadDebate does', () => {
  it('calls the three resets once (kills the L882 and L884 drops, and the neutral one)', () => {
    state().loadDebateFromData(makeSession({ id: 'd-f1', transcript: [entry('a')] }));
    expect(resets.doctrinal).toHaveBeenCalledTimes(1);
    expect(resets.gap).toHaveBeenCalledTimes(1);
    expect(resets.neutral).toHaveBeenCalledTimes(1);
  });

  it('latches a session saved before per-turn tracking as failover_untracked (kills the L888 Object.assign drop)', () => {
    state().loadDebateFromData(makeSession({ id: 'd-f2', transcript: [entry('a', 'accelerationist')] }));
    const s = state().activeDebate as unknown as Record<string, unknown>;
    expect(s.failover_untracked).toBe(true);
    expect(s.failover_tracking).toBe('unavailable');
  });

  it('a session with no speaker turn is not latched', () => {
    state().loadDebateFromData(makeSession({ id: 'd-f3', transcript: [entry('m', 'moderator')] }));
    expect((state().activeDebate as unknown as Record<string, unknown>).failover_untracked).toBeUndefined();
  });

  it('asks for the vocabulary under the caller loadDebateFromData (kills the L903 label mutant)', async () => {
    state().loadDebateFromData(makeSession({ id: 'd-f4', transcript: [entry('a')] }));
    await flush();
    const empty = records().find(r => typeof r.message === 'string' && (r.message as string).startsWith('Dictionary loaded empty'));
    expect(empty?.message).toContain('(loadDebateFromData)');
  });
});
