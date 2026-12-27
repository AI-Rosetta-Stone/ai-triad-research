// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of taxonomyDataSlice.loadAll before it is split. Pins the guards, the
// progress bookkeeping, the bridge calls, the state set after the first and the other loads, the deferred loads and
// their failure events, and the failure path. The slice is driven through a plain state object.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  api: {
    loadTaxonomyFileForEdit: vi.fn(), loadPolicyRegistry: vi.fn(), loadConflictFilesForEdit: vi.fn(),
    loadConflictClusters: vi.fn(), loadAggregatedCruxes: vi.fn(),
  },
  records: [] as Array<Record<string, unknown>>,
  lineageCat: vi.fn(), lineageInfo: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));
vi.mock('../../../data/lineageCategories', () => ({ loadLineageCategoriesData: h.lineageCat }));
vi.mock('../../../data/lineageLookup', () => ({ loadLineageInfoData: h.lineageInfo }));

const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');
const { mapErrorToUserMessage } = await import('../../../utils/errorMessages');
const { campFile } = await import('../campFiles');

type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function makeSlice(initial: S = {}): S {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  const slice = createTaxonomyDataSlice(set as never, (() => s) as never, {} as never) as unknown as S;
  Object.assign(s, slice, initial);
  return s;
}
const povFile = (pov: string, ids: string[]) => ({ pov, nodes: ids.map(id => ({ id, category: 'Beliefs', label: id, description: 'd', parent_id: null, children: [], situation_refs: [] })) });
const NAMES = ['accelerationist', 'safetyist', 'skeptic', 'situations'];

function serve(): void {
  h.api.loadTaxonomyFileForEdit.mockImplementation(async (name: string) => {
    if (name === 'accelerationist') return povFile('accelerationist', ['acc-beliefs-001']);
    if (name === 'safetyist') return povFile('safetyist', ['saf-beliefs-001']);
    if (name === 'skeptic') return povFile('skeptic', ['skp-beliefs-001']);
    return { nodes: [{ id: 'sit-001', label: 'S', description: 'd' }] };
  });
  h.api.loadPolicyRegistry.mockResolvedValue({ policies: [{ id: 'pol-001', action: 'A' }] });
  h.api.loadConflictFilesForEdit.mockResolvedValue([{ claim_id: 'conflict-001' }]);
  h.api.loadConflictClusters.mockResolvedValue({ clusters: [{ label: 'c', nodeIds: ['x'] }] });
  h.api.loadAggregatedCruxes.mockResolvedValue({ cruxes: [{ id: 'cr' }] });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.records.length = 0;
  serve();
});
afterEach(() => vi.useRealTimers());

