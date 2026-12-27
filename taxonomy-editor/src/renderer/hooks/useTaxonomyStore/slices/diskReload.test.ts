// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConflictFile, Edge, EdgesFile } from '../../../types/taxonomy';

const api = vi.hoisted(() => ({ loadEdgesForEdit: vi.fn(), loadConflictFilesForEdit: vi.fn(), saveEdges: vi.fn(), saveConflictFile: vi.fn(), taxonomyFilesInUse: vi.fn() }));
vi.mock('@bridge', () => ({ api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const { mergeByKey, noteSaveFailure, useDiskReloadStore, confirmFilesInUse, rememberEdges, rememberConflicts, reloadEdges, reloadConflicts } = await import('./diskReload');

const item = (id: string, v: string) => ({ id, v });
const merge = (base: { id: string; v: string }[], local: typeof base, fresh: typeof base) => mergeByKey(base, local, fresh, i => i.id);

describe('mergeByKey (t/3558)', () => {
  const base = [item('a', '1'), item('b', '1')];
  it('takes the disk version of what only the disk changed, and keeps what only we changed', () => {
    const r = merge(base, [item('a', 'mine'), item('b', '1')], [item('a', '1'), item('b', 'disk')]);
    expect(r.items).toEqual(expect.arrayContaining([item('a', 'mine'), item('b', 'disk')]));
    expect(r.items).toHaveLength(2);
    expect(r.changedBoth).toEqual([]);
  });
  it('names an item changed on both sides and keeps ours', () => {
    const r = merge(base, [item('a', 'mine'), item('b', '1')], [item('a', 'disk'), item('b', '1')]);
    expect(r.items).toContainEqual(item('a', 'mine'));
    expect(r.changedBoth).toEqual(['a']);
  });
  it('does not name an item both sides changed the same way', () => {
    expect(merge(base, [item('a', 'x'), item('b', '1')], [item('a', 'x'), item('b', '1')]).changedBoth).toEqual([]);
  });
  it('keeps our deletion and adds what is new on disk', () => {
    const r = merge(base, [item('b', '1')], [item('a', '1'), item('b', '1'), item('c', '1')]);
    expect(r.items.map(i => i.id).sort()).toEqual(['b', 'c']);
  });
});

const edge = (target: string, confidence: number): Edge => ({ source: 's', type: 'SUPPORTS', target, confidence } as unknown as Edge);
const edges = (...list: Edge[]): EdgesFile => ({ edges: list } as unknown as EdgesFile);
const conflict = (claim_id: string, description: string) => ({ claim_id, claim_label: `label ${claim_id}`, description } as unknown as ConflictFile);

function store(state: { edgesFile: EdgesFile | null; conflicts: ConflictFile[]; dirty: Set<string> }) {
  return { get: () => state, set: (patch: Partial<typeof state>) => { Object.assign(state, patch); }, state };
}

describe('reloading edges and conflicts (t/3558)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('re-reads edges, keeps an unsaved edit and names a link changed on both sides', async () => {
    rememberEdges(edges(edge('a', 1), edge('b', 1)));
    const s = store({ edgesFile: edges(edge('a', 2), edge('b', 1)), conflicts: [], dirty: new Set(['edges']) });
    api.loadEdgesForEdit.mockResolvedValue(edges(edge('a', 3), edge('b', 9)));
    const r = await reloadEdges(s.get, s.set, id => id.toUpperCase());
    expect(s.state.edgesFile?.edges.map(e => e.confidence).sort()).toEqual([2, 9]);
    expect(r).toEqual({ error: null, names: ['the link S → A'] });
  });

  it('does not read edges or conflicts that were never loaded', async () => {
    const s = store({ edgesFile: null, conflicts: [], dirty: new Set() });
    await reloadEdges(s.get, s.set);
    await reloadConflicts(s.get, s.set);
    expect(api.loadEdgesForEdit).not.toHaveBeenCalled();
    expect(api.loadConflictFilesForEdit).not.toHaveBeenCalled();
  });

  it('a failed read keeps what was loaded and says why', async () => {
    const before = edges(edge('a', 2));
    const s = store({ edgesFile: before, conflicts: [], dirty: new Set() });
    api.loadEdgesForEdit.mockRejectedValue(new Error('disk gone'));
    const r = await reloadEdges(s.get, s.set);
    expect(r.error).toBeTruthy();
    expect(s.state.edgesFile).toBe(before);
  });

  it('keeps an edited conflict, takes the disk version of the others', async () => {
    rememberConflicts([conflict('conflict-1', 'old'), conflict('conflict-2', 'old')]);
    const s = store({ edgesFile: null, conflicts: [conflict('conflict-1', 'mine'), conflict('conflict-2', 'old')], dirty: new Set(['conflict-1']) });
    api.loadConflictFilesForEdit.mockResolvedValue([conflict('conflict-1', 'disk'), conflict('conflict-2', 'disk')]);
    const r = await reloadConflicts(s.get, s.set);
    expect(s.state.conflicts.map(c => (c as unknown as { description: string }).description).sort()).toEqual(['disk', 'mine']);
    expect(r.names).toEqual(['label conflict-1']);
  });
});

describe('refused save and files in use (t/3558)', () => {
  beforeEach(() => { vi.clearAllMocks(); useDiskReloadStore.setState({ refusedText: null, notice: null }); });

  it('offers the reload only for the changed-on-disk refusal', () => {
    noteSaveFailure(new Error('other'), 'Save failed: other');
    expect(useDiskReloadStore.getState().refusedText).toBeNull();
    noteSaveFailure(Object.assign(new Error('refused'), { code: 'FILE_CHANGED_ON_DISK' }), 'Not saved: …');
    expect(useDiskReloadStore.getState().refusedText).toBe('Not saved: …');
  });

  it('a failed confirmation does not throw: the next save is refused, nothing is lost', async () => {
    api.taxonomyFilesInUse.mockRejectedValue(new Error('no ipc'));
    await expect(confirmFilesInUse(['situations'])).resolves.toBeUndefined();
  });
});
