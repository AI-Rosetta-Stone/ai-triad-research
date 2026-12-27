// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S2a (PA t/1970#21, TL p/471#284): the load path reads its camps from the document's topic. The context-swap tests bind a context that differs from the AI one
// (reset before and after), run the real action, and show the camps and their ORDER come from the context: the file names passed to the bridge, the progress labels, which
// camp loads alone first, and what the reload reads. A camp key the store has no field for is a thrown ActionableError, never an empty result.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  api: {
    loadTaxonomyFileForEdit: vi.fn(), loadTaxonomyFilesForEdit: vi.fn(), taxonomyFilesInUse: vi.fn(), loadPolicyRegistry: vi.fn(), loadConflictFiles: vi.fn(),
    loadConflictClusters: vi.fn(), loadAggregatedCruxes: vi.fn(),
  },
}));
vi.mock('@bridge', () => ({ api: h.api }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: () => {} }) }));
vi.mock('../../../data/lineageCategories', () => ({ loadLineageCategoriesData: vi.fn() }));
vi.mock('../../../data/lineageLookup', () => ({ loadLineageInfoData: vi.fn() }));
const baselineSpy = vi.hoisted(() => vi.fn());
vi.mock('./staleBranchHint', async (orig) => ({ ...(await orig<typeof import('./staleBranchHint')>()), markFilesAsBaseline: (files: never) => { baselineSpy(files); } }));

import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { bindDocumentTopic, documentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
const { createTaxonomyDataSlice } = await import('./taxonomyDataSlice');
const { resolveNode } = await import('../superseded');
const { campFile, campPatch } = await import('../campFiles');

type S = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
function makeSlice(campKeys: readonly string[] = []): S {
  const s: S = {};
  const set = (u: unknown) => { Object.assign(s, typeof u === 'function' ? (u as (x: S) => S)(s) : u); };
  Object.assign(s, createTaxonomyDataSlice(set as never, (() => s) as never, {} as never) as unknown as S);
  if (campKeys.length > 0) s.setCampKeys(campKeys);
  return s;
}
const file = (pov: string, id: string) => ({ pov, nodes: [{ id, category: 'Beliefs', label: id, description: 'd', parent_id: null, children: [], situation_refs: [] }] });

function createTopicContextStems(): string[] { return contextOf(['safetyist', 'accelerationist']).camps.map(c => c.fileStem); }

/** The AI context with its camps cut and reordered: safetyist first, then accelerationist (skeptic dropped). */
function contextOf(keys: string[]): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'variant-topic' };
  // The file stems DIFFER from the keys (e.g. 'safetyist-file'): the bridge's argument is the camp KEY: the desktop resolves it through its key-to-file map (main/fileIO.ts readTaxonomyFileFor); the server today reads <taxonomy dir>/<pov>.json, i.e. treats it as the file stem (server/storage/fileIO.ts resolveTaxonomyFilePath), so the two agree only while key equals stem (ServerStorage's side: t/2172#10).
  manifest.camps = keys.map(k => ({ ...manifest.camps.find(c => c.key === k)!, taxonomyFile: `${k}-file.json` }));
  return createTopicContext(manifest, { packRoot: '<test>' });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDocumentTopicForTests();
  h.api.loadTaxonomyFileForEdit.mockImplementation(async (name: string) => (name === 'situations' ? { nodes: [] } : file(name, `${name.slice(0, 3)}-beliefs-001`)));
  h.api.loadTaxonomyFilesForEdit.mockImplementation(async (names: string[]) => names.map(n => (n === 'situations' ? { nodes: [] } : file(n, `${n.slice(0, 3)}-beliefs-001`))));
  h.api.loadPolicyRegistry.mockResolvedValue({ policies: [] });
  h.api.loadConflictFiles.mockResolvedValue([]);
  h.api.loadConflictClusters.mockResolvedValue(null);
  h.api.loadAggregatedCruxes.mockResolvedValue(null);
});
afterEach(() => resetDocumentTopicForTests());

