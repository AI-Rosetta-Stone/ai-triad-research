// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2735 (PA ruling t/2735#2): computeEmbeddings resolves ids against the corpus it is GIVEN (another topic's own embeddings.json), never the process-wide default, and a topic with no corpus
// computes every vector from the text. Harness after aiBackendsComputeEmbeddings.characterization.test.ts: the encoder and the data-file read are stood in.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ onnxCompute: vi.fn(), warmup: vi.fn(), readData: vi.fn() }));
vi.mock('../logger.js', () => ({
  log: { api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
  getRequestId: () => 'req-test', LOG_MAX_LINE_BYTES: 65536,
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  tryWarmup: h.warmup, warmup: vi.fn(async () => true), computeEmbedding: vi.fn(async () => new Array(384).fill(0)), computeEmbeddings: h.onnxCompute,
}));
vi.mock('../storage/readDataFile.js', () => ({ readDataFile: h.readData }));
vi.mock('../config.js', async (importActual) => ({ ...(await importActual<typeof import('../config.js')>()), isEmbeddingWorkerOffloadEnabled: () => false }));

import { computeEmbeddings, _setPythonAvailableForTest, _resetPythonAvailableForTest, _resetEmbeddingsCacheForTest } from '../ai/aiBackends.embeddings.js';
import type { EmbeddingsFile } from '../../../../lib/electron-shared/embeddingIO.js';

const vec = (x: number): number[] => new Array(384).fill(x);
const nodes = (o: Record<string, number>): EmbeddingsFile['nodes'] => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, { pov: 'acc', vector: vec(x) }]));
const corpusOf = (o: Record<string, number>): EmbeddingsFile => ({ model: 'all-MiniLM-L6-v2', dimension: 384, node_count: Object.keys(o).length, nodes: nodes(o) });

beforeEach(() => {
  for (const f of [h.onnxCompute, h.warmup, h.readData]) f.mockReset();
  h.onnxCompute.mockImplementation(async (t: string[]) => t.map(() => vec(0.5))); // a vector computed from text is 0.5
  h.warmup.mockResolvedValue(true);
  h.readData.mockResolvedValue(Buffer.from(JSON.stringify(corpusOf({ 'acc-001': 0.9, 'both-001': 0.8 }))));
  _setPythonAvailableForTest(false);
  _resetEmbeddingsCacheForTest();
});
afterEach(() => { _resetPythonAvailableForTest(); });

describe('computeEmbeddings with a topic corpus (t/2735)', () => {
  it('the default (no corpus option) resolves against the process-wide corpus, as before', async () => {
    const out = await computeEmbeddings(['x', 'y'], ['acc-001', 'new-001']);
    expect([out.cacheHits, out.cacheMisses]).toEqual([1, 1]);
    expect(out.vectors[0]).toEqual(vec(0.9));
    expect(h.readData).toHaveBeenCalledTimes(1);
  });
  it('an id that exists only in the DEFAULT corpus, sent under another topic with another text, gets a vector computed from that text (cacheHits 0)', async () => {
    const out = await computeEmbeddings(['energy text'], ['acc-001'], undefined, { corpus: corpusOf({ 'utl-001': 0.3 }) });
    expect(out.cacheHits).toBe(0); expect(out.cacheMisses).toBe(1);
    expect(out.vectors[0]).toEqual(vec(0.5));
    expect(h.readData).not.toHaveBeenCalled(); // the process-wide corpus is never even loaded for another topic
  });
  it('an id in both corpora gets the REQUEST topic vector', async () => {
    const out = await computeEmbeddings(['t'], ['both-001'], undefined, { corpus: corpusOf({ 'both-001': 0.2 }) });
    expect(out.cacheHits).toBe(1);
    expect(out.vectors[0]).toEqual(vec(0.2));
  });
  it('a topic with no corpus (null): every id is a miss and every vector is computed from its text', async () => {
    const out = await computeEmbeddings(['a', 'b'], ['acc-001', 'both-001'], undefined, { corpus: null });
    expect([out.cacheHits, out.cacheMisses]).toEqual([0, 2]);
    expect(out.vectors).toEqual([vec(0.5), vec(0.5)]);
    expect(h.readData).not.toHaveBeenCalled();
  });
  it('t/2782: an inherited name (constructor, __proto__, toString) is a MISS in the default corpus, never a hit', async () => {
    const out = await computeEmbeddings(['a', 'b', 'c', 'd'], ['constructor', '__proto__', 'toString', 'acc-001']);
    expect([out.cacheHits, out.cacheMisses]).toEqual([1, 3]); // only acc-001 is a real node
  });
  it('a topic call leaves the default corpus answers as they were', async () => {
    await computeEmbeddings(['t'], ['both-001'], undefined, { corpus: corpusOf({ 'both-001': 0.2 }) });
    const out = await computeEmbeddings(['t'], ['both-001']);
    expect(out.vectors[0]).toEqual(vec(0.8));
  });
});
