// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PovNode } from '../../../types/taxonomy';

const computeEmbeddings = vi.fn();
const record = vi.fn();
const baselines = new Map<string, PovNode>();
vi.mock('./staleBranchHint', () => ({ baselineNodeFor: (id: string) => baselines.get(id) }));
vi.mock('@bridge', () => ({ api: { computeEmbeddings: (...a: unknown[]) => computeEmbeddings(...a) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../campFiles', () => ({
  campFile: (s: Record<string, unknown>, k: string) => s[k],
  campPatch: (k: string, f: unknown) => ({ [k]: f }),
}));

const { followTestingFigures, compareEditedScopes, SCOPE_COMPARE_TIMEOUT_MS } = await import('./testingFiguresAfterEdit');

const before = 'A belief. Encompasses: faster chips; cheaper power. Excludes: nothing.';
const node = (description: string, previous = before): PovNode => ({
  id: 'acc-beliefs-001', category: 'Beliefs', label: 'x', description,
  description_history: [{ date: '2026-12-27', previous, value: description, source: 'interactive' }],
} as unknown as PovNode);

function store(n: PovNode, loaded?: PovNode) {
  if (loaded) baselines.set(loaded.id, loaded);
  const state = { campKeys: ['acc'], acc: { nodes: [n] }, dirty: new Set(['acc']) };
  return { state, set: (update: (s: never) => object) => { Object.assign(state, update(state as never)); } };
}
const loadedNode = () => ({ id: 'acc-beliefs-001', category: 'Beliefs', label: 'x', description: before } as unknown as PovNode);
const lost = (s: ReturnType<typeof store>) => s.state.acc.nodes[0].description_history!.map(h => h.scope_lost);
const chipsVectors = async (texts: string[]) => ({ vectors: texts.map(t => (t.includes('faster chips') ? [1, 0] : [0, 1])) });
const save = (s: ReturnType<typeof store>) => compareEditedScopes(s.state as never, s.set);

describe('testing figures after a description change (t/3573)', () => {
  beforeEach(() => { vi.clearAllMocks(); baselines.clear(); });

  it('redoes the figures for the new wording at once, without comparing', () => {
    const n = node('A new wording. Encompasses: faster chips.');
    followTestingFigures(n, before);
    expect(n.graph_attributes?.testing_figures).toBeDefined();
    expect(computeEmbeddings).not.toHaveBeenCalled();
  });

  it('marks nothing lost when every Encompasses entry survives', async () => {
    computeEmbeddings.mockImplementation(chipsVectors);
    const s = store(node('Reworded. Encompasses: faster chips; cheaper power. Excludes: nothing.'), loadedNode());
    await save(s);
    expect(lost(s)).toEqual([false]);
  });

  // Quality on #8916: typing reaches the store one keystroke at a time.
  it('compares once, with the loaded wording, and marks every entry of a gradual rewrite', async () => {
    computeEmbeddings.mockImplementation(chipsVectors);
    const steps = ['Encompasses: fasteer chips; cheaper power.', 'Encompasses: sloweer chips; cheaper power.', 'Encompasses: slower chips; cheaper power.'];
    const n = { ...node(steps[2]), description_history: steps.map((value, i) => ({ date: '2026-12-27', previous: steps[i - 1] ?? before, value, source: 'interactive' })) } as unknown as PovNode;
    const s = store(n, loadedNode());
    await save(s);
    expect(computeEmbeddings).toHaveBeenCalledTimes(1);
    expect(lost(s)).toEqual([true, true, true]);
  });

  it('without an embedder leaves the entry unmarked and records a warning', async () => {
    computeEmbeddings.mockRejectedValue(new Error('no model'));
    const s = store(node('Narrower. Encompasses: faster chips.'), loadedNode());
    await save(s);
    expect(lost(s)).toEqual([undefined]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });

  // Quality on #8916: the save waits on this, so a hung embedder must not hold the write.
  it('gives up on a hung embedder and leaves the entry unmarked', async () => {
    vi.useFakeTimers();
    computeEmbeddings.mockReturnValue(new Promise(() => {}));
    const s = store(node('Narrower. Encompasses: faster chips.'), loadedNode());
    const done = save(s);
    await vi.advanceTimersByTimeAsync(SCOPE_COMPARE_TIMEOUT_MS);
    await done;
    vi.useRealTimers();
    expect(lost(s)).toEqual([undefined]);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });

  it('does not wait when no description changed', () => {
    expect(save(store(node(before), loadedNode()))).toBeNull();
  });
});
