// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 3: characterization of loadDebate (its inner runLoad) and loadDebateFromData, written against the
// ORIGINAL methods before they were split into helpers (complexity 38 and 26 -> <=10). Pins the legacy-id and
// BDI-layer migration both paths share, the state each sets, the recorder events, the interrupted-turn recovery
// and the failure path. Coalescing and the load guard are pinned in loadDebateCoalescing.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { setActiveDebateId } from '@bridge';
import { normalizeBdiLayer } from '@lib/debate';

const { mockRecord, mockSetEventContext } = vi.hoisted(() => ({ mockRecord: vi.fn(), mockSetEventContext: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord, setEventContext: mockSetEventContext }) }));

const entry = (id: string, speaker = 'accelerationist', type = 'statement', extra: Record<string, unknown> = {}) =>
  ({ id, timestamp: '2026-05-01T00:00:00.000Z', type, speaker, content: `content-${id}`, taxonomy_refs: [] as string[], ...extra });
const state = () => useDebateStore.getState();
const recorded = (type: string) => mockRecord.mock.calls.map(c => c[0]).filter(r => r.type === type);
const messages = () => mockRecord.mock.calls.map(c => c[0].message as string);

const legacySession = (over: Record<string, unknown> = {}) => makeSession({
  id: 'd-1',
  phase: 'confrontation',
  active_povers: ['prometheus', 'sentinel', 'skeptic'],
  opening_order: ['cassandra', 'prometheus', 'sentinel'],
  transcript: [entry('e1', 'prometheus'), entry('e2', 'cassandra'), entry('e3', 'moderator')],
  argument_network: { nodes: [{ id: 'n1', speaker: 'sentinel' }, { id: 'n2', speaker: 'skeptic' }], edges: [] },
  ...over,
});

beforeEach(() => {
  vi.mocked(normalizeBdiLayer).mockReset().mockImplementation(((x: string) => x) as never);
  mockRecord.mockClear();
  mockSetEventContext.mockClear();
  mockApi.loadDebateSession.mockReset();
  mockApi.setDebateTemperature.mockReset().mockResolvedValue(undefined);
  mockApi.sendDiagnosticsState.mockClear();
  vi.mocked(setActiveDebateId).mockClear();
});

