// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 4: characterisation of the save path persistDebateToServer picks (Electron full save, first web save, delta,
// full-PUT re-baseline, empty delta, version_conflict fallback), written BEFORE the complexity refactor and passing on the
// unchanged code. saveDebateDelta.test.ts pins WHICH network call each path makes; this file pins what each path RECORDS and
// STORES: the state.save event (level, component, message, save_mode, save_version), the sessions-list row refresh, the
// _saveVersion stamps and the sync baseline. Same mock scaffold as saveDebateDelta.test.ts.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { create } from 'zustand';
import type { DebateStore } from '../types';
import { createSessionSlice } from '../slices/sessionSlice';
import type { DebateSession, DebateDelta } from '@lib/debate/types';

const mockSaveDebateSession = vi.fn<(session: unknown, caller?: string) => Promise<void>>();
const mockSaveDebateDelta = vi.fn<(delta: DebateDelta) => Promise<{ newVersion: number }>>();
const mockIsElectronMode = vi.fn<() => boolean>(() => false);
const mockRecords: Array<Record<string, unknown>> = [];
const mockRecord = vi.fn((event: Record<string, unknown>) => { mockRecords.push(event); });

vi.mock('@bridge', () => ({
  api: {
    saveDebateSession: (session: unknown, caller?: string) => mockSaveDebateSession(session, caller),
    saveDebateDelta: (delta: DebateDelta) => mockSaveDebateDelta(delta),
    listDebateSessionsMeta: vi.fn().mockResolvedValue([]),
    loadDebateSession: vi.fn().mockResolvedValue(null),
    deleteDebateSession: vi.fn().mockResolvedValue(undefined),
  },
  setActiveDebateId: vi.fn(),
  isElectronMode: () => mockIsElectronMode(),
}));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord }),
}));
vi.mock('../../../lib/analyticsEmitter', () => ({
  trackDebateAbandon: vi.fn(),
  trackDebateStart: vi.fn(),
}));
vi.mock('../../usePromptConfigStore', () => ({
  usePromptConfigStore: { getState: () => ({ exportSessionConfig: () => ({}) }) },
}));
vi.mock('../../useTaxonomyStore', () => ({
  useTaxonomyStore: { getState: () => ({ aiBackend: 'gemini', geminiModel: 'gemini-3.5-flash-lite-preview' }) },
}));
vi.mock('../shared/taxonomyContext', () => ({ resetDoctrinalAnchoringCache: vi.fn() }));
vi.mock('../shared/neutralCheckpoint', () => ({ resetNeutralMapping: vi.fn() }));
vi.mock('../shared/diagnostics', () => ({
  resetSignalHistory: vi.fn(),
  resetGapInjectionCount: vi.fn(),
  setGapInjectionCount: vi.fn(),
}));

