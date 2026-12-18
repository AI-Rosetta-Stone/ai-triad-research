// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2473 (PI UX t/2470): the first delete takes the restore point, a later delete keeps the first, undo reverts the last delete only, and "Restore original" brings back
// the transcript, diagnostics and argument network exactly.
import { describe, it, expect } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

const entry = (id: string, content: string) => ({ id, timestamp: 't', type: 'statement', speaker: 'accelerationist', content, taxonomy_refs: [] });

function open() {
  const session = makeSession({
    transcript: [entry('e1', 'one'), entry('e2', 'two'), entry('e3', 'three')],
    diagnostics: {
      enabled: true,
      entries: { e1: { prompt: 'p1', raw_response: 'r1', model: 'm' }, e2: { prompt: 'p2', raw_response: 'r2', model: 'm' }, e3: { prompt: 'p3', raw_response: 'r3', model: 'm' } },
      overview: { total_ai_calls: 3, total_response_time_ms: 1, claims_accepted: 0, claims_rejected: 0, move_type_counts: {}, disagreement_type_counts: {} },
    },
    argument_network: {
      nodes: [
        { id: 'AN-1', text: 'c1', speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1 },
        { id: 'AN-2', text: 'c2', speaker: 'accelerationist', source_entry_id: 'e2', taxonomy_refs: [], turn_number: 2 },
      ],
      edges: [{ source: 'AN-1', target: 'AN-2', type: 'attacks' }],
    },
  });
  const original = JSON.parse(JSON.stringify(session));
  useDebateStore.setState({ activeDebate: session as never, deleteUndo: null });
  return original;
}
const active = () => useDebateStore.getState().activeDebate!;

describe('restore point and undo (t/2473)', () => {
  it('the first delete takes the snapshot of the debate before it, with no restore point inside it', async () => {
    const original = open();
    await useDebateStore.getState().deleteTranscriptEntries(['e1']);
    expect(active().transcript.map(e => e.id)).toEqual(['e2', 'e3']);
    expect(active().restore_point?.reason).toBe('delete');
    expect(active().restore_point?.session).toEqual(original);
    expect(active().restore_point?.session).not.toHaveProperty('restore_point');
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('a second delete keeps the first restore point', async () => {
    const original = open();
    await useDebateStore.getState().deleteTranscriptEntries(['e1']);
    const first = active().restore_point;
    await useDebateStore.getState().deleteTranscriptEntries(['e2']);
    expect(active().transcript.map(e => e.id)).toEqual(['e3']);
    expect(active().restore_point).toEqual(first);
    expect(active().restore_point?.session).toEqual(original);
  });

  it('a delete that removes nothing takes no restore point', async () => {
    open();
    await useDebateStore.getState().deleteTranscriptEntries(['nope']);
    expect(active().restore_point).toBeUndefined();
    expect(useDebateStore.getState().deleteUndo).toBeNull();
  });

  it('undo reverts the last delete only, and the first delete\'s restore point stays', async () => {
    open();
    await useDebateStore.getState().deleteTranscriptEntries(['e1']);
    await useDebateStore.getState().deleteTranscriptEntries(['e2']);
    await useDebateStore.getState().undoLastDelete();
    expect(active().transcript.map(e => e.id)).toEqual(['e2', 'e3']);
    expect(active().restore_point).toBeDefined();
    expect(Object.keys(active().diagnostics!.entries)).toEqual(['e2', 'e3']);
    // nothing further to undo
    await useDebateStore.getState().undoLastDelete();
    expect(active().transcript.map(e => e.id)).toEqual(['e2', 'e3']);
  });

  it('undoing the only delete leaves a debate with no restore point', async () => {
    const original = open();
    await useDebateStore.getState().deleteTranscriptEntries(['e1']);
    await useDebateStore.getState().undoLastDelete();
    expect(active().restore_point).toBeUndefined();
    // a save recomputes the diagnostics overview (situation_citations), so compare the rest and the entries
    const { diagnostics: d, ...rest } = active(); const { diagnostics: od, ...orest } = original;
    expect({ ...rest, updated_at: original.updated_at }).toEqual(orest);
    expect(d!.entries).toEqual(od.entries);
  });

  it('restore original brings back the transcript, diagnostics and argument network exactly, and clears the restore point', async () => {
    const original = open();
    await useDebateStore.getState().deleteTranscriptEntries(['e1']);
    await useDebateStore.getState().deleteTranscriptEntries(['e2']);
    await useDebateStore.getState().restoreOriginal();
    expect(active().transcript).toEqual(original.transcript);
    expect(active().diagnostics!.entries).toEqual(original.diagnostics.entries); // the overview is recomputed by the save
    expect(active().argument_network).toEqual(original.argument_network);
    expect(active().restore_point).toBeUndefined();
    expect(useDebateStore.getState().deleteUndo).toBeNull();
  });

  it('restore original with no restore point does nothing', async () => {
    const original = open();
    await useDebateStore.getState().restoreOriginal();
    expect(active().transcript).toEqual(original.transcript);
  });
});