describe.each([
  ['loadDebate', async (raw: unknown) => { mockApi.loadDebateSession.mockResolvedValue(raw); await state().loadDebate((raw as { id: string }).id); }],
  ['loadDebateFromData', async (raw: unknown) => { state().loadDebateFromData(raw); }],
] as const)('%s: migration of a legacy session', (_name, load) => {
  it('maps legacy speaker ids to the current ones in active_povers, opening_order, the transcript and the argument network', async () => {
    await load(legacySession());
    const s = state().activeDebate!;
    expect(s.active_povers).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(s.opening_order).toEqual(['skeptic', 'accelerationist', 'safetyist']);
    expect(s.transcript.map(e => e.speaker)).toEqual(['accelerationist', 'skeptic', 'moderator']);
    expect((s.argument_network as { nodes: { speaker: string }[] }).nodes.map(n => n.speaker)).toEqual(['safetyist', 'skeptic']);
  });

  it('copes with a session that has no opening_order and no argument_network', async () => {
    await load(makeSession({ id: 'd-2', transcript: [entry('e1')] }));
    expect(state().activeDebate!.opening_order).toBeUndefined();
    expect(state().openingOrder).toEqual([]);
  });

  it('passes each dispute BDI layer through normalizeBdiLayer and stores the result; a dispute without a layer is not touched', async () => {
    vi.mocked(normalizeBdiLayer).mockImplementation(((x: string) => `norm:${x}`) as never);
    const synthesis = { areas_of_disagreement: [{ bdi_layer: 'value' }, { bdi_layer: 'conceptual' }, {}] };
    await load(makeSession({ id: 'd-3', transcript: [entry('c1', 'moderator', 'concluding', { metadata: { synthesis } })] }));
    const out = (state().activeDebate!.transcript[0].metadata!.synthesis as { areas_of_disagreement: { bdi_layer?: string }[] }).areas_of_disagreement;
    expect(out.map(d => d.bdi_layer)).toEqual(['norm:value', 'norm:conceptual', undefined]);
    expect(normalizeBdiLayer).toHaveBeenCalledTimes(2);
  });

  it('leaves a non-concluding entry\'s synthesis alone and tolerates a synthesis without disputes', async () => {
    const stmt = entry('s1', 'moderator', 'statement', { metadata: { synthesis: { areas_of_disagreement: [{ bdi_layer: 'value' }] } } });
    const noList = entry('c1', 'moderator', 'concluding', { metadata: { synthesis: { areas_of_disagreement: 'none' } } });
    const noSyn = entry('c2', 'moderator', 'concluding', { metadata: {} });
    await load(makeSession({ id: 'd-4', transcript: [stmt, noList, noSyn] }));
    const t = state().activeDebate!.transcript;
    expect(normalizeBdiLayer).not.toHaveBeenCalled();
    expect((t[0].metadata!.synthesis as { areas_of_disagreement: { bdi_layer: string }[] }).areas_of_disagreement[0].bdi_layer).toBe('value');
    expect((t[1].metadata!.synthesis as { areas_of_disagreement: string }).areas_of_disagreement).toBe('none');
  });

  it('gives the session a fresh run_id and sets the active debate with the session\'s own settings', async () => {
    await load(legacySession({ debate_model: 'gemini-x', debate_temperature: 0.4, audience: 'researchers', _saveVersion: 7 }));
    const s = state();
    expect(s.activeDebate!.run_id).toMatch(/^test-id-/);
    expect(s.activeDebateId).toBe('d-1');
    expect(s.debateLoading).toBe(false);
    expect(s.debateModel).toBe('gemini-x');
    expect(s.debateTemperature).toBe(0.4);
    expect(s.audience).toBe('researchers');
    expect(s.selectedDiagEntry).toBeNull();
    expect(s._lastSyncedVersion).toBe(7);
    expect(s._lastSyncedSnapshot).toEqual(s.activeDebate);
    expect(s._lastSyncedSnapshot).not.toBe(s.activeDebate);
  });

  // t/2193: the NEW-debate default is general_public; a stored session with no audience was created and run under the old default and keeps policymakers.
  it('defaults model, temperature, audience and the synced version when the session has none (a legacy session keeps policymakers, t/2193)', async () => {
    await load(makeSession({ id: 'd-5', debate_model: undefined, audience: undefined }));
    const s = state();
    expect(s.debateModel).toBeNull();
    expect(s.debateTemperature).toBeNull();
    expect(s.audience).toBe('policymakers');
    expect(s._lastSyncedVersion).toBe(0);
  });

  it('sets the event context and records the state.load event with the phase and transcript length', async () => {
    await load(legacySession());
    expect(mockSetEventContext).toHaveBeenCalledWith({ debate_id: 'd-1', run_id: state().activeDebate!.run_id });
    const loaded = recorded('state.load');
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({ component: 'debate-store', level: 'info', debate_id: 'd-1', run_id: state().activeDebate!.run_id });
    expect(loaded[0].data).toMatchObject({ phase: 'confrontation', transcript_length: 3 });
  });
});

describe('loadDebate: the load guard looks at the same debate only', () => {
  it('an in-memory session of ANOTHER debate that is further along does not block loading this one', async () => {
    useDebateStore.setState({ activeDebate: makeSession({ id: 'other', phase: 'concluding', transcript: [entry('a'), entry('b'), entry('c')] }) as never, activeDebateId: 'other' });
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-12', phase: 'setup', transcript: [] }));
    await state().loadDebate('d-12');
    expect(state().activeDebateId).toBe('d-12');
    expect(recorded('state.load-guard')).toHaveLength(0);
  });

  it('the same debate further along in memory is kept and the load is skipped with a warning', async () => {
    const ahead = makeSession({ id: 'd-13', phase: 'concluding', transcript: [entry('a'), entry('b')] });
    useDebateStore.setState({ activeDebate: ahead as never, activeDebateId: 'd-13' });
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-13', phase: 'setup', transcript: [] }));
    await state().loadDebate('d-13');
    expect(state().activeDebate!.phase).toBe('concluding');
    expect(state().debateLoading).toBe(false);
    expect(recorded('state.load-guard')[0]).toMatchObject({ level: 'warn', debate_id: 'd-13' });
  });
});

