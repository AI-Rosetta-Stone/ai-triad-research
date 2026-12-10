// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1591 step 2: characterization of runClusterView, written against the code BEFORE its complexity refactor and kept as its guard.
// Same harness idea as analysisSlice.characterization.test.ts: set() merges into one state object and every partial is recorded in order.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const record = vi.fn();
const generateText = vi.fn();
const computeEmbeddings = vi.fn();
const nliClassify = vi.fn();
const clusterByEmbedding = vi.fn();
const labelPromptArgs: unknown[] = [];
const buildClusterLabelPrompt = vi.fn((clusters: unknown) => { labelPromptArgs.push(structuredClone(clusters)); return `LABELPROMPT:${JSON.stringify(clusters)}`; });

vi.mock('@bridge', () => ({ api: {
  generateText: (...a: unknown[]) => generateText(...a),
  computeEmbeddings: (...a: unknown[]) => computeEmbeddings(...a),
  nliClassify: (...a: unknown[]) => nliClassify(...a),
  onGenerateTextProgress: () => () => undefined,
} }));
let recorderAvailable = true;
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => (recorderAvailable ? { record } : null) }));
vi.mock('../../../prompts/analysis', () => ({ distinctionAnalysisPrompt: () => 'D', nodeCritiquePrompt: () => 'C' }));
vi.mock('../../../utils/clustering', () => ({
  clusterByEmbedding: (...a: unknown[]) => clusterByEmbedding(...a),
  buildClusterLabelPrompt: (c: unknown) => buildClusterLabelPrompt(c),
}));

const { createAnalysisSlice } = await import('./analysisSlice');
const { mapErrorToUserMessage } = await import('../../../utils/errorMessages');

type Bag = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function makeSlice(initial: Bag = {}) {
  const state: Bag = { embeddingCache: new Map([['seed', [1]]]), embeddingDirty: false, buildEmbeddingTexts: vi.fn(), ...initial };
  const sets: Bag[] = [];
  const set = (partial: unknown) => {
    const p = typeof partial === 'function' ? (partial as (s: Bag) => Bag)(state) : (partial as Bag);
    sets.push(p);
    Object.assign(state, p);
  };
  const slice = createAnalysisSlice(set as never, (() => state) as never, {} as never);
  Object.assign(state, slice);
  return { slice, state, sets };
}

const N = (id: string, over: Bag = {}) => ({ id, label: `Label ${id}`, description: `Desc ${id}`, ...over });
const file = (...ids: string[]) => ({ nodes: ids.map(id => N(id)) });

