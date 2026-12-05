// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1100 (from t/1067): characterization of computeQueryEmbedding's order and its failure paths. The pilot's local-model
// refactor of this function passed the packet's 65-file test command while changing the ONNX recorder text and
// while the Python-failure flag reset, the fallback and the recorder level/text were all untested (Quality, t/1067#21).
// This file pins them on the ORIGINAL code: the order (cache, Python, worker, ONNX, ActionableError), what is cached,
// the exact recorder and log strings and levels, and that a Python failure disables Python for the next call.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  records: [] as Array<{ type?: string; level?: string; component?: string; message?: string }>,
  execCalls: [] as string[][],
  execImpl: { fn: (_args: string[], cb: (err: Error | null, out: string, errOut: string) => void) => cb(null, '[0.5,0.25]', '') },
  onnxCompute: vi.fn(),
  onnxWarmup: vi.fn(),
  worker: vi.fn(),
  shed: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>();
  return {
    ...real,
    execFile: (_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: string, errOut: string) => void) => {
      h.execCalls.push(args);
      h.execImpl.fn(args, cb);
      return { on: vi.fn(), kill: vi.fn() };
    },
  };
});
vi.mock('../../../../lib/embeddings/onnxEmbedding.js', () => ({
  tryWarmup: h.onnxWarmup,
  warmup: vi.fn(async () => true),
  computeEmbedding: h.onnxCompute,
  computeEmbeddings: vi.fn(async () => []),
}));
vi.mock('../../../../lib/embeddings/offThreadEmbedding.js', () => ({
  computeEmbeddingsOffThread: vi.fn(),
  isWorkerPoolShedError: h.shed,
  poolStats: () => ({ queued: 0 }),
}));
vi.mock('../ai/onnxSubBatches.js', async (orig) => {
  const real = await orig<typeof import('../ai/onnxSubBatches.js')>();
  return { ...real, embedViaWorker: h.worker };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as { message?: string }); } }),
  setGlobalRecorder: vi.fn(),
}));
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, api: { ...real.log.api, error: h.logError, warn: h.logWarn } } };
});

import { computeQueryEmbedding, _setPythonAvailableForTest } from '../ai/aiBackends.js';
import { ActionableError } from '../../../../lib/debate/errors.js';

let seq = 0;
const fresh = (): string => `query-${process.pid}-${++seq}`; // the query cache is keyed by text and has no reset seam

const PY_FAIL = 'Local Python embedding failed; falling back to in-process ONNX';
const ONNX_FAIL = 'In-process ONNX query embedding failed';
const WORKER_FAIL = 'query embedding via the worker failed';

beforeEach(() => {
  h.records.length = 0;
  h.execCalls.length = 0;
  h.execImpl.fn = (_a, cb) => cb(null, '[0.5,0.25]', '');
  h.onnxCompute.mockReset().mockResolvedValue([0.1, 0.2]);
  h.onnxWarmup.mockReset().mockResolvedValue(true);
  h.worker.mockReset().mockResolvedValue([[0.7, 0.8]]);
  h.shed.mockReset().mockReturnValue(false);
  h.logError.mockClear();
  h.logWarn.mockClear();
  _setPythonAvailableForTest(false);
  delete process.env.EMBEDDING_WORKER_OFFLOAD;
});
afterEach(() => { delete process.env.EMBEDDING_WORKER_OFFLOAD; });