describe('loadDebate: what only the personal-load path does', () => {
  it('records the state.load with the argument-network node count, then debate.start with resumed:true', async () => {
    mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'structured', debate_model: 'm1' }));
    await state().loadDebate('d-1');
    expect(recorded('state.load')[0]).toMatchObject({ message: 'Debate loaded', data: { phase: 'confrontation', transcript_length: 3, an_nodes: 2 } });
    expect(recorded('debate.phase')[0]).toMatchObject({ message: 'debate.start', data: { phase: 'confrontation', topic: 'AI governance', povers: ['accelerationist', 'safetyist', 'skeptic'], protocol: 'structured', model: 'm1', transcript_length: 3, resumed: true } });
  });

  it('counts zero argument-network nodes when the session has none', async () => {
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-6' }));
    await state().loadDebate('d-6');
    expect(recorded('state.load')[0].data.an_nodes).toBe(0);
  });

  it('remembers the active debate id, seeds the gap-injection count, pushes the temperature and personalises the session', async () => {
    useDebateStore.setState({ communityReadOnly: true });
    mockApi.loadDebateSession.mockResolvedValue(legacySession({ debate_temperature: 0.7, gap_injections: [{}, {}] }));
    await state().loadDebate('d-1');
    expect(setActiveDebateId).toHaveBeenCalledWith('d-1');
    expect(mockApi.setDebateTemperature).toHaveBeenCalledWith(0.7);
    expect(state().communityReadOnly).toBe(false);
  });

  it('pushes a null temperature when the session has none, and a failure there is only a warning', async () => {
    mockApi.setDebateTemperature.mockRejectedValue(new Error('backend down'));
    mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: 'd-7' }));
    await state().loadDebate('d-7');
    await Promise.resolve();
    expect(mockApi.setDebateTemperature).toHaveBeenCalledWith(null);
    expect(state().debateError).toBeNull();
    const warn = recorded('system.error').find(r => r.message === 'setDebateTemperature failed (non-critical)');
    expect(warn).toMatchObject({ level: 'warn', component: 'debate-store' });
  });

  it('starts a run by resetting the loading, error, warnings and news-report state, then ends it loaded', async () => {
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] as never, newsReport: { a: 1 } as never, newsReportLoading: true, newsReportError: 'x' });
    let during: ReturnType<typeof state> | undefined;
    mockApi.loadDebateSession.mockImplementation(async () => { during = state(); return makeSession({ id: 'd-8' }); });
    await state().loadDebate('d-8');
    expect(during).toMatchObject({ debateLoading: true, debateError: null, debateWarnings: [], newsReport: null, newsReportLoading: false, newsReportError: null });
    expect(state().debateLoading).toBe(false);
  });

  it('a failed load records state.error, clears the loading flag, shows the mapped message and leaves the active debate alone', async () => {
    useDebateStore.setState({ activeDebate: makeSession({ id: 'keep' }) as never, activeDebateId: 'keep' });
    mockApi.loadDebateSession.mockRejectedValue(new Error('disk gone'));
    await state().loadDebate('d-9');
    expect(state().debateLoading).toBe(false);
    expect(state().debateError).toEqual(expect.any(String));
    expect(state().debateError).not.toBeNull();
    expect(state().activeDebateId).toBe('keep');
    expect(recorded('state.error')[0]).toMatchObject({ level: 'error', debate_id: 'd-9', message: 'Failed to load debate', error: { name: 'LoadError' } });
    expect(recorded('state.error')[0].error.message).toContain('disk gone');
  });

  it('a malformed snapshot (no transcript) is a load failure, not a crash', async () => {
    mockApi.loadDebateSession.mockResolvedValue({ id: 'd-10', active_povers: [] });
    await expect(state().loadDebate('d-10')).resolves.toBeUndefined();
    expect(state().debateLoading).toBe(false);
    expect(recorded('state.error')).toHaveLength(1);
  });

  it('clears the in-flight entry when the load fails', async () => {
    mockApi.loadDebateSession.mockRejectedValue(new Error('x'));
    await state().loadDebate('d-11');
    expect(state()._loadInFlight).toEqual({});
  });
});