beforeEach(() => {
  vi.clearAllMocks();
  labelPromptArgs.length = 0;
  recorderAvailable = true;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('runClusterView: start, guards and the embedding cache', () => {
  it('does nothing when the POV file is not loaded', async () => {
    const { slice, sets } = makeSlice({ accelerationist: null });
    await slice.runClusterView('accelerationist');
    expect(sets).toEqual([]);
  });

  it('starts loading, then ends with the view and loading cleared', async () => {
    clusterByEmbedding.mockReturnValue([['a', 'b']]);
    generateText.mockResolvedValue({ text: '["Alpha"]' });
    const { slice, sets, state } = makeSlice({ accelerationist: file('a', 'b') });
    await slice.runClusterView('accelerationist');
    expect(sets[0]).toEqual({ clusterLoading: true, clusterError: null });
    expect(sets[sets.length - 1]).toEqual({ clusterView: { clusters: [{ label: 'Alpha', nodeIds: ['a', 'b'] }], misfits: undefined }, clusterLoading: false });
    expect(state.clusterError).toBeNull();
  });

  it('computes embeddings when dirty, even with a NON-EMPTY cache, and clusters on the fresh cache', async () => {
    clusterByEmbedding.mockReturnValue([['a']]);
    const buildEmbeddingTexts = vi.fn().mockReturnValue({ ids: ['x', 'y'], texts: ['tx', 'ty'] });
    computeEmbeddings.mockResolvedValue({ vectors: [[1], [2]] });
    const { slice, sets } = makeSlice({ accelerationist: file('a'), embeddingDirty: true, embeddingCache: new Map([['old', [9]]]), buildEmbeddingTexts });
    await slice.runClusterView('accelerationist');
    expect(buildEmbeddingTexts).toHaveBeenCalledWith(new Set(), new Set());
    expect(computeEmbeddings).toHaveBeenCalledWith(['tx', 'ty'], ['x', 'y']);
    const embedSet = sets.find(s => 'embeddingCache' in s)!;
    expect(embedSet.embeddingDirty).toBe(false);
    expect([...(embedSet.embeddingCache as Map<string, number[]>).entries()]).toEqual([['x', [1]], ['y', [2]]]);
    expect(clusterByEmbedding.mock.calls[0][1]).toBe(embedSet.embeddingCache);
  });

  it('an empty clean cache also computes; a clean non-empty one does not and is passed through as is', async () => {
    clusterByEmbedding.mockReturnValue([['a']]);
    const buildEmbeddingTexts = vi.fn().mockReturnValue({ ids: ['x'], texts: ['tx'] });
    computeEmbeddings.mockResolvedValue({ vectors: [[1]] });
    await makeSlice({ accelerationist: file('a'), embeddingCache: new Map(), buildEmbeddingTexts }).slice.runClusterView('accelerationist');
    expect(computeEmbeddings).toHaveBeenCalledTimes(1);
    computeEmbeddings.mockClear();
    const cache = new Map([['a', [1]]]);
    await makeSlice({ accelerationist: file('a'), embeddingCache: cache, buildEmbeddingTexts }).slice.runClusterView('accelerationist');
    expect(computeEmbeddings).not.toHaveBeenCalled();
    expect(clusterByEmbedding.mock.calls[1][1]).toBe(cache);
  });

  it('no texts to embed ends with the error and no clustering', async () => {
    const { slice, state } = makeSlice({ accelerationist: file('a'), embeddingDirty: true, buildEmbeddingTexts: vi.fn().mockReturnValue({ ids: [], texts: [] }) });
    await slice.runClusterView('accelerationist');
    expect(state).toMatchObject({ clusterLoading: false, clusterError: 'No embeddings available' });
    expect(clusterByEmbedding).not.toHaveBeenCalled();
  });

  it('clusters the POV node ids with at most 6 clusters at threshold 0.55', async () => {
    clusterByEmbedding.mockReturnValue([['a']]);
    await makeSlice({ safetyist: file('a', 'b', 'c') }).slice.runClusterView('safetyist');
    const [ids, , maxClusters, threshold] = clusterByEmbedding.mock.calls[0];
    expect(ids).toEqual(['a', 'b', 'c']);
    expect(maxClusters).toBe(6);
    expect(threshold).toBe(0.55);
  });

  it('no clusters formed ends with the error', async () => {
    clusterByEmbedding.mockReturnValue([]);
    const { slice, state } = makeSlice({ accelerationist: file('a') });
    await slice.runClusterView('accelerationist');
    expect(state).toMatchObject({ clusterLoading: false, clusterError: 'Could not form clusters' });
  });

  it('a failure records an error and sets the user message', async () => {
    const boom = new Error('boom');
    clusterByEmbedding.mockImplementation(() => { throw boom; });
    const { slice, state } = makeSlice({ accelerationist: file('a') });
    await slice.runClusterView('accelerationist');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', level: 'error', message: 'Failed to run POV cluster view' }));
    expect(state).toMatchObject({ clusterLoading: false, clusterError: mapErrorToUserMessage(boom, { kind: 'ai' }) });
  });
});

describe('runClusterView: labels', () => {
  it('the label prompt gets only the multi-node clusters, with each node label (or its id when unlabelled)', async () => {
    clusterByEmbedding.mockReturnValue([['a', 'zz'], ['b'], ['c', 'd']]);
    generateText.mockResolvedValue({ text: '["X","Y"]' });
    await makeSlice({ accelerationist: file('a', 'b', 'c', 'd') }).slice.runClusterView('accelerationist');
    expect(labelPromptArgs[0]).toEqual([
      { nodeIds: ['a', 'zz'], labels: ['Label a', 'zz'] },
      { nodeIds: ['c', 'd'], labels: ['Label c', 'Label d'] },
    ]);
    expect(generateText).toHaveBeenCalledWith('LABELPROMPT:' + JSON.stringify(labelPromptArgs[0]));
  });

  it('with no multi-node cluster there is no AI call, and the singletons become Other', async () => {
    clusterByEmbedding.mockReturnValue([['a'], ['b']]);
    const { slice, state } = makeSlice({ accelerationist: file('a', 'b') });
    await slice.runClusterView('accelerationist');
    expect(generateText).not.toHaveBeenCalled();
    expect(state.clusterView).toEqual({ clusters: [{ label: 'Other', nodeIds: ['a', 'b'] }], misfits: undefined });
  });

  it('labels are cleaned of code fences', async () => {
    clusterByEmbedding.mockReturnValue([['a', 'b']]);
    generateText.mockResolvedValue({ text: '```json\n["Fenced"]\n```' });
    const { slice, state } = makeSlice({ accelerationist: file('a', 'b') });
    await slice.runClusterView('accelerationist');
    expect(state.clusterView.clusters[0].label).toBe('Fenced');
    expect(record).not.toHaveBeenCalled();
  });

  it('a failed parse records a warning and falls back to Cluster N by position among the multi-node clusters', async () => {
    clusterByEmbedding.mockReturnValue([['a'], ['b', 'c'], ['d', 'e']]);
    generateText.mockResolvedValue({ text: 'not json' });
    const { slice, state } = makeSlice({ accelerationist: file('a', 'b', 'c', 'd', 'e') });
    await slice.runClusterView('accelerationist');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'Failed to parse POV cluster labels from AI response' }));
    expect(state.clusterView.clusters.map((c: Bag) => c.label)).toEqual(['Cluster 1', 'Cluster 2', 'Other']);
  });

  it('a label missing from the answer falls back to Cluster N (its position among the multi-node clusters, not among all)', async () => {
    clusterByEmbedding.mockReturnValue([['s'], ['a', 'b'], ['c', 'd']]);
    generateText.mockResolvedValue({ text: '["Only"]' });
    const { slice, state } = makeSlice({ accelerationist: file('s', 'a', 'b', 'c', 'd') });
    await slice.runClusterView('accelerationist');
    expect(state.clusterView.clusters.map((c: Bag) => c.label)).toEqual(['Only', 'Cluster 2', 'Other']);
  });

  it('an empty-string label also falls back', async () => {
    clusterByEmbedding.mockReturnValue([['a', 'b']]);
    generateText.mockResolvedValue({ text: '[""]' });
    const { slice, state } = makeSlice({ accelerationist: file('a', 'b') });
    await slice.runClusterView('accelerationist');
    expect(state.clusterView.clusters).toHaveLength(1);
  });
});

