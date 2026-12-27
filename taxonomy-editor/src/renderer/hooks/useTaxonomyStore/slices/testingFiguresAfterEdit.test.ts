// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PovNode } from '../../../types/taxonomy';

const computeEmbeddings = vi.fn();
const record = vi.fn();
vi.mock('@bridge', () => ({ api: { computeEmbeddings: (...a: unknown[]) => computeEmbeddings(...a) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../campFiles', () => ({
  campFile: (s: Record<string, unknown>, k: string) => s[k],
  campPatch: (k: string, f: unknown) => ({ [k]: f }),
}));

const { followTestingFigures } = await import('./testingFiguresAfterEdit');

const before = 'A belief. Encompasses: faster chips; cheaper power. Excludes: nothing.';
const node = (description: string, previous = before): PovNode => ({
  id: 'acc-beliefs-001', category: 'Beliefs', label: 'x', description,
  description_history: [{ date: '2026-12-27', previous, value: description, source: 'interactive' }],
} as unknown as PovNode);

function store(n: PovNode) {
  const state = { acc: { nodes: [n] }, dirty: new Set<string>() };
  return { state, set: (update: (s: never) => object) => { Object.assign(state, update(state as never)); } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const entry = (s: ReturnType<typeof store>) => s.state.acc.nodes[0].description_history![0];

describe('testing figures after a description change (t/3573)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('redoes the figures for the new wording at once', () => {
    computeEmbeddings.mockReturnValue(new Promise(() => {}));
    const n = node('A new wording. Encompasses: faster chips.');
    followTestingFigures(n, before, 'acc', store(n).set);
    expect(n.graph_attributes?.testing_figures).toBeDefined();
  });

  it('marks nothing lost when every Encompasses entry survives', async () => {
    computeEmbeddings.mockImplementation(async (texts: string[]) => ({ vectors: texts.map(t => (t.includes('chips') ? [1, 0] : [0, 1])) }));
    const n = node('Reworded. Encompasses: faster chips; cheaper power. Excludes: nothing.');
    const s = store(n);
    followTestingFigures(n, before, 'acc', s.set);
    await settle();
    expect(entry(s).scope_lost).toBe(false);
    expect(s.state.dirty.has('acc')).toBe(true);
  });

  it('marks a dropped entry as lost', async () => {
    computeEmbeddings.mockImplementation(async (texts: string[]) => ({ vectors: texts.map(t => (t.includes('chips') ? [1, 0] : [0, 1])) }));
    const n = node('Narrower. Encompasses: faster chips. Excludes: nothing.');
    const s = store(n);
    followTestingFigures(n, before, 'acc', s.set);
    await settle();
    expect(entry(s).scope_lost).toBe(true);
  });

  it('without an embedder leaves the entry unmarked and records a warning', async () => {
    computeEmbeddings.mockRejectedValue(new Error('no model'));
    const n = node('Narrower. Encompasses: faster chips.');
    const s = store(n);
    followTestingFigures(n, before, 'acc', s.set);
    await settle();
    expect(entry(s).scope_lost).toBeUndefined();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  });

  it('does nothing when the description did not change', () => {
    const n = node(before);
    followTestingFigures(n, before, 'acc', store(n).set);
    expect(n.graph_attributes).toBeUndefined();
    expect(computeEmbeddings).not.toHaveBeenCalled();
  });
});