describe('loadAll reads its camps from the document topic (t/1970 S2a)', () => {
  it('a context with two camps in another order: the first camp loads alone, the progress labels and the bridge calls follow the context', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    const slice = makeSlice(documentTopic().campKeys);
    await slice.loadAll(true);
    expect(h.api.loadTaxonomyFileForEdit.mock.calls.map(c => c[0])).toEqual(['safetyist', 'accelerationist', 'situations']);
    expect(h.api.taxonomyFilesInUse.mock.calls.map(c => c[0])).toEqual([['safetyist'], ['accelerationist', 'situations']]); // t/3558
    expect(slice.loadingProgress.total).toBe(4); // two camps + situations + registry
    expect(slice.loadingProgress.completed).toEqual(['Safetyist', 'Accelerationist', 'Situations', 'Policy Registry']);
    expect(slice.safetyist.nodes[0].id).toBe('saf-beliefs-001');
    expect(slice.accelerationist.nodes[0].id).toBe('acc-beliefs-001');
    let unknown: unknown;
    try { campFile(slice, 'skeptic'); } catch (err) { unknown = err; }
    expect(unknown).toMatchObject({ code: 'taxonomy_store_no_camp_field' }); // not a camp of this topic
  });

  it('the guard "already loaded" looks at the topic\'s FIRST camp, not at a fixed one', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    const slice = makeSlice(documentTopic().campKeys);
    slice.accelerationist = file('accelerationist', 'acc-beliefs-001'); // loaded, but it is not this topic's first camp
    await slice.loadAll(false);
    expect(h.api.loadTaxonomyFileForEdit).toHaveBeenCalled();
    h.api.loadTaxonomyFileForEdit.mockClear();
    slice.safetyist = file('safetyist', 'saf-beliefs-001'); // the first camp is loaded now
    await slice.loadAll(false);
    expect(h.api.loadTaxonomyFileForEdit).not.toHaveBeenCalled();
  });

  it('the built-in topic keeps the old order exactly: accelerationist alone, then safetyist, skeptic, situations', async () => {
    bindDocumentTopic(contextOf(['accelerationist', 'safetyist', 'skeptic']));
    const slice = makeSlice(documentTopic().campKeys);
    await slice.loadAll(true);
    expect(h.api.loadTaxonomyFileForEdit.mock.calls.map(c => c[0])).toEqual(['accelerationist', 'safetyist', 'skeptic', 'situations']);
    expect(slice.loadingProgress.completed).toEqual(['Accelerationist', 'Safetyist', 'Skeptic', 'Situations', 'Policy Registry']);
  });

  it('a camp with another key loads its own file, and an unknown key still throws', async () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'strange-topic' };
    manifest.camps = [{ ...manifest.camps[0], key: 'mystery', prefix: 'mys', taxonomyFile: 'mystery.json' }];
    bindDocumentTopic(createTopicContext(manifest, { packRoot: '<test>' }));
    const slice = makeSlice(documentTopic().campKeys);
    await slice.loadAll(true);
    expect(slice.mystery.nodes[0].id).toBe('mys-beliefs-001');
    expect(slice.getAllNodeIds()).toContain('mys-beliefs-001');
    expect(resolveNode(slice, 'mys-beliefs-001')?.id).toBe('mys-beliefs-001');
    expect(slice.lookupPinnedData('mys-beliefs-001')).toMatchObject({ type: 'pov', pov: 'mystery' });
    let unknownFile: unknown;
    try { campFile(slice, 'not-a-camp'); } catch (err) { unknownFile = err; }
    expect(unknownFile).toMatchObject({ code: 'taxonomy_store_no_camp_field' });
    let unknownPatch: unknown;
    try { campPatch('not-a-camp', file('not-a-camp', 'x')); } catch (err) { unknownPatch = err; }
    expect(unknownPatch).toMatchObject({ code: 'taxonomy_store_no_camp_field' });
  });

  it('the bridge gets the camp KEY, not the file stem, even when they differ', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    expect(createTopicContextStems()).toEqual(['safetyist-file', 'accelerationist-file']); // the fixture really has different stems
    await makeSlice(documentTopic().campKeys).loadAll(true);
    expect(h.api.loadTaxonomyFileForEdit.mock.calls.map(c => c[0])).not.toContain('safetyist-file');
  });

  it('a LATER camp with another key loads too: every earlier file is kept', async () => {
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.topic = { ...manifest.topic, id: 'late-strange-topic' };
    manifest.camps = [manifest.camps[0], { ...manifest.camps[1], key: 'mystery', prefix: 'mys', taxonomyFile: 'mystery.json' }];
    bindDocumentTopic(createTopicContext(manifest, { packRoot: '<test>' }));
    const slice = makeSlice(documentTopic().campKeys);
    await slice.loadAll(true);
    expect(slice.accelerationist.nodes[0].id).toBe('acc-beliefs-001');
    expect(slice.mystery.nodes[0].id).toBe('mys-beliefs-001');
    expect(slice.campKeys).toEqual(['accelerationist', 'mystery']);
    expect(slice.getAllNodeIds()).toEqual(expect.arrayContaining(['acc-beliefs-001', 'mys-beliefs-001']));
    expect(resolveNode(slice, 'mys-beliefs-001')?.id).toBe('mys-beliefs-001');
    expect(slice.lookupPinnedData('mys-beliefs-001')).toMatchObject({ type: 'pov', pov: 'mystery' });
  });

  it('unbound, the action refuses: it never falls back to the built-in topic', async () => {
    const slice = makeSlice();
    await expect(slice.loadAll(true)).rejects.toMatchObject({ code: 'document_topic_unbound' });
    expect(h.api.loadTaxonomyFileForEdit).not.toHaveBeenCalled();
  });
});

