// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 5: characterisation of saveDebate's guards, bookkeeping and catch paths, written BEFORE the complexity
// refactor and passing on the unchanged code. sessionSlice.step4Save.test.ts pins what each PERSIST path records; saveDebate
// Coalescing.test.ts pins the coalescing, degraded-save and breaker arms; runLeaseSingleFlight.test.ts pins the viewer skip
// end to end. This file pins the rest of the function: the early returns (no debate, read-only community debate, published
// community copy, another window's run lease), the in-flight coalesce record, the prompt_config stamp, the post-save
// notify and breaker reset, and the exact records of the ordinary-error and 409 catch arms.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { create } from 'zustand';
import type { DebateStore } from '../types';
import { createSessionSlice } from '../slices/sessionSlice';
import type { DebateSession } from '@lib/debate/types';

const mockSaveDebateSession = vi.fn<(session: unknown, caller?: string) => Promise<void>>();
const mockRecords: Array<Record<string, unknown>> = [];
const mockRecord = vi.fn((event: Record<string, unknown>) => { mockRecords.push(event); });
const mockExportSessionConfig = vi.fn<() => Record<string, unknown>>(() => ({}));
const mockLeaseHolder = vi.fn<(id: string) => unknown>(() => null);
const mockNotifySaved = vi.fn<(id: string) => void>();

vi.mock('@bridge', () => ({
  api: {
    saveDebateSession: (session: unknown, caller?: string) => mockSaveDebateSession(session, caller),
    listDebateSessionsMeta: vi.fn().mockResolvedValue([]),
    loadDebateSession: vi.fn().mockResolvedValue(null),
    deleteDebateSession: vi.fn().mockResolvedValue(undefined),
  },
  setActiveDebateId: vi.fn(),
  isElectronMode: () => true, // the simplest persist path: one full save per call
}));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord }),
}));
vi.mock('../../../lib/analyticsEmitter', () => ({ trackDebateAbandon: vi.fn(), trackDebateStart: vi.fn() }));
vi.mock('../../usePromptConfigStore', () => ({
  usePromptConfigStore: { getState: () => ({ exportSessionConfig: () => mockExportSessionConfig() }) },
}));
vi.mock('../../useTaxonomyStore', () => ({
  useTaxonomyStore: { getState: () => ({ aiBackend: 'gemini', geminiModel: 'gemini-3.5-flash-lite-preview' }) },
}));
vi.mock('../shared/debateRunLease', () => ({
  getRemoteRunLeaseHolder: (id: string) => mockLeaseHolder(id),
  notifyDebateSaved: (id: string) => mockNotifySaved(id),
}));
vi.mock('../shared/taxonomyContext', () => ({ resetDoctrinalAnchoringCache: vi.fn() }));
vi.mock('../shared/neutralCheckpoint', () => ({ resetNeutralMapping: vi.fn() }));
vi.mock('../shared/diagnostics', () => ({
  resetSignalHistory: vi.fn(),
  resetGapInjectionCount: vi.fn(),
  setGapInjectionCount: vi.fn(),
}));

function makeDebate(id = 'd1', extra: Record<string, unknown> = {}): DebateSession {
  return {
    id, title: 'T', topic: { text: 'x' }, phase: 'confrontation',
    transcript: [{ type: 'opening', id: 't0' }, { type: 'statement', id: 't1' }],
    updated_at: '2026-01-01T00:00:00.000Z', created_at: '2026-01-01T00:00:00.000Z',
    povers: [], active_povers: [],
    ...extra,
  } as unknown as DebateSession;
}

function createTestStore() {
  return create<Pick<DebateStore, keyof ReturnType<typeof createSessionSlice>>>()((set, get, store) => ({
    ...createSessionSlice(
      set as Parameters<typeof createSessionSlice>[0],
      get as Parameters<typeof createSessionSlice>[1],
      store as Parameters<typeof createSessionSlice>[2],
    ),
    debateError: null,
  }));
}
type Store = ReturnType<typeof createTestStore>;

const seed = (store: Store, debate: DebateSession | null, extra: Record<string, unknown> = {}) =>
  store.setState({ activeDebate: debate as unknown as DebateStore['activeDebate'], ...extra } as never);

let store: Store;
beforeEach(() => {
  vi.clearAllMocks();
  mockRecords.length = 0;
  mockSaveDebateSession.mockResolvedValue(undefined);
  mockExportSessionConfig.mockReturnValue({});
  mockLeaseHolder.mockReturnValue(null);
  store = createTestStore();
});

