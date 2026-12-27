// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of taxonomyDataSlice.save before it is split. Pins the early exits, the two
// validation failures (schema, integrity), the writes per dirty key, the commit and the success state and events, the
// post-save embedding refresh (stale, rejected, cleared), and the failure path. The slice is driven through a plain state
// object, with the bridge, the sync status and the flight recorder stubbed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  api: {
    saveTaxonomyFile: vi.fn(), saveConflictFile: vi.fn(), saveEdges: vi.fn(), loadTaxonomyFile: vi.fn(), recountPolicyMembers: vi.fn(),
    syncCommit: vi.fn(), trackEvent: vi.fn(), updateNodeEmbeddings: vi.fn(),
  },
  records: [] as Array<Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
}));
vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));
vi.mock('../../../utils/syncApi', () => ({ getSyncStatus: vi.fn(async () => ({ session_branch: 'sess', behind_by: 0 })) }));

const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');
const { usePlainDescriptionStore, resetPlainDescriptionQueue } = await import('../../../utils/plainDescriptionQueue');

type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function makeSlice(initial: S = {}): S {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  const slice = createTaxonomyDataSlice(set as never, (() => s) as never, {} as never) as unknown as S;
  Object.assign(s, slice, initial);
  return s;
}
const pov = (name: string, prefix: string) => ({
  _schema_version: '1', _doc: 'doc', color_hex: '#112233', pov: name, last_modified: '2026-12-01',
  nodes: [{ id: `${prefix}-beliefs-001`, category: 'Beliefs', label: 'Label', description: 'A description.', parent_id: null, children: [], situation_refs: [] }],
});
const situations = () => ({ _schema_version: '1', _doc: 'doc', last_modified: '2026-12-01', nodes: [] });
const loaded = (dirty: string[], extra: S = {}): S => ({
  accelerationist: pov('accelerationist', 'acc'), safetyist: pov('safetyist', 'saf'), skeptic: pov('skeptic', 'skp'), situations: situations(),
  conflicts: [], edgesFile: null, dirty: new Set(dirty), povTagsBaseline: {}, policyIdsBaseline: {}, situationsBaseline: {},
  policyRegistry: null, validationErrors: { stale: 'x' }, saveError: 'old', staleBranchHint: null, embeddingsStale: false, staleEmbeddingNodeIds: [],
  ...extra,
});
const msgs = () => h.records.map(r => r.message);
const rec = (m: string) => h.records.find(r => r.message === m);

beforeEach(() => {
  vi.clearAllMocks();
  h.records.length = 0;
  h.api.saveTaxonomyFile.mockResolvedValue(undefined);
  h.api.saveConflictFile.mockResolvedValue(undefined);
  h.api.saveEdges.mockResolvedValue(undefined);
  h.api.loadTaxonomyFile.mockImplementation(async (n: string) => (n === 'accelerationist' ? pov('accelerationist', 'acc') : pov(n, n.slice(0, 3))));
  h.api.recountPolicyMembers.mockResolvedValue({ updated: [] });
  h.api.syncCommit.mockResolvedValue({ commitSha: 'abc123', filesCommitted: 1 });
  h.api.updateNodeEmbeddings.mockResolvedValue({ staleNodeIds: [] });
});

afterEach(() => vi.unstubAllEnvs());