describe('reloadKeepingEdits reads its camps from the document topic (t/1970 S2a)', () => {
  it('a context with two camps in another order: the reload asks the bridge for those files in that order, then situations', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    const slice = makeSlice(documentTopic().campKeys);
    slice.accelerationist = file('accelerationist', 'acc-beliefs-001');
    slice.safetyist = file('safetyist', 'saf-beliefs-001');
    slice.situations = { nodes: [] };
    const report = await slice.reloadKeepingEdits();
    expect(h.api.loadTaxonomyFilesForEdit).toHaveBeenCalledWith(['safetyist', 'accelerationist', 'situations']);
    expect(report.ok).toBe(true);
  });
});

describe('loadAll details after the staged load (t/1970 S2a, Quality p/57#1054 group 3)', () => {
  const policyNode = (id: string, policyId: string) => ({ ...file('x', id).nodes[0], graph_attributes: { policy_actions: [{ policy_id: policyId }] } });

  it('every camp after the first is normalised (cross_cutting_refs becomes situation_refs)', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    const legacy = (n: string) => (n === 'situations' ? { nodes: [] } : { pov: n, nodes: [(({ situation_refs: _drop, ...node }) => ({ ...node, cross_cutting_refs: ['sit-001'] }))(file(n, `${n.slice(0, 3)}-beliefs-001`).nodes[0])] });
    h.api.loadTaxonomyFileForEdit.mockImplementation(async (n: string) => legacy(n));
    h.api.loadTaxonomyFilesForEdit.mockImplementation(async (names: string[]) => names.map(legacy));
    const slice = makeSlice(documentTopic().campKeys);
    await slice.loadAll(true);
    expect(slice.accelerationist.nodes[0].situation_refs).toEqual(['sit-001']);
  });

  it('the baselines are taken: the first file at the first load, then the rest files AND situations', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    const slice = makeSlice(documentTopic().campKeys);
    baselineSpy.mockClear();
    await slice.loadAll(true);
    const calls = baselineSpy.mock.calls.map(c => c[0] as Array<{ pov?: string; nodes?: unknown[] } | null>);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([slice.safetyist]);
    expect(calls[1]).toEqual([slice.accelerationist, slice.situations]);
  });

  it('the policy-id baseline includes an id that only the situations file carries', async () => {
    bindDocumentTopic(contextOf(['safetyist', 'accelerationist']));
    h.api.loadTaxonomyFileForEdit.mockImplementation(async (name: string) => (name === 'situations' ? { nodes: [policyNode('sit-001', 'pol-only-here')] } : file(name, `${name.slice(0, 3)}-beliefs-001`)));
    h.api.loadTaxonomyFilesForEdit.mockImplementation(async (names: string[]) => names.map(n => (n === 'situations' ? { nodes: [policyNode('sit-001', 'pol-only-here')] } : file(n, `${n.slice(0, 3)}-beliefs-001`))));
    const slice = makeSlice(documentTopic().campKeys);
    await slice.loadAll(true);
    expect(Object.keys(slice.policyIdsBaseline)).toContain('sit-001');
  });
});