describe('saveDebate: the early returns (t/1590 step 5)', () => {
  it('no active debate: nothing is written, recorded or notified, and the in-flight flag is untouched', async () => {
    seed(store, null);
    await store.getState().saveDebate('x');
    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(mockRecords).toHaveLength(0);
    expect(mockNotifySaved).not.toHaveBeenCalled();
    expect(store.getState()._saveInFlight).toBeFalsy();
  });

  it('a read-only community debate is never written and nothing is recorded (t/2401)', async () => {
    seed(store, makeDebate(), { communityReadOnly: true });
    await store.getState().saveDebate('x');
    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(mockRecords).toHaveLength(0);
  });

  it('a published community copy is refused with ONE warn naming the caller and the debate, and nothing is written (t/925)', async () => {
    seed(store, makeDebate('pub-1', { community_metadata: { published: true } }));
    await store.getState().saveDebate('DebateWorkspace:autoSave');
    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(mockRecords).toEqual([{
      type: 'system.error', component: 'debate-store', level: 'warn', debate_id: 'pub-1',
      message: 'WARN: refused to save a published community debate to the personal store (caller DebateWorkspace:autoSave; fallback: no write)',
    }]);
  });

  it('a user\'s own copy of a community debate (copied_from_community set) IS saved', async () => {
    seed(store, makeDebate('own-1', { community_metadata: { published: true }, copied_from_community: 'c-9' }));
    await store.getState().saveDebate('x');
    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
  });

  it('another window holds the run lease: a user edit records the viewer skip (user_edit true, caller, holder) and tells the user; nothing is written', async () => {
    mockLeaseHolder.mockReturnValue({ windowId: 'win-2', startedAt: 77, caller: 'runOpeningStatements:x' });
    seed(store, makeDebate('d1'));

    await store.getState().saveDebate('togglePover');

    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(mockRecords).toEqual([{
      type: 'state.save', component: 'debate-store', level: 'warn', debate_id: 'd1',
      message: 'Save skipped — another window holds this debate\'s run lease (viewer)',
      data: { caller: 'togglePover', user_edit: true, holder: { window: 'win-2', caller: 'runOpeningStatements:x' } },
    }]);
    expect(store.getState().debateError).toBe('This debate is running in another window, so this change wasn\'t saved. Make it in that window, or after the run finishes.');
  });

  it('a BACKGROUND save under a lease is skipped quietly: recorded once per holder, no user error', async () => {
    mockLeaseHolder.mockReturnValue({ windowId: 'win-3', startedAt: 5, caller: 'c' });
    seed(store, makeDebate('d-bg'));

    await store.getState().saveDebate('auto-save');
    await store.getState().saveDebate('auto-save');

    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(mockRecords.filter(r => r.type === 'state.save')).toHaveLength(1);
    expect((mockRecords[0].data as Record<string, unknown>).user_edit).toBe(false);
    expect(store.getState().debateError).toBeNull();
  });

  it('a save already in flight coalesces: the dirty flag is set, ONE info record names the caller, and nothing is written', async () => {
    seed(store, makeDebate('d1'), { _saveInFlight: true, _saveDirty: false });

    await store.getState().saveDebate('caller-x');

    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(store.getState()._saveDirty).toBe(true);
    expect(store.getState()._saveInFlight).toBe(true);
    expect(mockRecords).toEqual([{
      type: 'state.save-coalesced', component: 'debate-store', level: 'info', debate_id: 'd1',
      message: 'Save coalesced (in-flight), caller: caller-x',
    }]);
  });
});

