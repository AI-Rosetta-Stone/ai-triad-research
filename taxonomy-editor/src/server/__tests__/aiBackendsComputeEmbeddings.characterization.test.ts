// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2239: characterization of computeEmbeddings and its helpers (the embeddings.json first load, the Python probe and batch
// path) on the ORIGINAL aiBackends.ts, before the embeddings section moves to its own module. It pins what the mutation gate
// found unpinned: the first load's returned cache, the novel-text demand WARN, the Python probe command, a batch-encode output
// that does not parse, both failure wraps (a per-chunk timeout, including a non-Error rejection, and the generic one), and the
// recorded events and log lines. The Python subprocess, ONNX, the data-file read and the resolver are stood in; nothing touches
// disk. Harness after aiBackendsUpdateNodeEmbeddings.test.ts.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ActionableError } from '../../../../lib/debate/errors.js';

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  apiInfo: vi.fn(),
  apiError: vi.fn(),
  serverWarn: vi.fn(),
  onnxCompute: vi.fn(),
  warmup: vi.fn(),
  readData: vi.fn(),
  execCalls: [] as Array<{ args: string[]; opts: Record<string, unknown>; stdin: string[] }>,
  pyImpl: { fn: (cb: (err: Error | null, out: string, errOut: string) => void) => cb(null, '{}', '') },
  resolver: { override: null as null | (() => Promise<number[][]>) },
}));

vi.mock('../logger.js', () => ({
  log: {
    api: { info: h.apiInfo, warn: vi.fn(), error: h.apiError, debug: vi.fn() },
    server: { info: vi.fn(), warn: h.serverWarn, error: vi.fn(), debug: vi.fn() },
  },
  getRequestId: () => 'req-test',
  LOG_MAX_LINE_BYTES: 65536,
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
  setGlobalRecorder: vi.fn(),
}));
vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>();
  return {
    ...real,
    execFile: (_cmd: string, args: string[], opts: Record<string, unknown>, cb: (err: Error | null, out: string, errOut: string) => void) => {
      const call = { args, opts, stdin: [] as string[] };
      h.execCalls.push(call);
      h.pyImpl.fn(cb);
      return { on: vi.fn(), kill: vi.fn(), stdin: { write: (s: string) => { call.stdin.push(s); }, end: vi.fn() } };
    },
  };
});
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  tryWarmup: h.warmup, warmup: vi.fn(async () => true),
  computeEmbedding: vi.fn(async () => new Array(384).fill(0)),
  computeEmbeddings: h.onnxCompute,
}));
vi.mock('../storage/readDataFile.js', () => ({ readDataFile: h.readData }));
vi.mock('../config.js', async (importActual) => {
  const actual = await importActual<typeof import('../config.js')>();
  return { ...actual, isEmbeddingWorkerOffloadEnabled: () => false };
});
vi.mock('../../../../lib/embeddings/embeddingResolver.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../../lib/embeddings/embeddingResolver.js')>();
  return { ...actual, resolveEmbeddings: (...a: Parameters<typeof actual.resolveEmbeddings>) => (h.resolver.override ? h.resolver.override() : actual.resolveEmbeddings(...a)) };
});

import { computeEmbeddings, _setPythonAvailableForTest, _resetPythonAvailableForTest, _resetEmbeddingsCacheForTest, EMBEDDING_COMPUTE_CHUNK, EMBEDDINGS_REQUEST_TIMEOUT_MS } from '../ai/aiBackends.js';

type Rec = { type?: string; component?: string; level?: string; message?: string; data?: Record<string, unknown>; error?: { name?: string; message?: string } };
const recs = (): Rec[] => h.records as Rec[];
const vec = (x: number): number[] => new Array(384).fill(x);
const fileWith = (nodes: Record<string, unknown>): Buffer => Buffer.from(JSON.stringify({ model: 'all-MiniLM-L6-v2', dimension: 384, node_count: Object.keys(nodes).length, nodes }));
const caught = async (p: Promise<unknown>): Promise<ActionableError> => {
  try { await p; } catch (e) { return e as ActionableError; }
  throw new Error('expected a rejection');
};

