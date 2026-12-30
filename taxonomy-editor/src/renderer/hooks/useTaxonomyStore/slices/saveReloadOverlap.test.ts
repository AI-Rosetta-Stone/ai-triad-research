// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3706: a save and a reload must not overlap, and a reload that keeps edits must not drop one. The fake disk refuses a save the
// way the desktop main process does (t/3558): when a loaded file on disk is not the copy the page said it holds.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PovTaxonomyFile } from '../../../types/taxonomy';
import { ActionableError } from '@lib/debate/errors';

const disk = vi.hoisted(() => {
  const files = new Map<string, { version: number; text: string }>();
  const read = new Map<string, number>();
  const held = new Map<string, number>();
  return { files, read, held, delay: { save: 0, load: 0 } };
});

const api = vi.hoisted(() => ({
  loadTaxonomyFileForEdit: vi.fn(), loadTaxonomyFilesForEdit: vi.fn(), loadTaxonomyFile: vi.fn(), saveTaxonomyFile: vi.fn(),
  taxonomyFilesInUse: vi.fn(), loadPolicyRegistry: vi.fn(), loadConflictFilesForEdit: vi.fn(), loadConflictClusters: vi.fn(),
  loadAggregatedCruxes: vi.fn(), recountPolicyMembers: vi.fn(), syncCommit: vi.fn(), trackEvent: vi.fn(),
  computeEmbeddings: vi.fn(), updateNodeEmbeddings: vi.fn(),
}));
vi.mock('@bridge', () => ({ api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../../data/lineageCategories', () => ({ loadLineageCategoriesData: vi.fn() }));
vi.mock('../../../data/lineageLookup', () => ({ loadLineageInfoData: vi.fn() }));

const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');
const { campFile } = await import('../campFiles');
const { useDiskReloadStore } = await import('./diskReload');
const { unsentEmbeddings, noteUnsent } = await import('../../../utils/unsentEmbeddings');

const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const node = (id: string) => ({ id, category: 'Beliefs', label: id, description: 'An idea about AI.', parent_id: null, children: [], situation_refs: [] });
const PREFIX: Record<string, string> = { accelerationist: 'acc', safetyist: 'saf', skeptic: 'skp' };
const HEADER = { _schema_version: '1', _doc: 'd', color_hex: '#000000', last_modified: '2026-12-29' };
const wait = (ms: number) => ms ? new Promise<unknown>(r => setTimeout(r, ms)) : Promise.resolve();

const copy = (name: string) => { const f = disk.files.get(name)!; disk.read.set(name, f.version); return JSON.parse(f.text) as unknown; };
const writeByAnother = (name: string, data: unknown) => disk.files.set(name, { version: disk.files.get(name)!.version + 1, text: JSON.stringify(data) });
const onDisk = (name: string) => (JSON.parse(disk.files.get(name)!.text) as PovTaxonomyFile).nodes;

type S = Record<string, any>;
function makeSlice(): S {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  // A copy, as zustand gives: a save's snapshot must not change under it.
  Object.assign(s, createTaxonomyDataSlice(set as never, (() => ({ ...s })) as never, {} as never));
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  disk.read.clear(); disk.held.clear(); disk.delay.save = 0; disk.delay.load = 0;
  for (const camp of CAMPS) disk.files.set(camp, { version: 1, text: JSON.stringify({ ...HEADER, pov: camp, nodes: [node(`${PREFIX[camp]}-beliefs-001`), node(`${PREFIX[camp]}-beliefs-002`)] }) });
  disk.files.set('situations', { version: 1, text: JSON.stringify({ nodes: [] }) });
  api.loadTaxonomyFileForEdit.mockImplementation(async (name: string) => { const out = copy(name); await wait(disk.delay.load); return out; }); // read now, arrives later
  api.loadTaxonomyFilesForEdit.mockImplementation(async (names: string[]) => { const out = names.map(copy); await wait(disk.delay.load); return out; });
  api.loadTaxonomyFile.mockImplementation(async (name: string) => JSON.parse(disk.files.get(name)!.text) as unknown);
  api.taxonomyFilesInUse.mockImplementation(async (names: string[]) => { for (const n of names) disk.held.set(n, disk.read.get(n)!); });
  api.saveTaxonomyFile.mockImplementation(async (name: string, data: unknown) => {
    await wait(disk.delay.save);
    for (const [file, version] of disk.held) {
      if (disk.files.get(file)!.version !== version) { // shaped as bridge/electron-bridge.ts throws it
        throw Object.assign(new ActionableError({ goal: 'Save', problem: `Not saved: ${file} changed on disk after the app loaded it.`, location: 'fake disk', nextSteps: ['Reload'] }), { code: 'FILE_CHANGED_ON_DISK' });
      }
    }
    const version = disk.files.get(name)!.version + 1;
    disk.files.set(name, { version, text: JSON.stringify(data) });
    disk.held.set(name, version);
  });
  api.loadPolicyRegistry.mockResolvedValue({ policies: [] });
  api.loadConflictFilesForEdit.mockResolvedValue([]);
  api.loadConflictClusters.mockResolvedValue({ clusters: [] });
  api.loadAggregatedCruxes.mockResolvedValue({ cruxes: [] });
  api.recountPolicyMembers.mockResolvedValue({});
  api.syncCommit.mockResolvedValue({});
  api.computeEmbeddings.mockResolvedValue({ vectors: [] });
  api.updateNodeEmbeddings.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

async function loaded(): Promise<S> {
  const s = makeSlice();
  await s.loadAll();
  await vi.advanceTimersByTimeAsync(0);
  return s;
}
const edit = (s: S, pov: string, id: string, label: string) => s.updatePovNode(pov, id, { label });
const labelIn = (nodes: { id: string; label: string }[], id: string) => nodes.find(n => n.id === id)?.label;

describe('save and reload take turns (t/3706)', () => {
  it('a reload that starts while a save is writing leaves the next save accepted, with both changes on disk', async () => {
    const s = await loaded();
    disk.delay.save = 200; disk.delay.load = 1000; // the write lands between the read and the page confirming it
    edit(s, 'accelerationist', 'acc-beliefs-001', 'first change');
    const saving = s.save();
    const reloading = s.reloadKeepingEdits();
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([saving, reloading]);

    edit(s, 'safetyist', 'saf-beliefs-001', 'second change');
    const next = s.save();
    await vi.advanceTimersByTimeAsync(10_000);
    await next;

    expect(s.validationErrors).toEqual({});
    expect(s.saveError).toBeNull();
    expect(labelIn(onDisk('accelerationist'), 'acc-beliefs-001')).toBe('first change');
    expect(labelIn(onDisk('safetyist'), 'saf-beliefs-001')).toBe('second change');
  });

  it('a save asked for during a reload waits for it', async () => {
    const s = await loaded();
    disk.delay.load = 500;
    const reloading = s.reloadKeepingEdits();
    edit(s, 'accelerationist', 'acc-beliefs-001', 'changed');
    const saving = s.save();
    await vi.advanceTimersByTimeAsync(100);
    expect(api.saveTaxonomyFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all([reloading, saving]);
    expect(s.validationErrors).toEqual({});
    expect(s.saveError).toBeNull();
    expect(labelIn(onDisk('accelerationist'), 'acc-beliefs-001')).toBe('changed');
  });

  it('an edit made while a reload is reading survives, still unsaved', async () => {
    const s = await loaded();
    disk.delay.load = 500;
    const reloading = s.reloadKeepingEdits();
    await vi.advanceTimersByTimeAsync(100);
    edit(s, 'accelerationist', 'acc-beliefs-002', 'typed during the reload');
    await vi.advanceTimersByTimeAsync(2000);
    await reloading;
    expect(labelIn(campFile(s as never, 'accelerationist')!.nodes, 'acc-beliefs-002')).toBe('typed during the reload');
    expect([...s.dirty]).toContain('accelerationist');
  });

  it('an unsaved edit made before a reload survives it', async () => {
    const s = await loaded();
    edit(s, 'skeptic', 'skp-beliefs-001', 'not saved yet');
    await s.reloadKeepingEdits();
    expect(labelIn(campFile(s as never, 'skeptic')!.nodes, 'skp-beliefs-001')).toBe('not saved yet');
    expect([...s.dirty]).toContain('skeptic');
  });

  it('an edit typed into a camp still loading in the background survives, and the save writes it (t/3707)', async () => {
    const s = await loaded();
    disk.delay.load = 500;
    const reloading = s.loadAll(true);
    await vi.advanceTimersByTimeAsync(600); // the first camp has arrived; the others are still being read
    edit(s, 'safetyist', 'saf-beliefs-001', 'typed while loading');
    const saving = s.save();
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all([reloading, saving]);
    expect(s.saveError).toBeNull();
    expect(labelIn(onDisk('safetyist'), 'saf-beliefs-001')).toBe('typed while loading');
  });

  it('a full reload keeps an unsaved edit and names what also changed on disk (t/3707)', async () => {
    const s = await loaded();
    edit(s, 'accelerationist', 'acc-beliefs-001', 'mine, not saved');
    const theirs = { ...node('acc-beliefs-001'), label: 'theirs' };
    writeByAnother('accelerationist', { ...HEADER, pov: 'accelerationist', nodes: [theirs, node('acc-beliefs-002')] });
    await s.loadAll(true);
    expect(labelIn(campFile(s as never, 'accelerationist')!.nodes, 'acc-beliefs-001')).toBe('mine, not saved');
    expect([...s.dirty]).toContain('accelerationist');
    expect(useDiskReloadStore.getState().notice).toEqual({ error: null, names: ['mine, not saved'] });
  });

  it('a reload with nothing changed on disk says the edits are still unsaved (t/3707)', async () => {
    const s = await loaded();
    useDiskReloadStore.setState({ notice: null });
    edit(s, 'accelerationist', 'acc-beliefs-001', 'mine, not saved');
    await s.loadAll(true);
    expect(useDiskReloadStore.getState().notice).toEqual({ error: null, names: [] });
  });

  it('keeps an edit made while the reload waits for a running save (t/3707)', async () => {
    const s = await loaded();
    disk.delay.save = 500;
    edit(s, 'accelerationist', 'acc-beliefs-001', 'being saved');
    const saving = s.save();
    await vi.advanceTimersByTimeAsync(100);
    useDiskReloadStore.setState({ notice: null });
    const reloading = s.loadAll(true); // asked for while the save is writing: nothing else is unsaved yet
    edit(s, 'safetyist', 'saf-beliefs-001', 'typed while waiting');
    await vi.advanceTimersByTimeAsync(2000);
    await Promise.all([saving, reloading]);
    expect(labelIn(campFile(s as never, 'safetyist')!.nodes, 'saf-beliefs-001')).toBe('typed while waiting');
    expect([...s.dirty]).toContain('safetyist');
  });

  it('keeps an edit made while a clean reload waits in line (t/3707)', async () => {
    const s = await loaded();
    disk.delay.load = 500;
    const ahead = s.reloadKeepingEdits();
    const reloading = s.loadAll(true); // nothing is unsaved when it is asked for
    await vi.advanceTimersByTimeAsync(100);
    edit(s, 'safetyist', 'saf-beliefs-001', 'typed while waiting');
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all([ahead, reloading]);
    expect(labelIn(campFile(s as never, 'safetyist')!.nodes, 'saf-beliefs-001')).toBe('typed while waiting');
    expect([...s.dirty]).toContain('safetyist');
  });

  it('Use theirs drops the unsaved edit (t/3707)', async () => {
    const s = await loaded();
    edit(s, 'accelerationist', 'acc-beliefs-001', 'mine, not saved');
    await s.loadAll(true, { discardEdits: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(labelIn(campFile(s as never, 'accelerationist')!.nodes, 'acc-beliefs-001')).toBe('acc-beliefs-001');
    expect([...s.dirty]).toEqual([]);
  });

  it('names an edit typed during a full load over a change on disk (t/3707)', async () => {
    const s = await loaded();
    useDiskReloadStore.setState({ notice: null });
    writeByAnother('safetyist', { ...HEADER, pov: 'safetyist', nodes: [{ ...node('saf-beliefs-001'), label: 'theirs' }, node('saf-beliefs-002')] });
    disk.delay.load = 500;
    const reloading = s.loadAll(true);
    await vi.advanceTimersByTimeAsync(600);
    edit(s, 'safetyist', 'saf-beliefs-001', 'typed while loading');
    await vi.advanceTimersByTimeAsync(2000);
    await reloading;
    expect(useDiskReloadStore.getState().notice?.names).toEqual(['typed while loading']);
  });

  it('search data that failed to update is sent again with the first save after a restart (t/3720)', async () => {
    const sent = () => api.updateNodeEmbeddings.mock.calls[0][0].map((n: { id: string }) => n.id).sort();
    api.updateNodeEmbeddings.mockRejectedValue(new Error('model did not start')); // every try fails until the restart
    const before = await loaded();
    before.updatePovNode('accelerationist', 'acc-beliefs-001', { description: 'Changed.' });
    await before.save();
    await vi.advanceTimersByTimeAsync(0);

    api.updateNodeEmbeddings.mockReset().mockResolvedValue(undefined);
    const after = await loaded(); // a new store, as after a restart
    after.updatePovNode('safetyist', 'saf-beliefs-001', { description: 'Also changed.' });
    await after.save();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual(['acc-beliefs-001', 'saf-beliefs-001']);
    expect(after.embeddingsStale).toBe(false);
    expect(unsentEmbeddings()).toEqual([]);
  });

  it('an idea that no longer exists is not retried for ever (t/3720)', async () => {
    noteUnsent(['acc-beliefs-999']);
    const s = await loaded();
    s.staleEmbeddingNodeIds = unsentEmbeddings(); // as the store starts after a restart
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { description: 'Changed.' });
    await s.save();
    await vi.advanceTimersByTimeAsync(0);
    expect(unsentEmbeddings()).toEqual([]);
  });

  it('a change another program made is still refused', async () => {
    const s = await loaded();
    writeByAnother('safetyist', { ...HEADER, pov: 'safetyist', nodes: [node('saf-beliefs-009')] });
    edit(s, 'accelerationist', 'acc-beliefs-001', 'mine');
    await s.save();
    expect(s.saveError).toContain('changed on disk');
    expect(labelIn(onDisk('accelerationist'), 'acc-beliefs-001')).toBe('acc-beliefs-001');
  });
});