describe('computeQueryEmbedding: the happy paths and the cache (t/1100)', () => {
  it('a cache hit returns the same vector and calls no backend', async () => {
    const q = fresh();
    expect(await computeQueryEmbedding(q)).toEqual([0.1, 0.2]); // ONNX (Python off, offload off)
    h.onnxCompute.mockClear(); h.onnxWarmup.mockClear();
    expect(await computeQueryEmbedding(q)).toEqual([0.1, 0.2]);
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(h.onnxWarmup).not.toHaveBeenCalled();
    expect(h.worker).not.toHaveBeenCalled();
  });

  it('Python available and fine: returns its vector, caches it, and does not touch ONNX', async () => {
    _setPythonAvailableForTest(true);
    const q = fresh();
    expect(await computeQueryEmbedding(q)).toEqual([0.5, 0.25]);
    expect(h.execCalls).toHaveLength(1);
    expect(h.execCalls[0].slice(-2)).toEqual(['encode', q]);
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(await computeQueryEmbedding(q)).toEqual([0.5, 0.25]);
    expect(h.execCalls).toHaveLength(1); // cached
  });

  it('offload on: the worker computes it, the result is cached, ONNX is never touched', async () => {
    process.env.EMBEDDING_WORKER_OFFLOAD = '1';
    const q = fresh();
    expect(await computeQueryEmbedding(q)).toEqual([0.7, 0.8]);
    expect(h.worker).toHaveBeenCalledWith([q], 'query');
    expect(h.onnxWarmup).not.toHaveBeenCalled();
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(await computeQueryEmbedding(q)).toEqual([0.7, 0.8]);
    expect(h.worker).toHaveBeenCalledTimes(1);
  });

  it('offload on: an empty worker result is returned as is and never falls back to ONNX (t/520#13)', async () => {
    process.env.EMBEDDING_WORKER_OFFLOAD = '1';
    h.worker.mockResolvedValue([]);
    expect(await computeQueryEmbedding(fresh())).toBeUndefined();
    expect(h.onnxWarmup).not.toHaveBeenCalled();
    expect(h.onnxCompute).not.toHaveBeenCalled();
  });
});

describe('computeQueryEmbedding: the Python failure path (t/1100)', () => {
  it('Python throws: a warn recorder with the exact text, then ONNX answers and is cached', async () => {
    _setPythonAvailableForTest(true);
    h.execImpl.fn = (_a, cb) => cb(new Error('spawn boom'), '', 'stderr text');
    const q = fresh();
    expect(await computeQueryEmbedding(q)).toEqual([0.1, 0.2]);
    const rec = h.records.find(r => r.message === PY_FAIL);
    expect(rec).toBeTruthy();
    expect(rec).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'warn' });
    expect(h.onnxCompute).toHaveBeenCalledTimes(1);
    expect(h.onnxCompute).toHaveBeenCalledWith(q);
    expect(await computeQueryEmbedding(q)).toEqual([0.1, 0.2]);
    expect(h.onnxCompute).toHaveBeenCalledTimes(1); // cached
  });

  it('after a Python failure Python is disabled: the next (different) query does not call it again', async () => {
    _setPythonAvailableForTest(true);
    h.execImpl.fn = (_a, cb) => cb(new Error('spawn boom'), '', '');
    await computeQueryEmbedding(fresh());
    expect(h.execCalls).toHaveLength(1);
    await computeQueryEmbedding(fresh());
    expect(h.execCalls).toHaveLength(1); // no second Python attempt
    expect(h.records.filter(r => r.message === PY_FAIL)).toHaveLength(1);
  });

  it('Python throws and offload is on: the worker, not ONNX, takes over', async () => {
    process.env.EMBEDDING_WORKER_OFFLOAD = '1';
    _setPythonAvailableForTest(true);
    h.execImpl.fn = (_a, cb) => cb(new Error('spawn boom'), '', '');
    expect(await computeQueryEmbedding(fresh())).toEqual([0.7, 0.8]);
    expect(h.records.some(r => r.message === PY_FAIL)).toBe(true);
    expect(h.onnxCompute).not.toHaveBeenCalled();
  });
});