beforeEach(() => {
  h.records.length = 0;
  h.execCalls.length = 0;
  for (const f of [h.apiInfo, h.apiError, h.serverWarn, h.onnxCompute, h.warmup, h.readData]) f.mockReset();
  h.pyImpl.fn = (cb) => cb(null, '{}', '');
  h.resolver.override = null;
  h.onnxCompute.mockImplementation(async (t: string[]) => t.map((_, i) => vec(0.1 + i / 1000)));
  h.warmup.mockResolvedValue(true);
  h.readData.mockResolvedValue(fileWith({}));
  _setPythonAvailableForTest(false);
  _resetEmbeddingsCacheForTest();
});
afterEach(() => { vi.restoreAllMocks(); _resetPythonAvailableForTest(); });

describe('computeEmbeddings: the first load of embeddings.json', () => {
  it('the very first call already counts cache hits from the file it just loaded', async () => {
    h.readData.mockResolvedValue(fileWith({ n1: { pov: 'acc', vector: vec(0.9) } }));
    const out = await computeEmbeddings(['known', 'novel'], ['n1', 'n-new']);
    expect([out.cacheHits, out.cacheMisses]).toEqual([1, 1]);
    expect(h.readData).toHaveBeenCalledTimes(1);
    expect(recs().find((r) => r.type === 'system.info')).toEqual({
      type: 'system.info', component: 'ai-backends', level: 'info', message: 'embeddings.json loaded: 1 nodes',
      data: { embeddings_node_count: 1, embeddings_model: 'all-MiniLM-L6-v2' },
    });
  });
});

describe('computeEmbeddings: the novel-text demand WARN', () => {
  it('more than 256 misses records one WARN with the exact text and data', async () => {
    const texts = Array.from({ length: 257 }, (_, i) => `t${i}`);
    await computeEmbeddings(texts, undefined, undefined, { requester: 'route-x' });
    const warns = recs().filter((r) => r.message?.startsWith('Novel-text demand'));
    expect(warns).toEqual([{
      type: 'system.error', component: 'ai-backends', level: 'warn',
      message: 'Novel-text demand 257 exceeds by-design baseline 256 (calibrated: organic-normal ~200 + ~500-text throughput/timeout wall, t/3199) — the worker raises the compute ceiling but does not bound demand; check for an unbounded-demand caller',
      data: { requester: 'route-x', cacheMisses: 257, cacheHits: 0, baseline: 256, inputCount: 257 },
    }]);
  });

  it('256 misses records no demand WARN; the requester defaults to unknown in the chain log', async () => {
    await computeEmbeddings(Array.from({ length: 256 }, (_, i) => `t${i}`));
    expect(recs().some((r) => r.message?.startsWith('Novel-text demand'))).toBe(false);
    expect(h.apiInfo).toHaveBeenCalledWith(expect.objectContaining({ component: 'api', subsystem: 'ai-backends', requester: 'unknown', offloadFlag: false, chainMembers: ['onnx-batch'], inputCount: 256, cacheHits: 0, cacheMisses: 256 }), 'computeEmbeddings chain resolved');
  });
});

