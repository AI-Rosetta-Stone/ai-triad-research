// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1591: characterization of runNodeCritique and runClusterConflicts, written against the code BEFORE its complexity refactor and kept as its guard.
// A small harness stands in for zustand: set() merges into one state object (so sequences are visible) and every partial is recorded in order.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const record = vi.fn();
const generateText = vi.fn();
const computeEmbeddings = vi.fn();
const unsubscribe = vi.fn();
let progressCb: ((p: unknown) => void) | null = null;
const onGenerateTextProgress = vi.fn((cb: (p: unknown) => void) => { progressCb = cb; return unsubscribe; });
const clusterByEmbedding = vi.fn();
const labelPromptArgs: unknown[] = []; // a copy at call time: the slice later sorts those arrays in place
const buildClusterLabelPrompt = vi.fn((clusters: unknown) => { labelPromptArgs.push(structuredClone(clusters)); return `LABELPROMPT:${JSON.stringify(clusters)}`; });
const critiqueCtx = vi.fn();

vi.mock('@bridge', () => ({ api: { generateText: (...a: unknown[]) => generateText(...a), computeEmbeddings: (...a: unknown[]) => computeEmbeddings(...a), onGenerateTextProgress: (cb: (p: unknown) => void) => onGenerateTextProgress(cb) } }));
let recorderAvailable = true;
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => (recorderAvailable ? { record } : null) }));
vi.mock('../../../prompts/analysis', () => ({
  distinctionAnalysisPrompt: () => 'DISTINCTION',
  nodeCritiquePrompt: (ctx: unknown) => { critiqueCtx(ctx); return 'CRITIQUE_PROMPT'; },
}));
vi.mock('../../../utils/clustering', () => ({
  clusterByEmbedding: (...a: unknown[]) => clusterByEmbedding(...a),
  buildClusterLabelPrompt: (c: unknown) => buildClusterLabelPrompt(c),
}));

const { createAnalysisSlice } = await import('./analysisSlice');
const { mapErrorToUserMessage } = await import('../../../utils/errorMessages');

type Bag = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function makeSlice(initial: Bag = {}) {
  const state: Bag = { geminiModel: 'model-x', edgesFile: null, situations: null, policyRegistry: null, conflicts: null, embeddingCache: new Map(), embeddingDirty: false, buildEmbeddingTexts: vi.fn(), ...initial };
  const sets: Bag[] = [];
  const set = (partial: unknown) => {
    const p = typeof partial === 'function' ? (partial as (s: Bag) => Bag)(state) : (partial as Bag);
    sets.push(p);
    Object.assign(state, p);
  };
  const get = () => state as never;
  const slice = createAnalysisSlice(set as never, get, {} as never);
  Object.assign(state, slice);
  return { slice, state, sets };
}

beforeEach(() => {
  vi.clearAllMocks();
  progressCb = null;
  recorderAvailable = true;
  labelPromptArgs.length = 0;
});

const NODE = (over: Bag = {}) => ({ id: 'acc-beliefs-001', label: 'L', description: 'D', category: 'Beliefs', parent_id: null, children: [], situation_refs: [], ...over });