describe('computeQueryEmbedding: the worker failure path (t/1100)', () => {
  beforeEach(() => { process.env.EMBEDDING_WORKER_OFFLOAD = '1'; });

  it('a worker failure logs the exact error line with requester query, rethrows the same error, and does not fall back to ONNX', async () => {
    const boom = new Error('worker down');
    h.worker.mockRejectedValue(boom);
    await expect(computeQueryEmbedding(fresh())).rejects.toBe(boom);
    expect(h.logError).toHaveBeenCalledTimes(1);
    const [fields, msg] = h.logError.mock.calls[0];
    expect(msg).toBe(WORKER_FAIL);
    expect(fields).toMatchObject({ component: 'api', subsystem: 'ai-backends', requester: 'query' });
    expect(String(fields.err)).toContain('worker down');
    expect(h.onnxWarmup).not.toHaveBeenCalled();
    expect(h.onnxCompute).not.toHaveBeenCalled();
  });

  it('a worker-pool shed also logs the shed WARN before the error line, then rethrows', async () => {
    const boom = new Error('queue full');
    h.worker.mockRejectedValue(boom);
    h.shed.mockReturnValue(true);
    await expect(computeQueryEmbedding(fresh())).rejects.toBe(boom);
    const warnIdx = h.logWarn.mock.calls.findIndex(c => c[1] === 'embeddings worker-pool shed');
    expect(warnIdx).toBeGreaterThanOrEqual(0);
    expect(h.logWarn.mock.calls[warnIdx][0]).toMatchObject({ requester: 'query', inputCount: 1 });
    expect(h.logError).toHaveBeenCalledTimes(1);
  });

  it('a failed worker result is not cached: the next call asks the worker again', async () => {
    const q = fresh();
    h.worker.mockRejectedValueOnce(new Error('once'));
    await expect(computeQueryEmbedding(q)).rejects.toThrow('once');
    expect(await computeQueryEmbedding(q)).toEqual([0.7, 0.8]);
    expect(h.worker).toHaveBeenCalledTimes(2);
  });
});

describe('computeQueryEmbedding: the ONNX failure path and the final error (t/1100)', () => {
  it('ONNX throws: an error-level recorder with the exact text, then the ActionableError, nothing cached', async () => {
    h.onnxCompute.mockRejectedValue(new Error('onnx session broke'));
    const q = fresh();
    const err = await computeQueryEmbedding(q).catch(e => e);
    expect(err).toBeInstanceOf(ActionableError);
    const rec = h.records.find(r => r.message === ONNX_FAIL);
    expect(rec).toBeTruthy();
    expect(rec).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'error' });
    // not cached: a later success is computed afresh
    h.onnxCompute.mockResolvedValue([0.3, 0.4]);
    expect(await computeQueryEmbedding(q)).toEqual([0.3, 0.4]);
  });

  it('ONNX cannot warm up: the ActionableError with its goal, location and next steps, and no recorder line', async () => {
    h.onnxWarmup.mockResolvedValue(false);
    const err = await computeQueryEmbedding(fresh()).catch(e => e) as ActionableError;
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal ?? (err as unknown as { goal?: string }).goal).toBe('Compute query embedding');
    const e = err as unknown as { location?: string; problem?: string; nextSteps?: string[] };
    expect(e.location).toBe('aiBackends.computeQueryEmbedding');
    expect(e.problem).toContain('No local embedding encoder available');
    expect(e.nextSteps).toHaveLength(2);
    expect(h.onnxCompute).not.toHaveBeenCalled();
    expect(h.records.some(r => r.message === ONNX_FAIL)).toBe(false);
  });

  it('the final ActionableError is the same for a failed ONNX call and an unavailable ONNX', async () => {
    h.onnxWarmup.mockResolvedValue(false);
    const unavailable = await computeQueryEmbedding(fresh()).catch(e => e) as ActionableError;
    h.onnxWarmup.mockResolvedValue(true);
    h.onnxCompute.mockRejectedValue(new Error('x'));
    const failed = await computeQueryEmbedding(fresh()).catch(e => e) as ActionableError;
    expect(failed.message).toBe(unavailable.message);
  });
});
