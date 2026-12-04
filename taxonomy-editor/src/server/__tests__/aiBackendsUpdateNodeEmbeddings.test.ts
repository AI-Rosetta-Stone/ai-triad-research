// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1124 (pilot, packets 7c6525b86fa9 updateNodeEmbeddings + fac229bb6535 encodeBatch, its inner closure): characterization of
// updateNodeEmbeddings on the ORIGINAL code, before the refactor. fallbackWarnLogging.test.ts pins two of its warnings; this
// file pins the rest: the encoder order (Python, worker, in-process ONNX), the recorded events and thrown ActionableErrors on
// each failure, the exclusion vectors, the merge into the existing embeddings file, and the write. The Python subprocess,
// the ONNX module, the worker, the data-file read and fs.writeFileSync are mocked; nothing touches disk.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import { ActionableError } from '../../../../lib/debate/errors.js';

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  apiWarn: vi.fn(),
  onnxCompute: vi.fn(),
  warmup: vi.fn(),
  worker: vi.fn(),
  readData: vi.fn(),
  offload: false,
  execCalls: [] as Array<{ args: string[]; opts: Record<string, unknown>; stdin: string[] }>,
  pyImpl: { fn: (cb: (err: Error | null, out: string, errOut: string) => void) => cb(null, '{}', '') },
  subBatchCalls: [] as unknown[][],
}));

