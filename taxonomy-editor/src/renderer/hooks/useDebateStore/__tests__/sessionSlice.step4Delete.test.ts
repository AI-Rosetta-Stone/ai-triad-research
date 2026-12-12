// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 4: characterisation of deleteDebate and createConflictDebate, written BEFORE the complexity refactor and
// passing on the unchanged code. It pins what each produces: the recorder events (type, level, component, message, ids),
// the store changes, the bridge calls, and the exact source text a conflict debate is created from.
// The harness is imported FIRST so its hoisted mocks register before the store import resolves.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi, mockTaxonomyState } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { setActiveDebateId } from '@bridge';
import { trackDebateAbandon } from '../../../lib/analyticsEmitter';

const { recorded, eventContexts } = vi.hoisted(() => ({
  recorded: [] as Array<Record<string, unknown>>,
  eventContexts: [] as Array<Record<string, unknown>>,
}));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({
    record: (ev: Record<string, unknown>) => { recorded.push(ev); },
    setEventContext: (ctx: Record<string, unknown>) => { eventContexts.push(ctx); },
  }),
}));
vi.mock('../../../lib/analyticsEmitter', () => ({
  trackDebateAbandon: vi.fn(),
  trackDebateStart: vi.fn(),
  trackEvent: vi.fn(),
}));

beforeEach(() => {
  recorded.length = 0;
  eventContexts.length = 0;
  vi.mocked(setActiveDebateId).mockClear();
  vi.mocked(trackDebateAbandon).mockClear();
  mockApi.deleteDebateSession.mockReset();
  mockApi.deleteDebateSession.mockResolvedValue(undefined);
});

describe('deleteDebate: what it records, clears and tracks (t/1590 step 4)', () => {
  it('deleting the ACTIVE debate clears the session state, the bridge id and the recorder context, then refreshes and records the end', async () => {
    const loadSessions = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({
      activeDebateId: 'd-act', activeDebate: makeSession({ id: 'd-act' }) as never, debateModel: 'some-model', communityReadOnly: true, loadSessions,
    });

    await useDebateStore.getState().deleteDebate('d-act');

    const s = useDebateStore.getState();
    expect(s.activeDebateId).toBeNull();
    expect(s.activeDebate).toBeNull();
    expect(s.debateModel).toBeNull();
    expect(s.communityReadOnly).toBe(false);
    expect(setActiveDebateId).toHaveBeenCalledWith(null);
    expect(eventContexts).toEqual([{ debate_id: undefined, run_id: undefined, phase: undefined, round: undefined, turn_index: undefined, speaker: undefined }]);
    expect(loadSessions).toHaveBeenCalledTimes(1);
    expect(recorded).toEqual([
      { type: 'lifecycle', component: 'debate-store', level: 'info', debate_id: 'd-act', message: 'Debate deleted' },
      { type: 'debate.lifecycle', component: 'debate-store', level: 'info', debate_id: 'd-act', message: 'debate.ended', data: { reason: 'deleted' } },
    ]);
    expect(trackDebateAbandon).toHaveBeenCalledWith('d-act', 'deleted');
  });

  it('deleting ANOTHER debate leaves the active one, the bridge id and the recorder context alone, but still refreshes, records and tracks', async () => {
    const loadSessions = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ activeDebateId: 'keep', activeDebate: makeSession({ id: 'keep' }) as never, loadSessions });

    await useDebateStore.getState().deleteDebate('other');

    expect(useDebateStore.getState().activeDebateId).toBe('keep');
    expect(useDebateStore.getState().activeDebate).not.toBeNull();
    expect(setActiveDebateId).not.toHaveBeenCalled();
    expect(eventContexts).toEqual([]);
    expect(loadSessions).toHaveBeenCalledTimes(1);
    expect(recorded.map(r => r.message)).toEqual(['Debate deleted', 'debate.ended']);
    expect(recorded.every(r => r.debate_id === 'other')).toBe(true);
    expect(trackDebateAbandon).toHaveBeenCalledWith('other', 'deleted');
  });

  it('a failed delete records the exact error event, rethrows the SAME error, and does no bookkeeping', async () => {
    const loadSessions = vi.fn().mockResolvedValue(undefined);
    const boom = new TypeError('HTTP 500');
    mockApi.deleteDebateSession.mockRejectedValueOnce(boom);
    useDebateStore.setState({ activeDebateId: 'd-f', activeDebate: makeSession({ id: 'd-f' }) as never, loadSessions });

    await expect(useDebateStore.getState().deleteDebate('d-f')).rejects.toBe(boom);

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      type: 'system.error', debate_id: 'd-f', component: 'debate-store', level: 'error', message: 'Failed to delete debate',
      error: { name: 'TypeError', message: 'TypeError: HTTP 500' },
    });
    expect(loadSessions).not.toHaveBeenCalled();
    expect(setActiveDebateId).not.toHaveBeenCalled();
    expect(trackDebateAbandon).not.toHaveBeenCalled();
  });

  it('a refresh failure records ONE warn naming the debate and the stale list, and skips the end events and the tracking', async () => {
    const loadSessions = vi.fn().mockRejectedValue(new RangeError('timeout'));
    useDebateStore.setState({ activeDebateId: 'd-w', activeDebate: makeSession({ id: 'd-w' }) as never, loadSessions });

    await expect(useDebateStore.getState().deleteDebate('d-w')).resolves.toBeUndefined();

    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      type: 'system.error', debate_id: 'd-w', component: 'debate-store', level: 'warn',
      message: 'Debate d-w deleted, but the follow-up refresh failed (WARN: the session list may be stale until the next refresh)',
      error: { name: 'RangeError', message: 'RangeError: timeout' },
    });
    expect(trackDebateAbandon).not.toHaveBeenCalled();
    // the active-debate reset ran BEFORE the refresh, so it still happened
    expect(useDebateStore.getState().activeDebateId).toBeNull();
  });
});