describe('loadDebate: interrupted-turn recovery', () => {
  const interrupted = { speaker: 'safetyist', phase: 'debate', round: 2, timestamp: '2026-05-01T00:00:00.000Z' };

  it('adds the [Recovered] system entry with the speaker label, round and phase, clears interrupted_turn and saves as recovery', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const crossRespond = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ saveDebate: save as never, crossRespond: crossRespond as never });
    mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'structured', interrupted_turn: interrupted }));
    await state().loadDebate('d-1');
    const last = state().activeDebate!.transcript.at(-1)!;
    expect(last).toMatchObject({ type: 'system', speaker: 'system', metadata: { interrupted_turn_recovery: true, speaker: 'safetyist', round: 2 } });
    expect(last.content).toMatch(/^\[Recovered\] .+'s turn was interrupted when the window closed \(round 2, debate phase\)\. Auto-resuming…$/);
    expect(state().activeDebate!.interrupted_turn).toBeUndefined();
    expect(save).toHaveBeenCalledWith('loadDebate:interrupted_turn_recovery');
    expect(messages()).toContain('Interrupted turn detected on load');
  });

  it('after 100ms an editable, idle debate auto-resumes: it sets the generating sentinel, calls crossRespond and clears the sentinel afterwards', async () => {
    vi.useFakeTimers();
    try {
      let release: () => void = () => {};
      const crossRespond = vi.fn().mockReturnValue(new Promise<void>(r => { release = r; }));
      useDebateStore.setState({ saveDebate: vi.fn().mockResolvedValue(undefined) as never, crossRespond: crossRespond as never });
      mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'structured', interrupted_turn: interrupted }));
      await state().loadDebate('d-1');
      expect(crossRespond).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(99);
      expect(crossRespond).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(crossRespond).toHaveBeenCalledTimes(1);
      expect(state().debateGenerating).toBe('safetyist');
      expect(state().debateActivity).toMatch(/ is resuming…$/);
      expect(typeof state().debateStepStartedAt).toBe('number');
      expect(messages()).toContain('Auto-resuming after interrupted turn recovery');
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(state().debateGenerating).toBeNull();
      expect(state().debateActivity).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('the safety net leaves a sentinel that crossRespond already replaced alone', async () => {
    vi.useFakeTimers();
    try {
      const crossRespond = vi.fn().mockImplementation(async () => { useDebateStore.setState({ debateGenerating: 'skeptic' as never, debateActivity: 'busy' }); });
      useDebateStore.setState({ saveDebate: vi.fn().mockResolvedValue(undefined) as never, crossRespond: crossRespond as never });
      mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'structured', interrupted_turn: interrupted }));
      await state().loadDebate('d-1');
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(0);
      expect(state().debateGenerating).toBe('skeptic');
      expect(state().debateActivity).toBe('busy');
    } finally { vi.useRealTimers(); }
  });

  it('does not auto-resume when the debate was switched during the 100ms, and records why', async () => {
    vi.useFakeTimers();
    try {
      const crossRespond = vi.fn();
      useDebateStore.setState({ saveDebate: vi.fn().mockResolvedValue(undefined) as never, crossRespond: crossRespond as never });
      mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'structured', interrupted_turn: interrupted }));
      await state().loadDebate('d-1');
      useDebateStore.setState({ activeDebateId: 'other' });
      await vi.advanceTimersByTimeAsync(100);
      expect(crossRespond).not.toHaveBeenCalled();
      const rec = recorded('lifecycle').find(r => r.message === 'Loop not auto-resumed');
      expect(rec.data).toMatchObject({ reason: 'debate_switched', activeDebateId: 'other' });
    } finally { vi.useRealTimers(); }
  });

  it('does not auto-resume when another turn is already generating, and records already_generating', async () => {
    vi.useFakeTimers();
    try {
      const crossRespond = vi.fn();
      useDebateStore.setState({ saveDebate: vi.fn().mockResolvedValue(undefined) as never, crossRespond: crossRespond as never });
      mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'structured', interrupted_turn: interrupted }));
      await state().loadDebate('d-1');
      useDebateStore.setState({ debateGenerating: 'skeptic' as never });
      await vi.advanceTimersByTimeAsync(100);
      expect(crossRespond).not.toHaveBeenCalled();
      expect(recorded('lifecycle').find(r => r.message === 'Loop not auto-resumed').data).toMatchObject({ reason: 'already_generating', debateGenerating: 'skeptic' });
    } finally { vi.useRealTimers(); }
  });

  it('a socratic debate is not auto-resumed and the skip is recorded', async () => {
    vi.useFakeTimers();
    try {
      const crossRespond = vi.fn();
      useDebateStore.setState({ saveDebate: vi.fn().mockResolvedValue(undefined) as never, crossRespond: crossRespond as never });
      mockApi.loadDebateSession.mockResolvedValue(legacySession({ protocol_id: 'socratic', interrupted_turn: interrupted }));
      await state().loadDebate('d-1');
      await vi.advanceTimersByTimeAsync(100);
      expect(crossRespond).not.toHaveBeenCalled();
      expect(messages()).toContain('Interrupted-turn auto-resume skipped for socratic protocol');
      expect(state().debateGenerating).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('a session without interrupted_turn adds no recovery entry and schedules nothing', async () => {
    const save = vi.fn();
    useDebateStore.setState({ saveDebate: save as never });
    mockApi.loadDebateSession.mockResolvedValue(legacySession());
    await state().loadDebate('d-1');
    expect(state().activeDebate!.transcript).toHaveLength(3);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('loadDebateFromData: what only the raw-data path does', () => {
  it('reads the id from the session, shows a clean state and skips the personal-load writes', () => {
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] as never, debateLoading: true });
    state().loadDebateFromData(makeSession({ id: 'community-1' }), { readOnly: true });
    expect(state()).toMatchObject({ activeDebateId: 'community-1', debateLoading: false, debateError: null, debateWarnings: [], communityReadOnly: true });
    expect(setActiveDebateId).not.toHaveBeenCalled();
    expect(mockApi.setDebateTemperature).not.toHaveBeenCalled();
  });

  it('defaults to read-only, honours readOnly false, and records the flag on the event', () => {
    state().loadDebateFromData(makeSession({ id: 'c-2' }));
    expect(state().communityReadOnly).toBe(true);
    expect(recorded('state.load').at(-1).data.readOnly).toBe(true);
    state().loadDebateFromData(makeSession({ id: 'c-3' }), { readOnly: false });
    expect(state().communityReadOnly).toBe(false);
    expect(recorded('state.load').at(-1).data.readOnly).toBe(false);
  });

  it('records "Debate loaded from data" and no debate.start event', () => {
    state().loadDebateFromData(makeSession({ id: 'c-4' }));
    expect(recorded('state.load')[0].message).toBe('Debate loaded from data');
    expect(recorded('debate.phase')).toHaveLength(0);
  });

  it('adds no interrupted-turn recovery: an interrupted_turn stays on the session', () => {
    state().loadDebateFromData(makeSession({ id: 'c-5', interrupted_turn: { speaker: 'skeptic', phase: 'debate', round: 1, timestamp: 't' } }));
    expect(state().activeDebate!.interrupted_turn).toBeDefined();
    expect(state().activeDebate!.transcript).toHaveLength(0);
  });

  it('does not run the load guard: it replaces an in-memory session that is further along', () => {
    useDebateStore.setState({ activeDebate: makeSession({ id: 'c-6', phase: 'concluding', transcript: [entry('a'), entry('b')] }) as never });
    state().loadDebateFromData(makeSession({ id: 'c-6', phase: 'setup', transcript: [] }));
    expect(state().activeDebate!.phase).toBe('setup');
  });

  it('seeds the gap-injection count from the session', () => {
    state().loadDebateFromData(makeSession({ id: 'c-7', gap_injections: [{}, {}, {}] }));
    expect(state().activeDebate!.gap_injections).toHaveLength(3);
  });
});