describe('taxonomyDataSlice.save (t/1035)', () => {
  it('with nothing dirty it records the call and writes nothing', async () => {
    const s = makeSlice(loaded([]));
    await s.save();
    expect(h.records).toEqual([{ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'save.called', data: { dirty: [] } }]);
    expect(h.api.saveTaxonomyFile).not.toHaveBeenCalled();
    expect(h.api.syncCommit).not.toHaveBeenCalled();
    expect(s.saveError).toBe('old');
  });

  it('a schema-invalid dirty file stops the save with the validation errors and a save.validation event', async () => {
    const bad = loaded(['accelerationist']);
    bad.accelerationist.nodes[0].label = '';
    const s = makeSlice(bad);
    await s.save();
    expect(Object.keys(s.validationErrors).length).toBeGreaterThan(0);
    expect(typeof s.saveError).toBe('string');
    expect(s.saveError).not.toBe('old');
    const ev = rec('save.validation')!;
    expect(ev).toMatchObject({ type: 'state.error', component: 'taxonomy-store', level: 'error', data: { stage: 'schema', error_count: Object.keys(s.validationErrors).length } });
    expect(typeof ev.data.duration_ms).toBe('number');
    expect(h.api.saveTaxonomyFile).not.toHaveBeenCalled();
    expect(h.api.syncCommit).not.toHaveBeenCalled();
    expect(s.dirty.has('accelerationist')).toBe(true);
  });

  it('an integrity error stops the save with the integrity issues, a summary message and a save.validation event', async () => {
    const bad = loaded(['accelerationist']);
    bad.accelerationist.nodes[0].parent_id = 'acc-beliefs-999'; // dangling parent
    const s = makeSlice(bad);
    await s.save();
    expect(s.integrityIssues.length).toBeGreaterThan(0);
    expect(s.integrityIssues.every((i: { severity: string }) => i.severity === 'error')).toBe(true);
    expect(s.saveError).toContain(`Integrity check failed (${s.integrityIssues.length} error${s.integrityIssues.length > 1 ? 's' : ''}):`);
    expect(s.validationErrors).toEqual({});
    const ev = rec('save.validation')!;
    expect(ev).toMatchObject({ type: 'state.error', level: 'error', data: { stage: 'integrity', error_count: s.integrityIssues.length } });
    expect(ev.data.entities[0]).toMatch(/: /);
    expect(h.api.saveTaxonomyFile).not.toHaveBeenCalled();
    expect(h.api.syncCommit).not.toHaveBeenCalled();
  });

  it('a clean save writes each dirty file, commits, records the events, tracks it and resets the state', async () => {
    const s = makeSlice(loaded(['accelerationist', 'situations', 'edges'], { edgesFile: { edges: [] } }));
    await s.save();
    expect([s.saveError, s.validationErrors]).toEqual([null, {}]);
    expect(h.api.saveTaxonomyFile).toHaveBeenCalledWith('accelerationist', expect.objectContaining({ pov: 'accelerationist' }));
    expect(h.api.saveTaxonomyFile).toHaveBeenCalledWith('situations', s.situations);
    expect(h.api.saveEdges).toHaveBeenCalledWith({ edges: [] });
    expect(h.api.syncCommit).toHaveBeenCalledTimes(1);
    expect(h.api.trackEvent).toHaveBeenCalledWith('taxonomy_save', 'taxonomy', { files: 3 });
    expect(rec('save.called')).toMatchObject({ type: 'state.change', level: 'info', data: { dirty: ['accelerationist', 'situations', 'edges'] } });
    const done = rec('save.completed')!;
    expect(done).toMatchObject({ type: 'state.change', component: 'taxonomy-store', level: 'info', data: { files_written: 3, commitSha: 'abc123', filesCommitted: 1 } });
    expect(typeof done.data.duration_ms).toBe('number');
    expect(s.dirty.size).toBe(0);
    expect(s.saveError).toBeNull();
    expect(s.staleBranchHint).toBeNull();
    expect(s.validationErrors).toEqual({});
    expect(msgs().indexOf('save.called')).toBeLessThan(msgs().indexOf('save.completed'));
  });

  it('a dirty key whose file is not loaded writes nothing for it', async () => {
    const s = makeSlice(loaded(['edges', 'conflict-nope'], { edgesFile: null }));
    await s.save();
    expect(h.api.saveEdges).not.toHaveBeenCalled();
    expect(h.api.saveConflictFile).not.toHaveBeenCalled();
    expect(h.api.trackEvent).toHaveBeenCalledWith('taxonomy_save', 'taxonomy', { files: 0 });
  });

  it('when a taxonomy file is missing the integrity check is skipped and the save still goes ahead', async () => {
    const s = makeSlice(loaded(['accelerationist'], { skeptic: null }));
    await s.save();
    expect(h.api.saveTaxonomyFile).toHaveBeenCalledTimes(1);
    expect(h.api.syncCommit).toHaveBeenCalledTimes(1);
    expect(s.dirty.size).toBe(0);
  });

  it('a save of dirty nodes dispatches an embedding refresh and records it; a clean result leaves the stale flag off', async () => {
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    expect(h.api.updateNodeEmbeddings).toHaveBeenCalledWith([{ id: 'acc-beliefs-001', text: 'A description.', pov: 'accelerationist', exclusionText: undefined }]);
    expect(rec('save.embedding-refresh-dispatched')).toMatchObject({ type: 'state.change', level: 'info', data: { node_count: 1 } });
    await vi.waitFor(() => expect(h.api.updateNodeEmbeddings).toHaveBeenCalled());
    await Promise.resolve();
    expect(s.embeddingsStale).toBe(false);
  });

  it("a situation's vector is built from its description alone, verbatim (t/3599)", async () => {
    const description = 'A situation. Excludes: something else.';
    const bdi = { belief: 'b', desire: 'd', intention: 'i', summary: 's' };
    const node = { id: 'sit-001', label: 'A label', description, interpretations: { accelerationist: bdi, safetyist: bdi, skeptic: bdi }, linked_nodes: [], conflict_ids: [] };
    const s = makeSlice(loaded(['situations'], { situations: { ...situations(), nodes: [node] } }));
    await s.save();
    expect(h.api.updateNodeEmbeddings).toHaveBeenCalledWith([{ id: 'sit-001', text: description, pov: 'situations', exclusionText: 'something else' }]);
  });

  it('a save with no embeddable nodes does not dispatch a refresh', async () => {
    const s = makeSlice(loaded(['edges'], { edgesFile: { edges: [] } }));
    await s.save();
    expect(h.api.updateNodeEmbeddings).not.toHaveBeenCalled();
    expect(rec('save.embedding-refresh-dispatched')).toBeUndefined();
  });

  it('stale ids from the refresh set the stale flag and ids, with a warning event', async () => {
    h.api.updateNodeEmbeddings.mockResolvedValue({ staleNodeIds: ['acc-beliefs-001'] });
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    await vi.waitFor(() => expect(s.embeddingsStale).toBe(true));
    expect(s.staleEmbeddingNodeIds).toEqual(['acc-beliefs-001']);
    expect(rec('save.embedding-refresh-stale')).toMatchObject({ type: 'state.change', level: 'warn', data: { stale_count: 1, node_count: 1 } });
  });

  it('a full success clears an earlier stale flag', async () => {
    const s = makeSlice(loaded(['accelerationist'], { embeddingsStale: true, staleEmbeddingNodeIds: ['old'] }));
    await s.save();
    await vi.waitFor(() => expect(s.embeddingsStale).toBe(false));
    expect(s.staleEmbeddingNodeIds).toEqual([]);
  });

  it('a rejected refresh degrades the flag with every node id, records a warning and never sets saveError', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.api.updateNodeEmbeddings.mockRejectedValue(new TypeError('embed down'));
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    await vi.waitFor(() => expect(s.embeddingsStale).toBe(true));
    expect(s.staleEmbeddingNodeIds).toEqual(['acc-beliefs-001']);
    expect(rec('Failed to update node embeddings after save')).toMatchObject({ type: 'system.error', component: 'taxonomy-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: embed down' } });
    expect(s.saveError).toBeNull();
    expect(warn).toHaveBeenCalledWith('[save] Failed to update embeddings:', expect.any(TypeError));
    warn.mockRestore();
  });

  it('a write failure keeps the edits, records save.failed and shows "Save failed: ..."', async () => {
    h.api.saveTaxonomyFile.mockRejectedValue(new Error('disk full'));
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    expect(s.dirty.has('accelerationist')).toBe(true);
    expect(s.saveError).toMatch(/^Save failed: /);
    expect(rec('save.failed')).toMatchObject({ type: 'state.error', component: 'taxonomy-store', level: 'error', data: { error: 'Error: disk full' } });
    expect(rec('save.completed')).toBeUndefined();
    expect(h.api.syncCommit).not.toHaveBeenCalled();
  });

  it('a commit failure is also a save failure and the dirty set is kept', async () => {
    h.api.syncCommit.mockRejectedValue(new Error('git down'));
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    expect(s.dirty.has('accelerationist')).toBe(true);
    expect(rec('save.failed')).toBeTruthy();
    expect(h.api.trackEvent).not.toHaveBeenCalled();
  });

  it('one integrity error says "1 error", two say "2 errors"', async () => {
    const one = loaded(['accelerationist']);
    one.accelerationist.nodes[0].parent_id = 'acc-beliefs-999';
    const s1 = makeSlice(one);
    await s1.save();
    expect(s1.integrityIssues).toHaveLength(1);
    expect(s1.saveError).toContain('Integrity check failed (1 error):');
    expect(s1.saveError).not.toContain('(1 errors)');
    const two = loaded(['accelerationist']);
    two.accelerationist.nodes[0].parent_id = 'acc-beliefs-999';
    two.accelerationist.nodes.push({ ...two.accelerationist.nodes[0], id: 'acc-beliefs-002', parent_id: 'acc-beliefs-998' });
    const s2 = makeSlice(two);
    await s2.save();
    expect(s2.integrityIssues).toHaveLength(2);
    expect(s2.saveError).toContain('Integrity check failed (2 errors):');
  });

  it('a save without integrity warnings records no save.validation event', async () => {
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    expect(rec('save.validation')).toBeUndefined();
  });

  it('integrity warnings let the save go ahead and record a warning with the branch context once it arrives', async () => {
    const w = loaded(['accelerationist']);
    w.accelerationist.nodes.push({ ...w.accelerationist.nodes[0], id: 'acc-beliefs-002', parent_id: 'acc-beliefs-001' }); // parent does not list the child
    const s = makeSlice(w);
    await s.save();
    expect(h.api.syncCommit).toHaveBeenCalledTimes(1);
    expect(s.dirty.size).toBe(0);
    await vi.waitFor(() => expect(rec('save.validation')).toBeTruthy());
    const ev = rec('save.validation')!;
    expect(ev).toMatchObject({ type: 'state.change', component: 'taxonomy-store', level: 'warn', data: { stage: 'integrity', session_branch: 'sess', behind_by: 0 } });
    expect(ev.data.warning_count).toBeGreaterThan(0);
    expect(ev.data.entities[0]).toMatch(/PARENT_CHILD_MISMATCH: /);
  });

  it('a changed policy action recounts the policy, merges the counts and, off the web target, notes the registry needs a commit', async () => {
    const pol = loaded(['accelerationist'], { policyRegistry: [{ id: 'pol-001', action: 'A', source_povs: [], member_count: 0 }] });
    pol.accelerationist.nodes[0].graph_attributes = { policy_actions: [{ policy_id: 'pol-001' }] };
    h.api.recountPolicyMembers.mockResolvedValue({ status: 'written', updated: [{ id: 'pol-001', member_count: 3, source_povs: ['accelerationist'] }] });
    const s = makeSlice(pol);
    await s.save();
    expect(h.api.recountPolicyMembers).toHaveBeenCalledWith(['pol-001']);
    expect(s.policyRegistry).toEqual([{ id: 'pol-001', action: 'A', source_povs: ['accelerationist'], member_count: 3 }]);
    expect(s.policyRecountNotice).toEqual({ kind: 'needs-commit', ids: ['pol-001'], reason: 'uncommitted' });
    expect(s.policyIdsBaseline['acc-beliefs-001']).toBe('["pol-001"]');
  });

  it('on the web target the recount gives no needs-commit notice', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    const pol = loaded(['accelerationist'], { policyRegistry: [{ id: 'pol-001', action: 'A', source_povs: [], member_count: 0 }] });
    pol.accelerationist.nodes[0].graph_attributes = { policy_actions: [{ policy_id: 'pol-001' }] };
    h.api.recountPolicyMembers.mockResolvedValue({ status: 'written', updated: [{ id: 'pol-001', member_count: 3, source_povs: ['accelerationist'] }] });
    const s = makeSlice(pol);
    await s.save();
    expect(s.policyRecountNotice).toBeNull();
    expect(s.policyRegistry[0].member_count).toBe(3);
  });

  it('a save with unchanged policy ids does not call the recount', async () => {
    const s = makeSlice(loaded(['accelerationist']));
    await s.save();
    expect(h.api.recountPolicyMembers).not.toHaveBeenCalled();
    expect(s.policyRecountNotice).toBeNull();
  });

  it('a throw while building the embedding batch is a warning, not a save failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bad = loaded(['accelerationist']);
    let armed = false;
    Object.defineProperty(bad.accelerationist.nodes[0], 'description', { get() { if (armed) throw new TypeError('late'); return 'A description.'; }, enumerable: true, configurable: true });
    h.api.syncCommit.mockImplementation(async () => { armed = true; return { commitSha: 'abc123', filesCommitted: 1 }; });
    const s = makeSlice(bad);
    await s.save();
    expect(s.saveError).toBeNull();
    expect(s.dirty.size).toBe(0);
    expect(rec('save.embedding-refresh-failed')).toMatchObject({ type: 'system.error', component: 'taxonomy-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: late' } });
    expect(warn).toHaveBeenCalledWith('[save] Post-save embedding refresh failed (save itself succeeded):', expect.any(TypeError));
    expect(rec('save.failed')).toBeUndefined();
    warn.mockRestore();
  });
});

