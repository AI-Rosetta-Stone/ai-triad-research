// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1715: three povs assembling at once share ONE synthetic-vector load (one measured copy is 135 MB; three concurrent
// loads peaked at about 570 MB). A load that has finished is not held, and a failed load is not cached.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  loads: 0,
  release: null as null | (() => void),
  failNext: false,
}));

vi.mock('../storage/fileIO.js', () => ({
  readTaxonomyFile: vi.fn(async () => ({ nodes: [{ id: 'acc-beliefs-001', label: 'A', description: 'a' }] })),
  loadSyntheticEmbeddings: vi.fn(async () => {
    h.loads++;
    if (h.failNext) { h.failNext = false; throw new Error('storage down'); }
    await new Promise<void>((resolve) => { h.release = resolve; });
    return { 'acc-beliefs-001': { pov: 'accelerationist', vectors: [[1, 0, 0]] } };
  }),
}));
vi.mock('../ai/aiBackends.js', () => ({
  computeEmbeddings: vi.fn(async (texts: string[]) => ({ vectors: texts.map(() => [0.1, 0.2, 0.3]) })),
}));

import { getAssembledCorpus, __resetCorpusCacheForTest } from '../routes/corpusAssemblyCache.js';

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeEach(() => { h.loads = 0; h.release = null; h.failNext = false; __resetCorpusCacheForTest(); });

describe('synthetic-vector load is single-flight across povs (t/1715)', () => {
  it('three povs assembling concurrently start one load, and all three resolve from it', async () => {
    const all = Promise.all([getAssembledCorpus('accelerationist'), getAssembledCorpus('safetyist'), getAssembledCorpus('skeptic')]);
    for (let i = 0; i < 10; i++) await tick();
    expect(h.loads).toBe(1);
    h.release?.();
    const [a, s, k] = await all;
    expect(a.allNodeIds.length).toBeGreaterThan(0);
    expect(s.allNodeIds.length).toBeGreaterThan(0);
    expect(k.allNodeIds.length).toBeGreaterThan(0);
    expect(h.loads).toBe(1);
  });

  it('once the load has finished, a later assemble starts a fresh load (the shared copy is not held)', async () => {
    const first = getAssembledCorpus('accelerationist');
    for (let i = 0; i < 10; i++) await tick();
    h.release?.();
    await first;
    const second = getAssembledCorpus('safetyist');
    for (let i = 0; i < 10; i++) await tick();
    expect(h.loads).toBe(2);
    h.release?.();
    await second;
  });

  it('a failed load is not cached: the next assemble retries', async () => {
    h.failNext = true;
    await expect(getAssembledCorpus('accelerationist')).rejects.toThrow('storage down');
    const retry = getAssembledCorpus('accelerationist');
    for (let i = 0; i < 10; i++) await tick();
    expect(h.loads).toBe(2);
    h.release?.();
    await retry;
  });
});