function makeBaseSession(id = 'd1', v: number | null = 2): DebateSession {
  return {
    id,
    title: 'T',
    topic: { text: 'x' },
    phase: 'confrontation',
    transcript: [{ type: 'opening', id: 't0' }],
    updated_at: '2026-01-01T00:00:00.000Z',
    created_at: '2026-01-01T00:00:00.000Z',
    povers: [],
    active_povers: [],
    argument_network: { nodes: [{ id: 'n1', label: 'A' }], edges: [{ id: 'e1', from: 'n1', to: 'n1' }], mutations: [] },
    ...(v === null ? {} : { _saveVersion: v }),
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

function seed(store: Store, active: DebateSession, baseline?: { snapshot: DebateSession; version: number }) {
  store.setState({
    activeDebate: active as unknown as DebateStore['activeDebate'],
    sessions: [
      { id: 'd1', title: 'old title', updated_at: 'old', phase: 'old-phase' },
      { id: 'other', title: 'other title', updated_at: 'other-at', phase: 'other-phase' },
    ] as never,
    ...(baseline ? { _lastSyncedSnapshot: baseline.snapshot, _lastSyncedVersion: baseline.version } : { _lastSyncedSnapshot: null, _lastSyncedVersion: null }),
  });
}

const savedEvents = () => mockRecords.filter(r => r.type === 'state.save');
const dataOf = (r: Record<string, unknown>) => r.data as Record<string, unknown>;

describe('saveDebate: what each persist path records and stores (t/1590 step 4)', () => {
  let store: Store;
  beforeEach(() => {
    vi.clearAllMocks();
    mockRecords.length = 0;
    mockIsElectronMode.mockReturnValue(false);
    mockSaveDebateDelta.mockResolvedValue({ newVersion: 3 });
    mockSaveDebateSession.mockResolvedValue(undefined);
    store = createTestStore();
  });

  it('Electron: one full save with the caller, a state.save event with save_mode electron and no version, and the sessions row for THIS debate refreshed', async () => {
    mockIsElectronMode.mockReturnValue(true);
    const active = makeBaseSession('d1', 2);
    active.title = 'new title';
    active.updated_at = 'new-at';
    seed(store, active, { snapshot: makeBaseSession('d1', 2), version: 2 });

    await store.getState().saveDebate('the-caller');

    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect(mockSaveDebateSession.mock.calls[0][1]).toBe('the-caller');
    const events = savedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ component: 'debate-store', level: 'info', debate_id: 'd1', message: 'Debate saved' });
    expect(dataOf(events[0]).save_mode).toBe('electron');
    expect(dataOf(events[0]).save_version).toBeUndefined();
    expect(dataOf(events[0]).caller).toBe('the-caller');
    expect(dataOf(events[0]).phase).toBe('confrontation');
    const rows = store.getState().sessions as unknown as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ id: 'd1', title: 'new title', updated_at: 'new-at', phase: 'confrontation' });
    expect(rows[1]).toEqual({ id: 'other', title: 'other title', updated_at: 'other-at', phase: 'other-phase' });
    // Electron keeps no version bookkeeping
    expect(store.getState()._lastSyncedVersion).toBe(2);
    expect((active as unknown as { _saveVersion: number })._saveVersion).toBe(2);
  });

  it('web first save: stamps _saveVersion + 1 (0 when absent), full-PUTs, seeds the baseline with a CLONE of what was sent, records save_mode full with that version', async () => {
    const active = makeBaseSession('d1', null);
    seed(store, active);

    await store.getState().saveDebate('first');

    expect(mockSaveDebateDelta).not.toHaveBeenCalled();
    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect(mockSaveDebateSession.mock.calls[0][0]).toBe(active);
    expect((active as unknown as { _saveVersion: number })._saveVersion).toBe(1);
    expect(store.getState()._lastSyncedVersion).toBe(1);
    const snap = store.getState()._lastSyncedSnapshot as unknown as DebateSession;
    expect(snap).not.toBe(active);
    expect(snap).toEqual(active);
    const events = savedEvents();
    expect(events).toHaveLength(1);
    expect(dataOf(events[0]).save_mode).toBe('full');
    expect(dataOf(events[0]).save_version).toBe(1);
    const rows = store.getState().sessions as unknown as Array<Record<string, unknown>>;
    expect(rows[0].title).toBe('T');
    expect(rows[1].title).toBe('other title');
  });

  it('web first save of a session that already carries _saveVersion 4 stamps 5', async () => {
    const active = makeBaseSession('d1', 4);
    seed(store, active);

    await store.getState().saveDebate('first-v4');

    expect((active as unknown as { _saveVersion: number })._saveVersion).toBe(5);
    expect(store.getState()._lastSyncedVersion).toBe(5);
    expect(dataOf(savedEvents()[0]).save_version).toBe(5);
  });

  it('a delta save adopts the version the server returns on the debate AND on the new baseline, and records save_mode delta with it', async () => {
    const snapshot = makeBaseSession('d1', 2);
    const active = structuredClone(snapshot);
    active.transcript.push({ type: 'statement', id: 't1' } as never);
    mockSaveDebateDelta.mockResolvedValue({ newVersion: 7 });
    seed(store, active, { snapshot, version: 2 });

    await store.getState().saveDebate('delta');

    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect((active as unknown as { _saveVersion: number })._saveVersion).toBe(7);
    expect(store.getState()._lastSyncedVersion).toBe(7);
    const snap = store.getState()._lastSyncedSnapshot as unknown as { _saveVersion: number; transcript: unknown[] };
    expect(snap._saveVersion).toBe(7);
    expect(snap.transcript).toHaveLength(2);
    expect(snap).not.toBe(active);
    const events = savedEvents();
    expect(events).toHaveLength(1);
    expect(dataOf(events[0]).save_mode).toBe('delta');
    expect(dataOf(events[0]).save_version).toBe(7);
  });

  it('an empty delta records exactly one info event "Debate save skipped — no changes since last sync" (save_mode noop) and does NOT refresh the sessions row', async () => {
    const snapshot = makeBaseSession('d1', 2);
    const active = structuredClone(snapshot);
    seed(store, active, { snapshot, version: 2 });
    const rowsBefore = store.getState().sessions;

    await store.getState().saveDebate('noop');

    const events = savedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ component: 'debate-store', level: 'info', debate_id: 'd1', message: 'Debate save skipped — no changes since last sync' });
    expect(dataOf(events[0]).save_mode).toBe('noop');
    expect(store.getState().sessions).toBe(rowsBefore);
  });

  it('a change the delta cannot represent (a truncated transcript) full-PUTs and re-baselines from the CURRENT synced version + 1', async () => {
    const snapshot = makeBaseSession('d1', 2);
    snapshot.transcript.push({ type: 'statement', id: 't1' } as never);
    const active = structuredClone(snapshot);
    active.transcript = [active.transcript[0]]; // truncation
    seed(store, active, { snapshot, version: 6 });

    await store.getState().saveDebate('truncate');

    expect(mockSaveDebateDelta).not.toHaveBeenCalled();
    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect((active as unknown as { _saveVersion: number })._saveVersion).toBe(7);
    expect(store.getState()._lastSyncedVersion).toBe(7);
    const events = savedEvents();
    expect(dataOf(events[0]).save_mode).toBe('full');
    expect(dataOf(events[0]).save_version).toBe(7);
  });

  it('version_conflict WITH a currentVersion: one warn state.save-coalesced naming the server version, then a full PUT stamped currentVersion + 1', async () => {
    const snapshot = makeBaseSession('d1', 2);
    const active = structuredClone(snapshot);
    active.transcript.push({ type: 'statement', id: 't1' } as never);
    seed(store, active, { snapshot, version: 2 });
    const conflict = Object.assign(new Error('stale'), { errorCode: 'version_conflict', currentVersion: 9 });
    mockSaveDebateDelta.mockRejectedValueOnce(conflict);

    await store.getState().saveDebate('conflict');

    const warns = mockRecords.filter(r => r.type === 'state.save-coalesced' && r.level === 'warn');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({ component: 'debate-store', debate_id: 'd1', message: 'Delta save version_conflict (server at 9) — falling back to full PUT' });
    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect(store.getState()._lastSyncedVersion).toBe(10);
    const events = savedEvents();
    expect(events).toHaveLength(1);
    expect(dataOf(events[0]).save_mode).toBe('full');
    expect(dataOf(events[0]).save_version).toBe(10);
  });

  it('version_conflict WITHOUT a numeric currentVersion: the warn says "server at ?" and the full PUT stamps the synced version + 1', async () => {
    const snapshot = makeBaseSession('d1', 2);
    const active = structuredClone(snapshot);
    active.transcript.push({ type: 'statement', id: 't1' } as never);
    seed(store, active, { snapshot, version: 2 });
    const conflict = Object.assign(new Error('stale'), { errorCode: 'version_conflict' });
    mockSaveDebateDelta.mockRejectedValueOnce(conflict);

    await store.getState().saveDebate('conflict-nocv');

    const warns = mockRecords.filter(r => r.type === 'state.save-coalesced' && r.level === 'warn');
    expect(warns).toHaveLength(1);
    expect(warns[0].message).toBe('Delta save version_conflict (server at ?) — falling back to full PUT');
    expect(store.getState()._lastSyncedVersion).toBe(3);
    expect(dataOf(savedEvents()[0]).save_version).toBe(3);
  });

  it('version_conflict with a NON-numeric currentVersion ("9") prints it in the warn but stamps from the synced version, not from it', async () => {
    const snapshot = makeBaseSession('d1', 2);
    const active = structuredClone(snapshot);
    active.transcript.push({ type: 'statement', id: 't1' } as never);
    seed(store, active, { snapshot, version: 2 });
    mockSaveDebateDelta.mockRejectedValueOnce(Object.assign(new Error('stale'), { errorCode: 'version_conflict', currentVersion: '9' }));

    await store.getState().saveDebate('conflict-str');

    const warns = mockRecords.filter(r => r.type === 'state.save-coalesced' && r.level === 'warn');
    expect(warns[0].message).toBe('Delta save version_conflict (server at 9) — falling back to full PUT');
    expect(store.getState()._lastSyncedVersion).toBe(3);
  });

  it('a baseline with only ONE half set (version without snapshot, or snapshot without version) still takes the first-save full PUT, never a delta', async () => {
    const active = makeBaseSession('d1', 4);
    seed(store, active);
    store.setState({ _lastSyncedVersion: 4, _lastSyncedSnapshot: null });
    await store.getState().saveDebate('half-1');
    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect(mockSaveDebateDelta).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mockSaveDebateSession.mockResolvedValue(undefined);
    mockSaveDebateDelta.mockResolvedValue({ newVersion: 3 });
    const active2 = makeBaseSession('d1', 4);
    seed(store, active2);
    store.setState({ _lastSyncedVersion: null, _lastSyncedSnapshot: makeBaseSession('d1', 4) });
    await store.getState().saveDebate('half-2');
    expect(mockSaveDebateSession).toHaveBeenCalledTimes(1);
    expect(mockSaveDebateDelta).not.toHaveBeenCalled();
  });

  it('a delta error with NO errorCode is rethrown to the outer handler (no full-PUT fallback, no state.save event)', async () => {
    const snapshot = makeBaseSession('d1', 2);
    const active = structuredClone(snapshot);
    active.transcript.push({ type: 'statement', id: 't1' } as never);
    seed(store, active, { snapshot, version: 2 });
    mockSaveDebateDelta.mockRejectedValue(new Error('network down'));

    await store.getState().saveDebate('plain-error');

    expect(mockSaveDebateSession).not.toHaveBeenCalled();
    expect(savedEvents()).toHaveLength(0);
    expect(store.getState()._lastSyncedVersion).toBe(2);
  });
});