vi.mock('../logger.js', () => ({
  log: {
    api: { info: vi.fn(), warn: h.apiWarn, error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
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
vi.mock('../ai/onnxSubBatches.js', async (orig) => {
  const real = await orig<typeof import('../ai/onnxSubBatches.js')>();
  return {
    ...real,
    embedViaWorker: h.worker,
    computeInSubBatches: (...a: Parameters<typeof real.computeInSubBatches>) => { h.subBatchCalls.push(a as unknown[]); return real.computeInSubBatches(...a); },
  };
});
vi.mock('../storage/readDataFile.js', () => ({ readDataFile: h.readData }));
vi.mock('../config.js', async (importActual) => {
  const actual = await importActual<typeof import('../config.js')>();
  return { ...actual, isEmbeddingWorkerOffloadEnabled: () => h.offload };
});

import { updateNodeEmbeddings, _setPythonAvailableForTest, _resetPythonAvailableForTest, _resetEmbeddingsCacheForTest } from '../ai/aiBackends.js';
import { ONNX_MISS_BATCH } from '../ai/onnxSubBatches.js';

type Rec = { type?: string; component?: string; level?: string; message?: string; data?: Record<string, unknown>; error?: { name?: string; message?: string; stack?: string } };
type Shaped = { goal?: string; problem?: string; location?: string; nextSteps?: string[]; innerError?: unknown };
const recs = (): Rec[] => h.records as Rec[];
const vec = (x: number): number[] => new Array(384).fill(x);
const EMPTY_FILE = Buffer.from(JSON.stringify({ model: 'all-MiniLM-L6-v2', dimension: 384, node_count: 0, nodes: {} }));
let writeSpy: ReturnType<typeof vi.spyOn>;

const caught = async (p: Promise<unknown>): Promise<ActionableError & Shaped> => {
  try { await p; } catch (e) { return e as ActionableError & Shaped; }
  throw new Error('expected a rejection');
};
const written = (): { path: string; text: string; enc: unknown; data: { model: string; dimension: number; node_count: number; nodes: Record<string, { pov: string; vector: number[]; exclusion_vector: number[] | null }> } } => {
  const [p, text, enc] = writeSpy.mock.calls[0] as [string, string, unknown];
  return { path: p, text, enc, data: JSON.parse(text) };
};

beforeEach(() => {
  h.records.length = 0;
  h.execCalls.length = 0;
  h.subBatchCalls.length = 0;
  h.apiWarn.mockReset();
  h.onnxCompute.mockReset();
  h.warmup.mockReset();
  h.worker.mockReset();
  h.readData.mockReset();
  h.offload = false;
  h.pyImpl.fn = (cb) => cb(null, '{}', '');
  h.onnxCompute.mockImplementation(async (t: string[]) => t.map((_, i) => vec(0.1 + i / 100)));
  h.warmup.mockResolvedValue(true);
  h.readData.mockResolvedValue(EMPTY_FILE);
  writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);
  _setPythonAvailableForTest(false);
  _resetEmbeddingsCacheForTest();
});
afterEach(() => { vi.restoreAllMocks(); _resetPythonAvailableForTest(); });

const NODE = { id: 'acc-x-1', text: 'hello', pov: 'acc' };

describe('updateNodeEmbeddings: nothing to do (t/1124)', () => {
  it('an empty list returns without reading, encoding or writing', async () => {
    await updateNodeEmbeddings([]);
    expect(h.readData).not.toHaveBeenCalled();
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(h.execCalls).toHaveLength(0);
    expect(writeSpy).not.toHaveBeenCalled();
  });
});

describe('updateNodeEmbeddings: the encoder order (t/1124)', () => {
  it('Python first: batch-encode with a 120 s timeout, ids and texts on stdin, its vectors stored, ONNX untouched', async () => {
    _setPythonAvailableForTest(true);
    h.pyImpl.fn = (cb) => cb(null, JSON.stringify({ 'acc-x-1': vec(0.5), 'saf-y-2': vec(0.6) }), '');
    await updateNodeEmbeddings([NODE, { id: 'saf-y-2', text: 'world', pov: 'saf' }]);
    expect(h.execCalls).toHaveLength(1);
    expect(h.execCalls[0].args[1]).toBe('batch-encode');
    expect(h.execCalls[0].opts).toEqual({ timeout: 120_000, maxBuffer: 50 * 1024 * 1024, windowsHide: true });
    expect(h.execCalls[0].stdin).toEqual([JSON.stringify([{ id: 'acc-x-1', text: 'hello' }, { id: 'saf-y-2', text: 'world' }])]);
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(written().data.nodes['acc-x-1'].vector[0]).toBe(0.5);
    expect(written().data.nodes['saf-y-2'].vector[0]).toBe(0.6);
  });

  it('a Python failure records one warn, falls back to ONNX, and marks Python unavailable for the next call', async () => {
    _setPythonAvailableForTest(true);
    h.pyImpl.fn = (cb) => cb(new Error('boom'), '', 'py stderr');
    await updateNodeEmbeddings([NODE]);
    const rec = recs().find(r => r.message === 'Local Python batch embedding failed; falling back to in-process ONNX')!;
    expect(rec).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'warn', error: { name: 'Error' } });
    expect(String(rec.error!.message)).toContain('Python batch-encode failed: boom');
    expect(typeof rec.error!.stack).toBe('string');
    expect(h.onnxCompute).toHaveBeenCalledTimes(1);
    expect(written().data.nodes['acc-x-1'].vector[0]).toBe(0.1);
    h.execCalls.length = 0;
    writeSpy.mockClear();
    await updateNodeEmbeddings([NODE]);
    expect(h.execCalls).toHaveLength(0); // _pythonAvailable is now false
  });

  it('with offload on and no Python, the worker encodes (requester update-node-embeddings), not ONNX', async () => {
    h.offload = true;
    h.worker.mockResolvedValue([vec(0.7)]);
    await updateNodeEmbeddings([NODE]);
    expect(h.worker).toHaveBeenCalledWith(['hello'], 'update-node-embeddings');
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(h.warmup).not.toHaveBeenCalled();
    expect(written().data.nodes['acc-x-1'].vector[0]).toBe(0.7);
  });

  it('with offload on and Python failing, the worker still takes over', async () => {
    _setPythonAvailableForTest(true);
    h.pyImpl.fn = (cb) => cb(new Error('boom'), '', '');
    h.offload = true;
    h.worker.mockResolvedValue([vec(0.8)]);
    await updateNodeEmbeddings([NODE]);
    expect(h.worker).toHaveBeenCalledTimes(1);
    expect(written().data.nodes['acc-x-1'].vector[0]).toBe(0.8);
  });

  it('with offload off, ONNX runs in sub-batches of ONNX_MISS_BATCH for the update-node-embeddings requester', async () => {
    await updateNodeEmbeddings([NODE]);
    expect(h.worker).not.toHaveBeenCalled();
    expect(h.warmup).toHaveBeenCalledTimes(1);
    expect(h.subBatchCalls).toHaveLength(1);
    expect(h.subBatchCalls[0][0]).toEqual(['hello']);
    expect(h.subBatchCalls[0][1]).toBe(ONNX_MISS_BATCH);
    expect(h.subBatchCalls[0][2]).toBe('update-node-embeddings');
    expect(h.onnxCompute).toHaveBeenCalledWith(['hello']);
  });

  it('a worker failure surfaces its own ActionableError', async () => {
    h.offload = true;
    h.worker.mockRejectedValue(new Error('worker down'));
    const err = await caught(updateNodeEmbeddings([NODE]));
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Update node embeddings');
    expect(err.problem).toBe('The ONNX embedding worker failed while embedding a node batch');
    expect(writeSpy).not.toHaveBeenCalled();
  });
});

describe('updateNodeEmbeddings: ONNX failures (t/1124)', () => {
  it('no encoder at all (warmup fails): an ActionableError with the exact guidance, nothing written', async () => {
    h.warmup.mockResolvedValue(false);
    const err = await caught(updateNodeEmbeddings([NODE]));
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Update node embeddings');
    expect(err.problem).toBe('No local embedding encoder available — the Python sentence-transformers venv is absent and the in-process ONNX all-MiniLM-L6-v2 fallback failed to initialize');
    expect(err.location).toBe('aiBackends.updateNodeEmbeddings');
    expect(err.nextSteps).toEqual([
      'Verify the baked ONNX model directory is present (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
      'Or install Python with sentence-transformers: pip install sentence-transformers',
    ]);
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it('an ONNX compute failure records one error then throws an ActionableError with the exact guidance', async () => {
    h.onnxCompute.mockRejectedValue(new Error('onnx exploded'));
    const err = await caught(updateNodeEmbeddings([NODE]));
    const rec = recs().find(r => r.message === 'In-process ONNX batch embedding failed')!;
    expect(rec).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'error', error: { name: 'Error' } });
    expect(String(rec.error!.message)).toContain('onnx exploded');
    expect(typeof rec.error!.stack).toBe('string');
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Update node embeddings');
    expect(err.problem).toBe('The in-process ONNX all-MiniLM-L6-v2 encoder failed while embedding a node batch');
    expect(err.location).toBe('aiBackends.updateNodeEmbeddings');
    expect(err.nextSteps).toEqual([
      'Verify the baked ONNX model directory is intact (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
      'Or install Python with sentence-transformers: pip install sentence-transformers',
    ]);
    expect(writeSpy).not.toHaveBeenCalled();
  });
});

describe('updateNodeEmbeddings: exclusion vectors and the merge (t/1124)', () => {
  it('encodes the exclusion texts in a second batch, only for nodes that have one; others get a null exclusion_vector', async () => {
    h.onnxCompute.mockImplementation(async (t: string[]) => t.map(x => vec(x === 'excl-b' ? 0.9 : x.length / 100)));
    await updateNodeEmbeddings([
      { id: 'a', text: 'aa', pov: 'acc', exclusionText: '' },
      { id: 'b', text: 'bbb', pov: 'saf', exclusionText: 'excl-b' },
      { id: 'c', text: 'c', pov: 'skp' },
    ]);
    // computeInSubBatches may split a batch; the order and the two-batch grouping are what matter.
    expect(h.subBatchCalls.map(c => c[0])).toEqual([['aa', 'bbb', 'c'], ['excl-b']]);
    const { nodes } = written().data;
    expect(nodes.a).toEqual({ pov: 'acc', vector: vec(0.02), exclusion_vector: null });
    expect(nodes.b).toEqual({ pov: 'saf', vector: vec(0.03), exclusion_vector: vec(0.9) });
    expect(nodes.c).toEqual({ pov: 'skp', vector: vec(0.01), exclusion_vector: null });
  });

  it('no node has an exclusion text: one encode only', async () => {
    await updateNodeEmbeddings([NODE]);
    expect(h.subBatchCalls).toHaveLength(1);
  });

  it('reads the existing file as a large file and merges: other nodes kept, same id replaced, node_count recomputed', async () => {
    h.readData.mockResolvedValue(Buffer.from(JSON.stringify({
      model: 'm-old', dimension: 384, node_count: 2,
      nodes: { keep: { pov: 'cc', vector: vec(0.4), exclusion_vector: null }, 'acc-x-1': { pov: 'old', vector: vec(0.3), exclusion_vector: null } },
    })));
    await updateNodeEmbeddings([NODE]);
    const [relPath, opts] = h.readData.mock.calls[0];
    expect(String(relPath).replace(/\\/g, '/')).toBe('taxonomy/Origin/embeddings.json');
    expect(opts).toEqual({ largeFile: true });
    const { data } = written();
    expect(data.model).toBe('m-old');
    expect(data.node_count).toBe(2);
    expect(Object.keys(data.nodes).sort()).toEqual(['acc-x-1', 'keep']);
    expect(data.nodes.keep.vector[0]).toBe(0.4);
    expect(data.nodes['acc-x-1'].pov).toBe('acc');
  });

  it('a node the encoder returned no vector for is skipped', async () => {
    h.onnxCompute.mockImplementation(async () => [vec(0.1), undefined]);
    await updateNodeEmbeddings([NODE, { id: 'saf-y-2', text: 'world', pov: 'saf' }]);
    expect(Object.keys(written().data.nodes)).toEqual(['acc-x-1']);
    expect(written().data.node_count).toBe(1);
  });

  it('writes pretty JSON (2 spaces), utf-8, to taxonomy/Origin/embeddings.json', async () => {
    await updateNodeEmbeddings([NODE]);
    const w = written();
    expect(w.path.replace(/\\/g, '/')).toMatch(/taxonomy\/Origin\/embeddings\.json$/);
    expect(w.enc).toBe('utf-8');
    expect(w.text).toBe(JSON.stringify(w.data, null, 2));
  });
});

describe('updateNodeEmbeddings: an unreadable file (t/1124)', () => {
  const UNREADABLE = 'updateNodeEmbeddings: embeddings file unreadable — continuing with an EMPTY baseline (other nodes’ stored embeddings are discarded this write; they re-populate on the next full embed)';

  it('records one warn and a Pino warn with the exact text, then starts from an empty baseline', async () => {
    h.readData.mockRejectedValue(new Error('ENOENT: gone'));
    await updateNodeEmbeddings([NODE]);
    const rec = recs().find(r => r.message === UNREADABLE)!;
    expect(rec).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'warn', error: { name: 'Error' }, data: { path: expect.stringContaining('embeddings.json') } });
    expect(String(rec.error!.message)).toContain('ENOENT: gone');
    expect(typeof rec.error!.stack).toBe('string');
    expect(h.apiWarn).toHaveBeenCalledTimes(1);
    expect(h.apiWarn.mock.calls[0][0]).toMatchObject({ err: 'ENOENT: gone', path: expect.stringContaining('embeddings.json') });
    expect(h.apiWarn.mock.calls[0][1]).toBe(UNREADABLE);
    const { data } = written();
    expect(data.model).toBe('all-MiniLM-L6-v2');
    expect(data.dimension).toBe(384);
    expect(Object.keys(data.nodes)).toEqual(['acc-x-1']);
  });

  it('unparsable JSON in the file takes the same path', async () => {
    h.readData.mockResolvedValue(Buffer.from('not json'));
    await updateNodeEmbeddings([NODE]);
    expect(recs().some(r => r.message === UNREADABLE)).toBe(true);
    expect(written().data.dimension).toBe(384);
  });

  it('a readable file records no unreadable warning', async () => {
    await updateNodeEmbeddings([NODE]);
    expect(recs().some(r => r.message === UNREADABLE)).toBe(false);
    expect(h.apiWarn).not.toHaveBeenCalled();
  });
});

