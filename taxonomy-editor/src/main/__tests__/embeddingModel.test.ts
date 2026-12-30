// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3713: the desktop's local model in its worker. The real lib/embeddings manager runs; only the thread is faked.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = 'ok' | 'fail' | 'crash';

const h = vi.hoisted(() => ({
  replies: [] as Reply[],
  workers: [] as { options: unknown }[],
  requests: [] as string[][],
  inFlight: 0,
  mostInFlight: 0,
}));

vi.mock('node:worker_threads', async (orig) => {
  const real = await orig<typeof import('node:worker_threads')>();
  const { EventEmitter } = await import('node:events');
  class FakeWorker extends EventEmitter {
    constructor(_script: URL, readonly options: unknown) { super(); h.workers.push(this); }
    postMessage({ id, texts }: { id: number; texts: string[] }): void {
      h.requests.push(texts);
      h.mostInFlight = Math.max(h.mostInFlight, ++h.inFlight);
      const reply = h.replies.shift() ?? 'ok';
      setImmediate(() => {
        h.inFlight--;
        if (reply === 'crash') { this.emit('error', new Error('made-up crash')); return; }
        if (reply === 'fail') { this.emit('message', { type: 'result', id, ok: false, error: 'no model' }); return; }
        // Each vector's first value is the text's number, to check the order.
        const packed = new Float32Array(texts.length * 2);
        texts.forEach((t, i) => { packed[i * 2] = Number(t); });
        this.emit('message', { type: 'result', id, ok: true, buffer: packed.buffer, count: texts.length, dim: 2, provider: 'dml' });
      });
    }
    terminate(): void {}
  }
  return { ...real, default: { ...real, Worker: FakeWorker }, Worker: FakeWorker };
});

let model: typeof import('../embeddingModel.js');

beforeEach(async () => {
  h.replies = []; h.workers = []; h.requests = []; h.inFlight = 0; h.mostInFlight = 0;
  vi.resetModules();
  model = await import('../embeddingModel.js');
});

const numbers = (count: number): string[] => Array.from({ length: count }, (_, i) => String(i));

describe('the desktop local model (t/3713)', () => {
  it('a burst of 40 requests all succeed, one at a time in one worker: none is refused', async () => {
    const results = await Promise.all(numbers(40).map((n) => model.embedWithLocalModel([n], 'test')));
    expect(results.map((r) => r[0][0])).toEqual(numbers(40).map(Number));
    expect(h.mostInFlight).toBe(1);
    expect(h.workers).toHaveLength(1);
  });

  it('a long batch goes in pieces, in order, and a query asked meanwhile does not wait for its end', async () => {
    const order: string[] = [];
    const batch = model.embedWithLocalModel(numbers(200), 'test').then((r) => { order.push('batch'); return r; });
    const query = model.embedWithLocalModel(['7'], 'test').then(() => order.push('query'));
    const [vectors] = await Promise.all([batch, query]);
    expect(vectors.map((v) => v[0])).toEqual(numbers(200).map(Number));
    expect(h.requests.map((r) => r.length)).toEqual([64, 1, 64, 64, 8]);
    expect(order).toEqual(['query', 'batch']);
  });

  it('asks the worker for default threads and reports its provider', async () => {
    expect(model.localModelInfo()).toEqual({ backend: 'unknown' });
    await model.embedWithLocalModel(['1'], 'test');
    expect(h.workers[0].options).toEqual({ workerData: { onnxThreads: 'default' } });
    expect(model.localModelInfo()).toEqual({ backend: 'onnx', execution_provider: 'dml' });
  });

  it('a worker that cannot load the model is tried twice, then the error reaches the caller', async () => {
    h.replies = ['fail', 'fail'];
    await expect(model.embedWithLocalModel(['1'], 'test')).rejects.toThrow('no model');
    expect(h.requests).toHaveLength(2);
    expect(model.localModelInfo()).toEqual({ backend: 'python' });
  });

  it('a crashed worker is restarted and the refusal while it restarts is waited out', async () => {
    h.replies = ['crash'];
    await expect(model.embedWithLocalModel(['3'], 'test')).resolves.toEqual([[3, 0]]);
    expect(h.workers).toHaveLength(2);
  });

  it('one failure does not stop the requests behind it', async () => {
    h.replies = ['fail', 'fail'];
    const first = model.embedWithLocalModel(['1'], 'test');
    const second = model.embedWithLocalModel(['2'], 'test');
    await expect(first).rejects.toThrow();
    await expect(second).resolves.toEqual([[2, 0]]);
  });

  it('a quit while the model is loading waits for that request, and starts no other', async () => {
    let done = false;
    const first = model.embedWithLocalModel(['1'], 'test');
    let second: unknown = 'no answer';
    void model.embedWithLocalModel(['2'], 'test').then((v) => { second = v; }, (e) => { second = e; });
    await Promise.resolve(); // the first request's turn
    expect(model.holdQuitForModel(() => { done = true; })).toBe(true);
    await first;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(true);
    expect(h.requests).toEqual([['1']]);
    expect(second).toBe('no answer');
    expect(model.holdQuitForModel(() => {})).toBe(false); // the quit that follows goes through
  });

  it('a quit with the worker idle is not held', async () => {
    await model.embedWithLocalModel(['1'], 'test');
    expect(model.holdQuitForModel(() => {})).toBe(false);
  });
});