// t/3561: an edit that clears a plain description is written again after the save that keeps the edit, not before it.
describe('plain descriptions after a save (t/3561)', () => {
  beforeEach(() => resetPlainDescriptionQueue());

  it('a changed description waits, then is queued by a successful save only', async () => {
    const s = makeSlice(loaded([]));
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { description: 'A different description.' });
    expect(usePlainDescriptionStore.getState().jobs['acc-beliefs-001']).toEqual({ state: 'waiting' });

    h.api.saveTaxonomyFile.mockRejectedValueOnce(new Error('disk full'));
    await s.save();
    expect(usePlainDescriptionStore.getState().jobs['acc-beliefs-001']).toEqual({ state: 'waiting' });

    await s.save();
    expect(usePlainDescriptionStore.getState().jobs['acc-beliefs-001']?.state).not.toBe('waiting');
  });

  it('an edit that keeps the description queues nothing', () => {
    const s = makeSlice(loaded([]));
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'New label', description: 'A description.' });
    expect(usePlainDescriptionStore.getState().jobs).toEqual({});
  });
});

// t/3561 (Quality on #8903): the plain-description queue saves on its own while the person works, so a save must not
// clear the unsaved mark of an edit made while it was writing.
describe('an edit made while a save is writing (t/3561)', () => {
  beforeEach(() => resetPlainDescriptionQueue());

  it('stays unsaved', async () => {
    const s = makeSlice(loaded([]));
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'Saved label' });
    h.api.saveTaxonomyFile.mockImplementationOnce(async () => { s.updatePovNode('safetyist', 'saf-beliefs-001', { label: 'Typed during the save' }); });
    await s.save();
    expect([...s.dirty]).toContain('safetyist');
  });

  it('a save with no edit during it leaves nothing unsaved', async () => {
    const s = makeSlice(loaded([]));
    s.updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'Saved label' });
    await s.save();
    expect(s.dirty.size).toBe(0);
  });
});