describe('taxonomyDataSlice.loadAll (t/1035)', () => {
  it('does nothing while a load is already running', async () => {
    const s = makeSlice({ loading: true });
    await s.loadAll(true);
    expect(h.api.loadTaxonomyFileForEdit).not.toHaveBeenCalled();
  });

  // t/1374 (PI): a forced re-read after a reflection Accept must not raise `loading`, or App swaps the whole tree for the
  // loading screen and the Reflections panel (local state) unmounts. `loading` is observed at every set() of the load.
  it('a quiet forced reload never raises loading while data is shown; a plain forced reload does', async () => {
    const seen = async (options?: { quiet?: boolean }) => {
      const s = makeSlice({ loading: false, accelerationist: povFile('accelerationist', ['acc-beliefs-001']) });
      const p = s.loadAll(true, options);
      const duringStart = s.loading; // loadAll sets loading synchronously before its first await
      await p;
      return { duringStart };
    };
    expect((await seen({ quiet: true })).duringStart).toBe(false);
    expect((await seen()).duringStart).toBe(true);
  });

  it('a quiet reload with no data yet still shows the loading screen (first load)', async () => {
    const s = makeSlice({ loading: false });
    const p = s.loadAll(true, { quiet: true });
    expect(s.loading).toBe(true);
    await p;
  });

  it('does nothing when the first file is loaded and the load is not forced; force reloads', async () => {
    const s = makeSlice({ loading: false, accelerationist: povFile('accelerationist', []) });
    await s.loadAll();
    expect(h.api.loadTaxonomyFileForEdit).not.toHaveBeenCalled();
    await s.loadAll(false);
    expect(h.api.loadTaxonomyFileForEdit).not.toHaveBeenCalled();
    await s.loadAll(true);
    expect(h.api.loadTaxonomyFileForEdit).toHaveBeenCalledTimes(4);
  });

  it('starts from a clean state with five progress steps, then fills the progress in order', async () => {
    let release: (v: unknown) => void = () => {};
    h.api.loadTaxonomyFileForEdit.mockImplementationOnce(() => new Promise(r => { release = r; }));
    const s = makeSlice({ loading: false, loadError: 'old', backgroundLoading: true });
    const p = s.loadAll();
    expect(s.loading).toBe(true);
    expect(s.backgroundLoading).toBe(false);
    expect(s.loadError).toBeNull();
    expect(s.loadingProgress).toEqual({ completed: [], total: 5 });
    release(povFile('accelerationist', ['acc-beliefs-001']));
    await p;
    expect(s.loadingProgress).toEqual({ completed: ['Accelerationist', 'Safetyist', 'Skeptic', 'Situations', 'Policy Registry'], total: 5 });
  });

  it('after the first file the state shows it with background loading on; the rest then completes it', async () => {
    let releaseSaf: (v: unknown) => void = () => {};
    h.api.loadTaxonomyFileForEdit
      .mockImplementationOnce(async () => povFile('accelerationist', ['acc-beliefs-001']))
      .mockImplementationOnce(() => new Promise(r => { releaseSaf = r; }));
    const s = makeSlice({ dirty: new Set(['x']), embeddingCache: new Map([['k', [1]]]), embeddingDirty: false });
    const p = s.loadAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.loading).toBe(false);
    expect(s.backgroundLoading).toBe(true);
    expect(s.accelerationist.nodes[0].id).toBe('acc-beliefs-001');
    expect(s.dirty.size).toBe(0);
    expect(s.embeddingCache.size).toBe(0);
    expect(s.embeddingDirty).toBe(true);
    expect(campFile(s, 'safetyist')).toBeNull();
    releaseSaf(povFile('safetyist', ['saf-beliefs-001']));
    await p;
    expect(s.backgroundLoading).toBe(false);
  });

  it('loads the four files for edit and the registry, and fills every part of the state', async () => {
    const s = makeSlice();
    await s.loadAll(true);
    for (const n of NAMES) expect(h.api.loadTaxonomyFileForEdit).toHaveBeenCalledWith(n);
    expect(h.api.loadTaxonomyFileForEdit).toHaveBeenCalledTimes(4);
    expect(h.api.loadPolicyRegistry).toHaveBeenCalledTimes(1);
    expect(s.accelerationist.nodes[0].id).toBe('acc-beliefs-001');
    expect(s.safetyist.nodes[0].id).toBe('saf-beliefs-001');
    expect(s.skeptic.nodes[0].id).toBe('skp-beliefs-001');
    expect(s.situations.nodes[0].id).toBe('sit-001');
    expect(Object.keys(s.situationsBaseline)).toEqual(['sit-001']);
    expect(Object.keys(s.povTagsBaseline).sort()).toEqual(['acc-beliefs-001', 'saf-beliefs-001', 'skp-beliefs-001']);
    expect(s.policyRegistry).toEqual([{ id: 'pol-001', action: 'A' }]);
    expect(s.loading).toBe(false);
    expect(s.backgroundLoading).toBe(false);
    expect(s.embeddingDirty).toBe(true);
    expect(h.lineageCat).toHaveBeenCalledTimes(1);
    expect(h.lineageInfo).toHaveBeenCalledTimes(1);
  });

  it('a registry that did not load leaves the policy registry null', async () => {
    h.api.loadPolicyRegistry.mockResolvedValue(null);
    const s = makeSlice();
    await s.loadAll(true);
    expect(s.policyRegistry).toBeNull();
    expect(s.loadError ?? null).toBeNull();
  });

  it('the conflict files load only after three seconds', async () => {
    const s = makeSlice();
    await s.loadAll(true);
    expect(h.api.loadConflictFilesForEdit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(h.api.loadConflictFilesForEdit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.api.loadConflictFilesForEdit).toHaveBeenCalledTimes(1);
    expect(s.conflicts).toEqual([{ claim_id: 'conflict-001' }]);
  });

  it('conflict clusters and aggregated cruxes are taken when well formed, else null', async () => {
    const s = makeSlice();
    await s.loadAll(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.conflictClusters).toEqual([{ label: 'c', nodeIds: ['x'] }]);
    expect(s.aggregatedCruxes).toEqual([{ id: 'cr' }]);
    for (const bad of [null, 'str', {}, { clusters: 'no' }, { cruxes: {} }]) {
      h.api.loadConflictClusters.mockResolvedValue(bad);
      h.api.loadAggregatedCruxes.mockResolvedValue(bad);
      await s.loadAll(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(s.conflictClusters).toBeNull();
      expect(s.aggregatedCruxes).toBeNull();
    }
  });

  it('a failed deferred load is recorded as a warning with its own text and does not fail the load', async () => {
    h.api.loadConflictFilesForEdit.mockRejectedValue(new TypeError('a'));
    h.api.loadConflictClusters.mockRejectedValue(new TypeError('b'));
    h.api.loadAggregatedCruxes.mockRejectedValue(new TypeError('c'));
    const s = makeSlice();
    await s.loadAll(true);
    await vi.advanceTimersByTimeAsync(3_000);
    const byMsg = (m: string) => h.records.find(r => r.message === m);
    expect(byMsg('Failed to load conflict files (deferred)')).toMatchObject({ type: 'system.error', component: 'taxonomy-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: a' } });
    expect(byMsg('Failed to load conflict clusters (deferred)')).toMatchObject({ type: 'system.error', component: 'taxonomy-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: b' } });
    expect(byMsg('Failed to load aggregated cruxes (deferred)')).toMatchObject({ type: 'system.error', component: 'taxonomy-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: c' } });
    expect(s.loadError).toBeNull();
    expect(s.loading).toBe(false);
  });

  it('a failure loading the first file ends loading, records the error, and sets the mapped message twice', async () => {
    const err = new Error('boom');
    h.api.loadTaxonomyFileForEdit.mockRejectedValue(err);
    const s = makeSlice();
    await s.loadAll(true);
    expect(s.loading).toBe(false);
    expect(s.backgroundLoading).toBe(false);
    expect(s.loadError).toBe(mapErrorToUserMessage(err));
    expect(s.saveError).toBe(mapErrorToUserMessage(err));
    expect(h.records).toContainEqual(expect.objectContaining({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to load taxonomy data', error: expect.objectContaining({ name: 'Error', message: 'Error: boom' }) }));
    expect(h.api.loadPolicyRegistry).not.toHaveBeenCalled();
  });

  it('a failure in a later file also fails the load', async () => {
    h.api.loadTaxonomyFileForEdit.mockImplementation(async (n: string) => { if (n === 'skeptic') throw new Error('later'); return povFile(n, []); });
    const s = makeSlice();
    await s.loadAll(true);
    expect(s.loadError).toBe(mapErrorToUserMessage(new Error('later')));
    expect(s.loading).toBe(false);
    expect(s.backgroundLoading).toBe(false);
  });
});
