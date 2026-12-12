// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1876: characterization of buildDebateDelta (written on the original, before the complexity refactor):
// transcript / mutation append-only surfaces, by-id nodes and edges, meta, changedFields, empty, and the exact delta shape.

import { describe, it, expect } from 'vitest';
import { buildDebateDelta } from '../slices/buildDebateDelta';
import type { DebateSession } from '@lib/debate/types';

type Loose = Record<string, unknown>;

function session(over: Loose = {}, an: Loose = {}): DebateSession {
  return {
    id: 'd1',
    title: 'T',
    phase: 'rounds',
    updated_at: 'u0',
    transcript: [{ id: 'e1', text: 'a' }],
    argument_network: { nodes: [], edges: [], mutations: [], ...an },
    turn_embeddings: {},
    _saveVersion: 1,
    ...over,
  } as unknown as DebateSession;
}

function deltaOf(base: DebateSession, cur: DebateSession) {
  const r = buildDebateDelta(base, cur, 7);
  if (r.kind !== 'delta') throw new Error(`expected delta, got ${r.kind}`);
  return r.delta as unknown as Loose;
}

describe('buildDebateDelta characterization (t/1876)', () => {
  it('identical sessions are empty', () => {
    expect(buildDebateDelta(session(), session(), 1)).toEqual({ kind: 'empty' });
  });

  it('_saveVersion, id and turn_embeddings differences alone never create a change in changedFields', () => {
    expect(buildDebateDelta(session(), session({ _saveVersion: 9 }), 1)).toEqual({ kind: 'empty' });
  });

  it('transcript append yields only the tail and the minimal shape', () => {
    const cur = session({ transcript: [{ id: 'e1', text: 'a' }, { id: 'e2', text: 'b' }] });
    expect(buildDebateDelta(session(), cur, 7)).toEqual({
      kind: 'delta',
      delta: { debateId: 'd1', baseVersion: 7, newTranscriptEntries: [{ id: 'e2', text: 'b' }], changedNodes: [], changedEdges: [], newMutations: [] },
    });
  });

  it('transcript shorter, or edited in place, is full', () => {
    expect(buildDebateDelta(session(), session({ transcript: [] }), 1)).toEqual({ kind: 'full' });
    expect(buildDebateDelta(session(), session({ transcript: [{ id: 'e1', text: 'CHANGED' }] }), 1)).toEqual({ kind: 'full' });
  });

  it('a missing transcript counts as empty on either side', () => {
    const noT = session({ transcript: undefined });
    expect(buildDebateDelta(noT, session({ transcript: undefined }), 1)).toEqual({ kind: 'empty' });
    expect(deltaOf(noT, session()).newTranscriptEntries).toEqual([{ id: 'e1', text: 'a' }]);
    expect(buildDebateDelta(session(), noT, 1)).toEqual({ kind: 'full' });
  });

  it('mutations append is a tail; shorter or in-place edit is full', () => {
    const base = session({}, { mutations: [{ k: 1 }] });
    expect(deltaOf(base, session({}, { mutations: [{ k: 1 }, { k: 2 }] })).newMutations).toEqual([{ k: 2 }]);
    expect(buildDebateDelta(base, session({}, { mutations: [] }), 1)).toEqual({ kind: 'full' });
    expect(buildDebateDelta(base, session({}, { mutations: [{ k: 9 }] }), 1)).toEqual({ kind: 'full' });
  });

  it('a missing argument_network on either side reads as no nodes, edges or mutations', () => {
    const none = session({ argument_network: undefined });
    expect(buildDebateDelta(none, session({ argument_network: undefined }), 1)).toEqual({ kind: 'empty' });
    expect(deltaOf(none, session({}, { nodes: [{ id: 'n1' }] })).changedNodes).toEqual([{ id: 'n1' }]);
  });

  it('nodes: new and modified go to changedNodes in current order, removed to removedNodeIds', () => {
    const base = session({}, { nodes: [{ id: 'n1', v: 1 }, { id: 'n2', v: 1 }, { id: 'n3', v: 1 }] });
    const cur = session({}, { nodes: [{ id: 'n3', v: 1 }, { id: 'n1', v: 2 }, { id: 'n4', v: 1 }] });
    const d = deltaOf(base, cur);
    expect(d.changedNodes).toEqual([{ id: 'n1', v: 2 }, { id: 'n4', v: 1 }]);
    expect(d.removedNodeIds).toEqual(['n2']);
    expect(d).not.toHaveProperty('removedEdgeIds');
  });

  it('edges: same by-id behaviour, with removedEdgeIds only when something was removed', () => {
    const base = session({}, { edges: [{ id: 'e1', v: 1 }, { id: 'e2', v: 1 }] });
    const cur = session({}, { edges: [{ id: 'e1', v: 1 }, { id: 'e3', v: 1 }] });
    const d = deltaOf(base, cur);
    expect(d.changedEdges).toEqual([{ id: 'e3', v: 1 }]);
    expect(d.removedEdgeIds).toEqual(['e2']);
    expect(d).not.toHaveProperty('removedNodeIds');
  });

  it('only a removal still counts as a change', () => {
    const d = deltaOf(session({}, { nodes: [{ id: 'n1' }] }), session());
    expect(d.removedNodeIds).toEqual(['n1']);
    expect(d.changedNodes).toEqual([]);
  });

  it('meta carries exactly the changed one of title, updated_at, phase', () => {
    expect(deltaOf(session(), session({ title: 'T2' })).meta).toEqual({ title: 'T2' });
    expect(deltaOf(session(), session({ updated_at: 'u1' })).meta).toEqual({ updated_at: 'u1' });
    expect(deltaOf(session(), session({ phase: 'done' })).meta).toEqual({ phase: 'done' });
    expect(deltaOf(session(), session({ title: 'T2', phase: 'done', updated_at: 'u1' })).meta).toEqual({ title: 'T2', updated_at: 'u1', phase: 'done' });
    expect(deltaOf(session(), session({ phase: 'done' }))).not.toHaveProperty('changedFields');
  });

  it('changedFields overlays other top-level fields, including added and removed keys', () => {
    const base = session({ summary: 's1', gone: 1, same: [1] });
    const cur = session({ summary: 's2', added: { a: 1 }, same: [1] });
    delete (cur as unknown as Loose).gone;
    const d = deltaOf(base, cur);
    expect(d.changedFields).toEqual({ summary: 's2', gone: undefined, added: { a: 1 } });
    expect(Object.keys(d.changedFields as Loose).sort()).toEqual(['added', 'gone', 'summary']);
    expect(d).not.toHaveProperty('meta');
  });

  it('a structured key present only in one side is never put in changedFields', () => {
    const d = deltaOf(session(), session({ title: 'T2' }));
    expect(d).not.toHaveProperty('changedFields');
  });

  it('embeddings only: delta carries newTurnEmbeddings and nothing optional else', () => {
    const d = deltaOf(session(), session({ turn_embeddings: { t1: [1] } }));
    expect(d.newTurnEmbeddings).toEqual({ t1: [1] });
    expect(Object.keys(d).sort()).toEqual(['baseVersion', 'changedEdges', 'changedNodes', 'debateId', 'newMutations', 'newTranscriptEntries', 'newTurnEmbeddings']);
  });

  it('embeddings delta carries only new or changed keys: unchanged ones stay out (the || and both !s in the diff)', () => {
    const d = deltaOf(
      session({ turn_embeddings: { same: [1], chg: [2] } }),
      session({ turn_embeddings: { same: [1], chg: [9], added: [3] } }),
    );
    expect(d.newTurnEmbeddings).toEqual({ chg: [9], added: [3] });
  });

  it('a full delta carries every optional field once, with debateId from current and the given baseVersion', () => {
    const base = session({ summary: 'a' }, { nodes: [{ id: 'n1' }], edges: [{ id: 'x1' }] });
    const cur = session({ id: 'd1', summary: 'b', title: 'T2', turn_embeddings: { t: [1] }, transcript: [{ id: 'e1', text: 'a' }, { id: 'e2' }] }, { mutations: [{ k: 1 }] });
    const d = deltaOf(base, cur);
    expect(Object.keys(d).sort()).toEqual(
      ['baseVersion', 'changedEdges', 'changedFields', 'changedNodes', 'debateId', 'meta', 'newMutations', 'newTranscriptEntries', 'newTurnEmbeddings', 'removedEdgeIds', 'removedNodeIds'],
    );
    expect(d.baseVersion).toBe(7);
    expect(d.debateId).toBe('d1');
  });

  it('transcript full-fallback wins over every other change (check order)', () => {
    const cur = session({ transcript: [], title: 'T2', turn_embeddings: { t: [1] } });
    expect(buildDebateDelta(session(), cur, 1)).toEqual({ kind: 'full' });
  });

  it('an unrepresentable embeddings removal is full even with a valid transcript append', () => {
    const base = session({ turn_embeddings: { t1: [1] } });
    const cur = session({ turn_embeddings: {}, transcript: [{ id: 'e1', text: 'a' }, { id: 'e2' }] });
    expect(buildDebateDelta(base, cur, 1)).toEqual({ kind: 'full' });
  });
});