describe('runClusterView: ordering and the NLI misfit pass', () => {
  const labels = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => `L${i}`));
  const run = async (raw: string[][], ids: string[], extra: Bag = {}) => {
    clusterByEmbedding.mockReturnValue(raw);
    generateText.mockResolvedValue({ text: labels(raw.filter(r => r.length > 1).length) });
    const made = makeSlice({ accelerationist: { nodes: ids.map(id => N(id, extra[id] ?? {})) } });
    await made.slice.runClusterView('accelerationist');
    return made;
  };

  it('clusters sort by size, largest first (ties keep their order); Other comes last and keeps its order', async () => {
    nliClassify.mockResolvedValue({ results: [] });
    const { state } = await run([['s2'], ['a', 'b'], ['c', 'd', 'e'], ['f', 'g'], ['s1']], ['s2', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 's1']);
    expect(state.clusterView.clusters).toEqual([
      { label: 'L1', nodeIds: ['c', 'd', 'e'] },
      { label: 'L0', nodeIds: ['a', 'b'] },
      { label: 'L2', nodeIds: ['f', 'g'] },
      { label: 'Other', nodeIds: ['s2', 's1'] },
    ]);
  });

  it('pairs are built only for clusters of three or more, every unordered pair once, with the description, else the label, else the id', async () => {
    nliClassify.mockResolvedValue({ results: [] });
    await run([['a', 'b'], ['c', 'd', 'unknown']], ['a', 'b', 'c', 'd'], { c: { description: '' } });
    const pairs = nliClassify.mock.calls[0][0];
    expect(pairs).toEqual([
      { text_a: 'Label c', text_b: 'Desc d', clusterIdx: 1, idA: 'c', idB: 'd' },
      { text_a: 'Label c', text_b: 'unknown', clusterIdx: 1, idA: 'c', idB: 'unknown' },
      { text_a: 'Desc d', text_b: 'unknown', clusterIdx: 1, idA: 'd', idB: 'unknown' },
    ]);
  });

  it('the cluster index is the position before sorting', async () => {
    nliClassify.mockResolvedValue({ results: [] });
    await run([['a', 'b', 'c'], ['d', 'e', 'f', 'g']], ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    const idx = nliClassify.mock.calls[0][0].map((p: Bag) => p.clusterIdx);
    expect(idx).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1]);
  });

  it('no NLI call when no cluster has three members', async () => {
    await run([['a', 'b'], ['c']], ['a', 'b', 'c']);
    expect(nliClassify).not.toHaveBeenCalled();
  });

  const verdicts = (pairs: string[][], contra: string[]) => ({ results: pairs.map(([x, y]) => ({ nli_label: contra.includes(x + y) ? 'contradiction' : 'entailment' })) });
  const PAIRS4 = [['a', 'b'], ['a', 'c'], ['a', 'd'], ['b', 'c'], ['b', 'd'], ['c', 'd']];

  it('a node whose contradictions outnumber its agreements is a misfit when under half the cluster is flagged', async () => {
    nliClassify.mockResolvedValue(verdicts(PAIRS4, ['ad', 'bd', 'cd']));
    const { state } = await run([['a', 'b', 'c', 'd']], ['a', 'b', 'c', 'd']);
    expect(state.clusterView.misfits).toEqual(new Set(['d']));
    expect(console.log).toHaveBeenCalledWith('[clusterView] NLI flagged 1 potential misfit nodes:', 'd');
  });

  it('exactly half of the cluster flagged is not enough, and equal counts are not a misfit', async () => {
    nliClassify.mockResolvedValue(verdicts(PAIRS4, ['ab', 'ac', 'bd']));
    const { state } = await run([['a', 'b', 'c', 'd']], ['a', 'b', 'c', 'd']);
    expect(state.clusterView.misfits).toBeUndefined();
    expect(console.log).not.toHaveBeenCalled();
  });

  it('everyone contradicting leaves no misfits, and an all-agree cluster has none either', async () => {
    nliClassify.mockResolvedValue(verdicts(PAIRS4, ['ab', 'ac', 'ad', 'bc', 'bd', 'cd']));
    expect((await run([['a', 'b', 'c', 'd']], ['a', 'b', 'c', 'd'])).state.clusterView.misfits).toBeUndefined();
    nliClassify.mockResolvedValue(verdicts(PAIRS4, []));
    expect((await run([['a', 'b', 'c', 'd']], ['a', 'b', 'c', 'd'])).state.clusterView.misfits).toBeUndefined();
  });

  it('the half rule applies per cluster', async () => {
    const ids = ['a', 'b', 'c', 'd', 'x', 'y', 'z'];
    const pairs = [...PAIRS4, ['x', 'y'], ['x', 'z'], ['y', 'z']];
    nliClassify.mockResolvedValue(verdicts(pairs, ['ad', 'bd', 'cd', 'xy', 'xz', 'yz']));
    const { state } = await run([['a', 'b', 'c', 'd'], ['x', 'y', 'z']], ids);
    expect(state.clusterView.misfits).toEqual(new Set(['d']));
  });

  it('an NLI failure records a warning and the view is still produced without misfits', async () => {
    nliClassify.mockRejectedValue(new Error('nli down'));
    const { state } = await run([['a', 'b', 'c']], ['a', 'b', 'c']);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'NLI misfit detection failed during cluster view' }));
    expect(console.warn).toHaveBeenCalledWith('[clusterView] NLI misfit detection failed, continuing without:', expect.any(Error));
    expect(state.clusterView).toEqual({ clusters: [{ label: 'L0', nodeIds: ['a', 'b', 'c'] }], misfits: undefined });
    expect(state.clusterLoading).toBe(false);
    expect(state.clusterError).toBeNull();
  });

  it('the first pair counts, and a tie between agreements and contradictions is not a misfit', async () => {
    nliClassify.mockResolvedValue(verdicts(PAIRS4, ['ab', 'ac']));
    const { state } = await run([['a', 'b', 'c', 'd']], ['a', 'b', 'c', 'd']);
    expect(state.clusterView.misfits).toEqual(new Set(['a']));
    nliClassify.mockResolvedValue(verdicts([['x', 'y'], ['x', 'z'], ['y', 'z']], ['xy', 'xz']));
    expect((await run([['x', 'y', 'z']], ['x', 'y', 'z'])).state.clusterView.misfits).toEqual(new Set(['x']));
  });

  it('several misfits are logged comma-separated', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];
    const pairs: string[][] = [];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) pairs.push([ids[i], ids[j]]);
    // h and i contradict everybody else; the rest agree among themselves
    nliClassify.mockResolvedValue(verdicts(pairs, pairs.filter(([x, y]) => 'hi'.includes(x) || 'hi'.includes(y)).map(([x, y]) => x + y)));
    const { state } = await run([ids], ids);
    expect(state.clusterView.misfits).toEqual(new Set(['h', 'i']));
    expect(console.log).toHaveBeenCalledWith('[clusterView] NLI flagged 2 potential misfit nodes:', 'h, i');
  });

  it('error records name the component and the error; with no recorder the failure is still reported', async () => {
    nliClassify.mockRejectedValue(new TypeError('nli down'));
    await run([['a', 'b', 'c']], ['a', 'b', 'c']);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'taxonomy-store', error: expect.objectContaining({ name: 'TypeError', message: 'TypeError: nli down' }) }));
    record.mockClear();
    recorderAvailable = false;
    nliClassify.mockRejectedValue(new Error('x'));
    const { state } = await run([['a', 'b', 'c']], ['a', 'b', 'c']);
    expect(state.clusterView.clusters).toHaveLength(1);
    clusterByEmbedding.mockImplementation(() => { throw new Error('boom'); });
    const failed = makeSlice({ accelerationist: file('a') });
    await failed.slice.runClusterView('accelerationist');
    expect(failed.state.clusterError).toBeTruthy();
    expect(record).not.toHaveBeenCalled();
  });
});