describe('computeEmbeddings: the Python path', () => {
  it('probes with `-c import sentence_transformers` and, when that fails, WARNs once and uses ONNX', async () => {
    _resetPythonAvailableForTest();
    h.pyImpl.fn = (cb) => cb(new Error('no python'), '', '');
    const out = await computeEmbeddings(['a']);
    expect(h.execCalls).toHaveLength(1);
    expect(h.execCalls[0].args).toEqual(['-c', 'import sentence_transformers']);
    expect(h.execCalls[0].opts).toEqual({ timeout: 10_000, windowsHide: true });
    expect(h.serverWarn).toHaveBeenCalledWith('[embeddings] Python sentence-transformers unavailable — using API only');
    expect(out.vectors).toEqual([vec(0.1)]);
  });

  it('batch-encode output that does not parse records a WARN and falls back to ONNX (the callback runs after the call returns)', async () => {
    _setPythonAvailableForTest(true);
    h.pyImpl.fn = (cb) => { setImmediate(() => cb(null, 'not json', '')); };
    const out = await computeEmbeddings(['a', 'b']);
    expect(out.vectors).toEqual([vec(0.1), vec(0.1)]); // as on main: the ONNX fallback encodes them one at a time here
    expect(h.onnxCompute).toHaveBeenCalled();
    const parse = recs().find((r) => r.message === 'Failed to parse batch-encode output');
    expect(parse).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'warn', error: { name: 'SyntaxError' } });
    expect(h.apiInfo).toHaveBeenCalledWith(expect.objectContaining({ chainMembers: ['python-batch', 'onnx-batch'] }), 'computeEmbeddings chain resolved');
  });
});

describe('computeEmbeddings: success and failure records', () => {
  it('records the completion with the input count and dimensions', async () => {
    await computeEmbeddings(['a', 'b']);
    const done = recs().find((r) => r.type === 'ai.response');
    expect(done?.message).toMatch(/^computeEmbeddings completed: 2 inputs in \d+ms$/);
    expect(done).toMatchObject({ component: 'ai-backends', level: 'info', data: { inputCount: 2, dimensions: 384, chainMembers: ['onnx-batch'], cacheHits: 0, cacheMisses: 2 } });
  });

  it('a timeout, even one rejected as a plain string, becomes the per-chunk timeout ActionableError', async () => {
    h.resolver.override = () => Promise.reject('embeddings-chunk timed out after 45s');
    const err = await caught(computeEmbeddings(['a', 'b']));
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Compute embeddings');
    expect(err.problem).toMatch(new RegExp(`^Embedding chunk timed out after \\d+ms \\(2 inputs\\) — a ${EMBEDDING_COMPUTE_CHUNK}-text chunk exceeded the ${EMBEDDINGS_REQUEST_TIMEOUT_MS / 1000}s per-chunk budget$`));
    expect(err.location).toBe('aiBackends.computeEmbeddings');
    expect(err.nextSteps).toEqual([
      `Increase EMBEDDINGS_REQUEST_TIMEOUT_MS (currently ${EMBEDDINGS_REQUEST_TIMEOUT_MS}ms) if ONNX compute on this host is slower than expected`,
      'Or reduce the batch size sent to /api/embeddings/compute',
    ]);
    expect(h.apiError).toHaveBeenCalledWith(expect.objectContaining({ component: 'api', subsystem: 'ai-backends', inputCount: 2, err: 'embeddings-chunk timed out after 45s' }), 'computeEmbeddings failed');
  });

  it('any other plain failure becomes the generic no-encoder ActionableError, after recording it', async () => {
    h.resolver.override = () => Promise.reject(new Error('boom'));
    const err = await caught(computeEmbeddings(['a']));
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.problem).toMatch(/^No local embedding encoder available after \d+ms — the Python sentence-transformers venv is absent and the in-process ONNX all-MiniLM-L6-v2 fallback failed to initialize$/);
    expect(err.location).toBe('aiBackends.computeEmbeddings');
    expect(err.nextSteps).toEqual([
      'Verify the baked ONNX model directory is present (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
      'Or install Python with sentence-transformers: pip install sentence-transformers',
    ]);
    const failed = recs().find((r) => r.message?.startsWith('Embedding computation failed after'));
    expect(failed?.message).toMatch(/^Embedding computation failed after \d+ms \(1 inputs\)$/);
    expect(failed).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'error', error: { name: 'Error', message: 'Error: boom' }, data: { inputCount: 1, chainMembers: ['onnx-batch'] } });
  });

  it('an ActionableError from the resolver is rethrown as it is', async () => {
    const original = new ActionableError({ goal: 'g', problem: 'p', location: 'l', nextSteps: ['n'] });
    h.resolver.override = () => Promise.reject(original);
    expect(await caught(computeEmbeddings(['a']))).toBe(original);
  });
});