describe('createConflictDebate: the source text and the create/save calls (t/1590 step 4)', () => {
  const node = (id: string, label: string, description: string) => ({ id, label, description });
  const baseConflict = {
    claim_id: 'c-1', claim_label: 'The label', description: 'The description', status: 'open',
    instances: [] as unknown[], linked_taxonomy_nodes: [] as string[], human_notes: [] as unknown[],
  };

  let createDebate: ReturnType<typeof vi.fn>;
  let saveDebate: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    createDebate = vi.fn().mockResolvedValue('new-debate-id');
    saveDebate = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ createDebate, saveDebate } as never);
    mockTaxonomyState.accelerationist = { nodes: [] };
    mockTaxonomyState.safetyist = { nodes: [] };
    mockTaxonomyState.skeptic = { nodes: [] };
    mockTaxonomyState.situations = { nodes: [] };
  });

  it('an unknown claim id throws "Conflict <id> not found" and creates nothing', async () => {
    mockTaxonomyState.conflicts = [{ ...baseConflict }];
    await expect(useDebateStore.getState().createConflictDebate('nope')).rejects.toThrow('Conflict nope not found');
    expect(createDebate).not.toHaveBeenCalled();
    expect(saveDebate).not.toHaveBeenCalled();
  });

  it('a bare conflict (no instances, links or notes) has only the header block and no section headings', async () => {
    mockTaxonomyState.conflicts = [{ ...baseConflict }];

    const id = await useDebateStore.getState().createConflictDebate('c-1');

    expect(id).toBe('new-debate-id');
    expect(createDebate).toHaveBeenCalledTimes(1);
    const [topic, povers, userIsPover, sourceType, claimId, source] = createDebate.mock.calls[0];
    expect(topic).toBe('Conflict: The label');
    expect(povers).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(userIsPover).toBe(false);
    expect(sourceType).toBe('topic');
    expect(claimId).toBe('c-1');
    expect(source).toBe('=== CONFLICT: c-1 ===\nClaim: The label\nDescription: The description\nStatus: open');
    expect(saveDebate).toHaveBeenCalledWith('createConflictDebate');
  });

  it('every section is written in order with its blank-line-separated heading: instances, linked nodes, human notes', async () => {
    mockTaxonomyState.safetyist = { nodes: [node('saf-1', 'Safe', 'Safe desc')] };
    mockTaxonomyState.situations = { nodes: [node('sit-1', 'Sit', 'Sit desc')] };
    mockTaxonomyState.conflicts = [{
      ...baseConflict,
      instances: [{ doc_id: 'doc-1', stance: 'supports', assertion: 'A1' }, { doc_id: 'doc-2', stance: 'opposes', assertion: 'A2' }],
      linked_taxonomy_nodes: ['saf-1', 'sit-1', 'missing-9'],
      human_notes: [{ author: 'Ann', date: '2026-01-02', note: 'N1' }],
    }];

    await useDebateStore.getState().createConflictDebate('c-1');

    expect(createDebate.mock.calls[0][5]).toBe([
      '=== CONFLICT: c-1 ===', 'Claim: The label', 'Description: The description', 'Status: open',
      '', '=== DOCUMENTED INSTANCES ===', '- [doc-1] (supports): A1', '- [doc-2] (opposes): A2',
      '', '=== LINKED TAXONOMY NODES ===', '[saf-1] Safe: Safe desc', '[sit-1] Sit: Sit desc',
      '', '=== HUMAN NOTES ===', '- Ann (2026-01-02): N1',
    ].join('\n'));
  });

  it('a linked id found in a camp stops at the FIRST camp holding it, and is also written once more when a situation has the same id', async () => {
    mockTaxonomyState.accelerationist = { nodes: [node('dup-1', 'FromAcc', 'acc desc')] };
    mockTaxonomyState.skeptic = { nodes: [node('dup-1', 'FromSkp', 'skp desc')] };
    mockTaxonomyState.situations = { nodes: [node('dup-1', 'FromSit', 'sit desc')] };
    mockTaxonomyState.conflicts = [{ ...baseConflict, linked_taxonomy_nodes: ['dup-1'] }];

    await useDebateStore.getState().createConflictDebate('c-1');

    const source = createDebate.mock.calls[0][5] as string;
    expect(source.endsWith('=== LINKED TAXONOMY NODES ===\n[dup-1] FromAcc: acc desc\n[dup-1] FromSit: sit desc')).toBe(true);
    expect(source).not.toContain('FromSkp');
  });

  it('a camp whose file is not loaded is skipped (not a crash), and a null situations file is skipped too', async () => {
    mockTaxonomyState.accelerationist = null as never;
    mockTaxonomyState.safetyist = { nodes: [node('saf-2', 'S2', 'd2')] };
    mockTaxonomyState.situations = null as never;
    mockTaxonomyState.conflicts = [{ ...baseConflict, linked_taxonomy_nodes: ['saf-2', 'sit-x'] }];

    await useDebateStore.getState().createConflictDebate('c-1');

    expect((createDebate.mock.calls[0][5] as string).endsWith('=== LINKED TAXONOMY NODES ===\n[saf-2] S2: d2')).toBe(true);
  });

  // Gate survivor (RefactorerComplex, #6874): removing `await enterClarificationOrBegin(get)` passed every test because the
  // mocked createDebate leaves no activeDebate, so the call returned at once. With an active debate it must decide the phase
  // BEFORE the save: a watch-only conflict debate (user_is_pover false) begins and opens, a human-seat one waits in clarification.
  it('a watch-only conflict debate begins and runs the opening statements, in order, before the save', async () => {
    mockTaxonomyState.conflicts = [{ ...baseConflict }];
    const order: string[] = [];
    const beginDebate = vi.fn(async () => { order.push('begin'); });
    const runOpeningStatements = vi.fn(async () => { order.push('openings'); });
    const updatePhase = vi.fn();
    saveDebate.mockImplementation(async () => { order.push('save'); });
    useDebateStore.setState({ activeDebate: makeSession({ id: 'new-debate-id', user_is_pover: false }), beginDebate, runOpeningStatements, updatePhase } as never);

    await useDebateStore.getState().createConflictDebate('c-1');

    expect(order).toEqual(['begin', 'openings', 'save']);
    expect(runOpeningStatements).toHaveBeenCalledWith('enterClarificationOrBegin');
    expect(updatePhase).not.toHaveBeenCalled();
  });

  it('a conflict debate with a human seat waits in clarification: no begin, no openings, then the save', async () => {
    mockTaxonomyState.conflicts = [{ ...baseConflict }];
    const order: string[] = [];
    const beginDebate = vi.fn();
    const runOpeningStatements = vi.fn();
    const updatePhase = vi.fn((phase: string) => { order.push(`phase:${phase}`); });
    saveDebate.mockImplementation(async () => { order.push('save'); });
    useDebateStore.setState({ activeDebate: makeSession({ id: 'new-debate-id', user_is_pover: true }), beginDebate, runOpeningStatements, updatePhase } as never);

    await useDebateStore.getState().createConflictDebate('c-1');

    expect(order).toEqual(['phase:clarification', 'save']);
    expect(beginDebate).not.toHaveBeenCalled();
    expect(runOpeningStatements).not.toHaveBeenCalled();
  });
});