describe('saveDebate: the success bookkeeping (t/1590 step 5)', () => {
  it('stamps prompt_config on the debate when the prompt store exports a non-empty config, and not when it is empty', async () => {
    const withConfig = makeDebate('d1');
    seed(store, withConfig);
    mockExportSessionConfig.mockReturnValue({ temperature: 0.4 });
    await store.getState().saveDebate('x');
    expect((withConfig as unknown as Record<string, unknown>).prompt_config).toEqual({ temperature: 0.4 });

    const without = makeDebate('d2');
    seed(store, without);
    mockExportSessionConfig.mockReturnValue({});
    await store.getState().saveDebate('x');
    expect(without as unknown as Record<string, unknown>).not.toHaveProperty('prompt_config');
  });

  it('rebuilds the overview diagnostics BEFORE the write: the copy that reaches the save has fresh aggregates, not the stale ones (Quality p/57#888)', async () => {
    const debate = makeDebate('d-ov', { diagnostics: { overview: { move_type_counts: { stale: 9 }, disagreement_type_counts: { stale: 9 }, claims_accepted: 7, claims_rejected: 8 }, entries: undefined } });
    (debate as unknown as { transcript: unknown[] }).transcript = [{ id: 's1', type: 'statement', metadata: { move_types: ['CONCEDE'], disagreement_type: 'values' } }];
    seed(store, debate);
    let overviewAtWrite: unknown = null;
    mockSaveDebateSession.mockImplementation(async (session: unknown) => { overviewAtWrite = JSON.parse(JSON.stringify((session as { diagnostics: { overview: unknown } }).diagnostics.overview)); });

    await store.getState().saveDebate('x');

    expect(overviewAtWrite).toMatchObject({ move_type_counts: { CONCEDE: 1 }, disagreement_type_counts: { values: 1 }, claims_accepted: 0, claims_rejected: 0 });
  });

  it('notifies the run lease of the saved debate id, after the write, and releases the in-flight flag', async () => {
    seed(store, makeDebate('d-n'));
    mockSaveDebateSession.mockImplementation(async () => { expect(mockNotifySaved).not.toHaveBeenCalled(); });

    await store.getState().saveDebate('x');

    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect(mockNotifySaved).toHaveBeenCalledWith('d-n');
    expect(store.getState()._saveInFlight).toBe(false);
    expect(store.getState()._saveDirty).toBe(false);
  });

  it('a save after breaker retries clears the retry counter AND the error; with no retries it leaves an unrelated error alone', async () => {
    seed(store, makeDebate('d1'), { _breakerRetryCount: 2, debateError: 'paused' });
    await store.getState().saveDebate('x');
    expect(store.getState()._breakerRetryCount).toBe(0);
    expect(store.getState().debateError).toBeNull();

    seed(store, makeDebate('d1'), { _breakerRetryCount: 0, debateError: 'unrelated problem' });
    await store.getState().saveDebate('x');
    expect(store.getState().debateError).toBe('unrelated problem');
  });
});

describe('saveDebate: the catch arms (t/1590 step 5)', () => {
  it('an ordinary failure records ONE state.error with the caller, payload size, turn count and no degradation, sets the user message, and releases the flags', async () => {
    const err = new Error('disk is on fire');
    mockSaveDebateSession.mockRejectedValue(err);
    const debate = makeDebate('d-e');
    seed(store, debate);

    await store.getState().saveDebate('caller-e');

    const errors = mockRecords.filter(r => r.type === 'state.error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      component: 'debate-store', level: 'error', debate_id: 'd-e', message: 'Failed to save debate',
      error: { name: 'SaveError', message: String(err), stack: err.stack },
      data: { caller: 'caller-e', turn_count: 2, save_degraded: false, at_risk_turns: expect.any(Number) },
    });
    expect((errors[0].data as Record<string, unknown>).payload_bytes).toBe(JSON.stringify(debate).length);
    expect(typeof store.getState().debateError).toBe('string');
    expect(store.getState().debateError).not.toBeNull();
    expect(store.getState()._saveInFlight).toBe(false);
    expect(mockNotifySaved).not.toHaveBeenCalled();
  });

  it('a 409 save_in_progress is benign: dirty flag set, ONE info record, no error text, no state.error', async () => {
    mockSaveDebateSession.mockRejectedValueOnce(Object.assign(new Error('409'), { errorCode: 'save_in_progress' }));
    seed(store, makeDebate('d-409'));
    // the dirty flag triggers one coalesced follow-up save; let it succeed
    await store.getState().saveDebate('x');

    const info = mockRecords.filter(r => r.type === 'state.save-coalesced');
    expect(info[0]).toEqual({
      type: 'state.save-coalesced', component: 'debate-store', level: 'info', debate_id: 'd-409',
      message: 'Server 409 save_in_progress — will retry via coalesced follow-up',
    });
    expect(mockRecords.filter(r => r.type === 'state.error')).toHaveLength(0);
    expect(store.getState().debateError).toBeNull();
  });

  it('the follow-up after a dirty flag is a save with the caller "coalesced-followup"', async () => {
    mockSaveDebateSession.mockRejectedValueOnce(Object.assign(new Error('409'), { errorCode: 'save_in_progress' }));
    seed(store, makeDebate('d-f'));

    await store.getState().saveDebate('first');
    await vi.waitFor(() => expect(mockSaveDebateSession).toHaveBeenCalledTimes(2));

    expect(mockSaveDebateSession.mock.calls[1][1]).toBe('coalesced-followup');
  });
});