describe('runNodeCritique: the state it sets and in what order', () => {
  it('sets the loading state first, then steps 2, 3, 4 and the result', async () => {
    generateText.mockResolvedValue({ text: 'CRITIQUE' });
    const { slice, state, sets } = makeSlice();
    const node = NODE();
    await slice.runNodeCritique('accelerationist', node as never);
    expect(sets[0]).toEqual({
      analysisLoading: true, analysisError: null, analysisResult: null, analysisStep: 1, analysisRetry: null, analysisCached: false,
      analysisElementA: { label: 'L', description: 'D', category: 'Beliefs' }, analysisElementB: null, analysisTitle: 'AI Analysis',
      analysisCritiquePov: 'accelerationist', analysisCritiqueNodeId: 'acc-beliefs-001', analysisCritiqueOriginalNode: node,
    });
    expect(sets[0].analysisCritiqueOriginalNode).not.toBe(node); // a copy
    expect(sets.slice(1)).toEqual([
      { analysisStep: 2 }, { analysisStep: 3 }, { analysisStep: 4, analysisRetry: null }, { analysisResult: 'CRITIQUE', analysisLoading: false, analysisStep: 0 },
    ]);
    expect(state.analysisResult).toBe('CRITIQUE');
    expect(generateText).toHaveBeenCalledWith('CRITIQUE_PROMPT', 'model-x');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('a progress callback sets analysisRetry while the call runs', async () => {
    let release: (v: { text: string }) => void = () => {};
    generateText.mockReturnValue(new Promise(r => { release = r; }));
    const { slice, state } = makeSlice();
    const done = slice.runNodeCritique('safetyist', NODE() as never);
    await Promise.resolve();
    progressCb?.({ attempt: 1 });
    expect(state.analysisRetry).toEqual({ attempt: 1 });
    release({ text: 'x' });
    await done;
    expect(state.analysisRetry).toBeNull();
  });

  it('a failure still sets the error state when no recorder is available', async () => {
    recorderAvailable = false;
    generateText.mockRejectedValue(new Error('boom'));
    const { slice, state } = makeSlice();
    await slice.runNodeCritique('skeptic', NODE() as never);
    expect(state).toMatchObject({ analysisLoading: false, analysisStep: 0 });
    expect(state.analysisError).not.toBeNull();
    expect(record).not.toHaveBeenCalled();
  });

  it('a failure records an error, sets the user message and step 0, and still unsubscribes', async () => {
    const err = new Error('boom');
    generateText.mockRejectedValue(err);
    const { slice, state } = makeSlice();
    await slice.runNodeCritique('skeptic', NODE() as never);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to run node critique' }));
    expect(state).toMatchObject({ analysisLoading: false, analysisError: mapErrorToUserMessage(err, { kind: 'ai' }), analysisStep: 0, analysisRetry: null });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe('runNodeCritique: the prompt inputs', () => {
  const run = async (initial: Bag, node: Bag, pov = 'accelerationist') => {
    generateText.mockResolvedValue({ text: 'ok' });
    const { slice } = makeSlice(initial);
    await slice.runNodeCritique(pov as never, node as never);
    return critiqueCtx.mock.calls[0][0] as Bag;
  };
  const edge = (source: string, target: string) => ({ source, target, type: 'SUPPORTS', confidence: 0.5, rationale: 'r', status: 'approved', extra: 'dropped' });

  it('the edges are those touching the node, its parent, its children or its situation refs, with only the five fields', async () => {
    const edges = [edge('acc-beliefs-001', 'x'), edge('x', 'par'), edge('kid', 'x'), edge('x', 'sit-1'), edge('x', 'y')];
    const ctx = await run({ edgesFile: { edges } }, NODE({ parent_id: 'par', children: ['kid'], situation_refs: ['sit-1'] }));
    const parsed = JSON.parse(ctx.edgesJson);
    expect(parsed.map((e: Bag) => `${e.source}>${e.target}`)).toEqual(['acc-beliefs-001>x', 'x>par', 'kid>x', 'x>sit-1']);
    expect(Object.keys(parsed[0])).toEqual(['source', 'target', 'type', 'confidence', 'rationale']);
    expect(ctx.edgesJson).toBe(JSON.stringify(parsed, null, 2));
  });

  it('a single touching edge is enough to replace the placeholder', async () => {
    const ctx = await run({ edgesFile: { edges: [edge('acc-beliefs-001', 'x')] } }, NODE());
    expect(JSON.parse(ctx.edgesJson)).toHaveLength(1);
  });

  it('no edges (none touch, or no edges file) gives the placeholder', async () => {
    expect((await run({ edgesFile: { edges: [edge('p', 'q')] } }, NODE())).edgesJson).toBe('(no edges involving this node)');
    critiqueCtx.mockClear();
    expect((await run({}, NODE())).edgesJson).toBe('(no edges involving this node)');
  });

  it('situations: the nodes the node refers to, three fields; a placeholder when not loaded', async () => {
    const situations = { nodes: [{ id: 'sit-1', label: 'S1', description: 'd1', extra: 1 }, { id: 'sit-2', label: 'S2', description: 'd2' }] };
    const ctx = await run({ situations }, NODE({ situation_refs: ['sit-1'] }));
    expect(JSON.parse(ctx.crossCuttingJson)).toEqual([{ id: 'sit-1', label: 'S1', description: 'd1' }]);
    expect(ctx.crossCuttingJson).toBe(JSON.stringify([{ id: 'sit-1', label: 'S1', description: 'd1' }], null, 2)); // two-space indent
    critiqueCtx.mockClear();
    expect((await run({}, NODE())).crossCuttingJson).toBe('(situations not loaded)');
  });

  it('the POV file: the node and its neighbours, plus the siblings under the same parent; a placeholder when not loaded', async () => {
    const accelerationist = { nodes: [
      { id: 'acc-beliefs-001', label: 'A', category: 'Beliefs', parent_id: 'par', extra: 1 },
      { id: 'sib', label: 'S', category: 'Beliefs', parent_id: 'par' },
      { id: 'par', label: 'P', category: 'Beliefs', parent_id: null },
      { id: 'other', label: 'O', category: 'Beliefs', parent_id: 'else' },
    ] };
    const ctx = await run({ accelerationist }, NODE({ parent_id: 'par' }));
    expect(JSON.parse(ctx.povJson).map((n: Bag) => n.id)).toEqual(['acc-beliefs-001', 'sib', 'par']);
    expect(Object.keys(JSON.parse(ctx.povJson)[0])).toEqual(['id', 'label', 'category', 'parent_id']);
    expect(ctx.povJson).toBe(JSON.stringify(JSON.parse(ctx.povJson), null, 2));
    critiqueCtx.mockClear();
    const noParent = await run({ accelerationist }, NODE({ parent_id: null }));
    expect(JSON.parse(noParent.povJson).map((n: Bag) => n.id)).toEqual(['acc-beliefs-001']); // no siblings without a parent
    critiqueCtx.mockClear();
    expect((await run({}, NODE())).povJson).toBe('(POV file not loaded)');
  });

  it('the policy registry: the policies the node names or its edges reach; every policy when it names none; a placeholder when not loaded', async () => {
    const policyRegistry = [{ id: 'pol-1', action: 'a1', source_povs: ['x'], extra: 1 }, { id: 'pol-2', action: 'a2', source_povs: [] }, { id: 'pol-3', action: 'a3', source_povs: [] }];
    const named = await run({ policyRegistry }, NODE({ graph_attributes: { policy_actions: [{ policy_id: 'pol-1' }, { policy_id: '' }] } }));
    expect(JSON.parse(named.policyRegistryJson)).toEqual([{ id: 'pol-1', action: 'a1', source_povs: ['x'] }]);
    expect(named.policyRegistryJson).toBe(JSON.stringify([{ id: 'pol-1', action: 'a1', source_povs: ['x'] }], null, 2));
    critiqueCtx.mockClear();
    const viaEdges = await run({ policyRegistry, edgesFile: { edges: [edge('pol-2', 'acc-beliefs-001'), edge('acc-beliefs-001', 'pol-3')] } }, NODE());
    expect(JSON.parse(viaEdges.policyRegistryJson).map((p: Bag) => p.id)).toEqual(['pol-2', 'pol-3']);
    critiqueCtx.mockClear();
    const none = await run({ policyRegistry }, NODE());
    expect(JSON.parse(none.policyRegistryJson).map((p: Bag) => p.id)).toEqual(['pol-1', 'pol-2', 'pol-3']);
    critiqueCtx.mockClear();
    expect((await run({}, NODE())).policyRegistryJson).toBe('(policy registry not loaded)');
  });

  it('the node itself, and the POV name (its label)', async () => {
    const node = NODE({ description: 'The description' });
    const ctx = await run({}, node);
    expect(ctx.nodeJson).toBe(JSON.stringify(node, null, 2));
    expect(ctx.povName).toBe('Accelerationist');
    critiqueCtx.mockClear();
    await expect(run({}, node, 'unknown-pov')).rejects.toMatchObject({ code: 'taxonomy_store_no_camp_field' }); // t/2674 PR1: the camp file is read through campFile, which throws for a key the store has no field for
  });
});

describe('runClusterConflicts', () => {
  const conflicts = (n: number) => Array.from({ length: n }, (_, i) => ({ claim_id: `c${i}`, claim_label: `Label ${String.fromCharCode(90 - (i % 26))}${i}` }));
  const withEmbeddings = (extra: Bag = {}) => ({ embeddingCache: new Map([['c0', [1]]]), embeddingDirty: false, ...extra });

  it('does nothing without conflicts', async () => {
    const { slice, sets } = makeSlice({ conflicts: null });
    await slice.runClusterConflicts();
    await makeSlice({ conflicts: [] }).slice.runClusterConflicts();
    expect(sets).toEqual([]);
  });

  it('starts loading, then clears it with the clusters', async () => {
    clusterByEmbedding.mockReturnValue([['c0', 'c1']]);
    generateText.mockResolvedValue({ text: '["Alpha"]' });
    const { slice, sets, state } = makeSlice({ conflicts: conflicts(2), ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(sets[0]).toEqual({ conflictClusterLoading: true, conflictClusterError: null });
    expect(sets[sets.length - 1]).toEqual({ conflictClusters: [{ label: 'Alpha', nodeIds: ['c1', 'c0'] }], conflictClusterLoading: false });
    expect(state.conflictClusterError).toBeNull();
  });

  it('computes embeddings when dirty or empty, and keeps the cache for the clustering call', async () => {
    clusterByEmbedding.mockReturnValue([['c0']]);
    const buildEmbeddingTexts = vi.fn().mockReturnValue({ ids: ['a', 'b'], texts: ['ta', 'tb'] });
    computeEmbeddings.mockResolvedValue({ vectors: [[1], [2]] });
    const { slice, sets } = makeSlice({ conflicts: conflicts(1), embeddingDirty: true, buildEmbeddingTexts });
    await slice.runClusterConflicts();
    expect(buildEmbeddingTexts).toHaveBeenCalledWith(new Set(), new Set());
    expect(computeEmbeddings).toHaveBeenCalledWith(['ta', 'tb'], ['a', 'b']);
    const embedSet = sets.find(s => 'embeddingCache' in s)!;
    expect(embedSet.embeddingDirty).toBe(false);
    expect([...(embedSet.embeddingCache as Map<string, number[]>).entries()]).toEqual([['a', [1]], ['b', [2]]]);
    expect(clusterByEmbedding.mock.calls[0][1]).toBe(embedSet.embeddingCache);
  });

  it('an empty cache also triggers the compute; a clean non-empty one does not', async () => {
    clusterByEmbedding.mockReturnValue([['c0']]);
    const buildEmbeddingTexts = vi.fn().mockReturnValue({ ids: ['a'], texts: ['ta'] });
    computeEmbeddings.mockResolvedValue({ vectors: [[1]] });
    await makeSlice({ conflicts: conflicts(1), embeddingDirty: false, embeddingCache: new Map(), buildEmbeddingTexts }).slice.runClusterConflicts();
    expect(computeEmbeddings).toHaveBeenCalledTimes(1);
    computeEmbeddings.mockClear();
    await makeSlice({ conflicts: conflicts(1), ...withEmbeddings(), buildEmbeddingTexts }).slice.runClusterConflicts();
    expect(computeEmbeddings).not.toHaveBeenCalled();
  });

  it('no texts to embed ends with the error and no clustering', async () => {
    const { slice, state } = makeSlice({ conflicts: conflicts(2), embeddingDirty: true, buildEmbeddingTexts: vi.fn().mockReturnValue({ ids: [], texts: [] }) });
    await slice.runClusterConflicts();
    expect(state).toMatchObject({ conflictClusterLoading: false, conflictClusterError: 'No embeddings available' });
    expect(clusterByEmbedding).not.toHaveBeenCalled();
  });

  it.each([[10, 8], [400, 8], [401, 9], [750, 15], [751, 15], [5000, 15]])('%i conflicts allow %i clusters (threshold 0.45)', async (count, max) => {
    clusterByEmbedding.mockReturnValue([['c0']]);
    await makeSlice({ conflicts: conflicts(count), ...withEmbeddings() }).slice.runClusterConflicts();
    const [ids, , maxClusters, threshold] = clusterByEmbedding.mock.calls[0];
    expect(ids).toHaveLength(count);
    expect(maxClusters).toBe(max);
    expect(threshold).toBe(0.45);
  });

  it('no clusters formed ends with the error', async () => {
    clusterByEmbedding.mockReturnValue([]);
    const { slice, state } = makeSlice({ conflicts: conflicts(3), ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(state).toMatchObject({ conflictClusterLoading: false, conflictClusterError: 'Could not form clusters' });
  });

  it('the label prompt gets only the multi-node clusters, with each claim label (or its id when unlabelled)', async () => {
    clusterByEmbedding.mockReturnValue([['c0', 'c1'], ['c2'], ['c3', 'c4']]);
    generateText.mockResolvedValue({ text: '["A","B"]' });
    const list = [...conflicts(4), { claim_id: 'c4', claim_label: '' }];
    await makeSlice({ conflicts: list, ...withEmbeddings() }).slice.runClusterConflicts();
    expect(labelPromptArgs).toEqual([[
      { nodeIds: ['c0', 'c1'], labels: [list[0].claim_label, list[1].claim_label] },
      { nodeIds: ['c3', 'c4'], labels: [list[3].claim_label, 'c4'] },
    ]]);
    expect(generateText).toHaveBeenCalledWith(expect.stringContaining('LABELPROMPT'));
  });

  it('with no multi-node cluster there is no AI call, and the singletons become Other', async () => {
    clusterByEmbedding.mockReturnValue([['c1'], ['c0']]);
    const { slice, state } = makeSlice({ conflicts: conflicts(2), ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(generateText).not.toHaveBeenCalled();
    expect(state.conflictClusters).toEqual([{ label: 'Other', nodeIds: ['c1', 'c0'] }]); // sorted by claim label
  });

  it('labels are cleaned of code fences; a failed parse falls back to Cluster N with a warning', async () => {
    clusterByEmbedding.mockReturnValue([['c0', 'c1'], ['c2', 'c3']]);
    generateText.mockResolvedValue({ text: '```json\n["Zed", "Alpha"]\n```' });
    const ok = makeSlice({ conflicts: conflicts(4), ...withEmbeddings() });
    await ok.slice.runClusterConflicts();
    expect(ok.state.conflictClusters.map((c: Bag) => c.label)).toEqual(['Alpha', 'Zed']); // clusters sorted by label

    generateText.mockResolvedValue({ text: 'not json' });
    const bad = makeSlice({ conflicts: conflicts(4), ...withEmbeddings() });
    await bad.slice.runClusterConflicts();
    expect(bad.state.conflictClusters.map((c: Bag) => c.label)).toEqual(['Cluster 1', 'Cluster 2']);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to parse conflict cluster labels from AI response', error: expect.objectContaining({ name: 'SyntaxError' }) }));
  });

  it('a label missing from the answer falls back to Cluster N (its position among the multi-node clusters)', async () => {
    clusterByEmbedding.mockReturnValue([['c0', 'c1'], ['c9'], ['c2', 'c3']]);
    generateText.mockResolvedValue({ text: '["Only one"]' });
    const { slice, state } = makeSlice({ conflicts: conflicts(4), ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(state.conflictClusters.map((c: Bag) => c.label)).toEqual(['Cluster 2', 'Only one', 'Other']);
  });

  it('clusters sort by label, node ids by claim label (ids without one sort first), and Other comes last, sorted too', async () => {
    clusterByEmbedding.mockReturnValue([['b', 'a'], ['z'], ['y']]);
    generateText.mockResolvedValue({ text: '["Group"]' });
    const list = [{ claim_id: 'a', claim_label: 'Apple' }, { claim_id: 'b', claim_label: 'Banana' }, { claim_id: 'y', claim_label: 'Yam' }, { claim_id: 'z', claim_label: 'Zucchini' }];
    const { slice, state } = makeSlice({ conflicts: list, ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(state.conflictClusters).toEqual([{ label: 'Group', nodeIds: ['a', 'b'] }, { label: 'Other', nodeIds: ['y', 'z'] }]);
  });

  it('a cluster member with no claim label sorts first', async () => {
    clusterByEmbedding.mockReturnValue([['b', 'ghost', 'a']]);
    generateText.mockResolvedValue({ text: '["G"]' });
    const { slice, state } = makeSlice({ conflicts: [{ claim_id: 'a', claim_label: 'Apple' }, { claim_id: 'b', claim_label: 'Banana' }], ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(state.conflictClusters).toEqual([{ label: 'G', nodeIds: ['ghost', 'a', 'b'] }]);
  });

  it('a failure records an error and sets the user message', async () => {
    const err = new Error('net');
    clusterByEmbedding.mockImplementation(() => { throw err; });
    const { slice, state } = makeSlice({ conflicts: conflicts(2), ...withEmbeddings() });
    await slice.runClusterConflicts();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to run conflict cluster view', error: expect.objectContaining({ name: 'Error', message: 'Error: net' }) }));
    expect(state).toMatchObject({ conflictClusterLoading: false, conflictClusterError: mapErrorToUserMessage(err, { kind: 'ai' }) });
  });
});