describe('updateNodeEmbeddings: a failed write (t/1124)', () => {
  it('records an error with the node count and path, then throws an ActionableError chaining the raw error', async () => {
    const raw = new Error('ENOSPC: disk full');
    writeSpy.mockImplementation(() => { throw raw; });
    const err = await caught(updateNodeEmbeddings([NODE]));
    const rec = recs().find(r => String(r.message).startsWith('Failed to write embeddings.json'))!;
    expect(rec).toMatchObject({
      type: 'system.error', component: 'ai-backends', level: 'error',
      message: 'Failed to write embeddings.json (1 nodes)',
      error: { name: 'Error' },
      data: { path: expect.stringContaining('embeddings.json'), nodeCount: 1 },
    });
    expect(String(rec.error!.message)).toContain('ENOSPC: disk full');
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Persist updated node embeddings');
    expect(err.problem).toBe('Writing embeddings.json failed — likely a full disk, read-only mount, or permission denial on the data root');
    expect(err.location).toBe('aiBackends.updateNodeEmbeddings');
    expect(err.nextSteps).toHaveLength(3);
    expect(err.nextSteps![0]).toBe('Check the data-root disk for a full or read-only condition (ENOSPC / EROFS / EACCES)');
    expect(err.nextSteps![1]).toMatch(/^Verify the process can write to .*embeddings\.json and its parent directory$/);
    expect(err.nextSteps![2]).toBe('Re-run the embedding update once the disk/mount condition is resolved');
    expect(err.innerError).toBe(raw);
  });
});
