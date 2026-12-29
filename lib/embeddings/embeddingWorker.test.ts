// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

// t/3714: the worker entry's thread pin (the server's default) and the desktop's opt-out.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const threads = vi.hoisted(() => ({
  data: null as unknown,
  port: { listener: null as ((m: unknown) => void) | null, posted: [] as Record<string, unknown>[] },
}));
vi.mock('node:worker_threads', () => {
  const mocked = {
    parentPort: {
      on: (_e: string, cb: (m: unknown) => void) => { threads.port.listener = cb; },
      postMessage: (m: Record<string, unknown>) => { threads.port.posted.push(m); },
    },
    get workerData() { return threads.data; },
  };
  return { parentPort: mocked.parentPort, get workerData() { return threads.data; }, default: mocked }; // no spread: it would freeze the getter
});
const setSessionThreadOptions = vi.hoisted(() => vi.fn());
vi.mock('./onnxEmbedding.js', () => ({
  setSessionThreadOptions,
  computeEmbeddings: async () => [new Float32Array([1, 2])],
  getExecutionProvider: () => 'dml',
  EMBEDDING_DIM: 2,
}));

/** Load the entry as a fresh worker would, with this workerData. */
async function start(data: unknown): Promise<void> {
  vi.resetModules();
  threads.data = data;
  await import('./embeddingWorker.js');
}

beforeEach(() => { setSessionThreadOptions.mockClear(); threads.port.posted = []; });

describe('embeddingWorker', () => {
  it.each([null, {}])('pins ONNX to one op thread when workerData is %j (the server)', async (data) => {
    await start(data);
    expect(setSessionThreadOptions).toHaveBeenCalledWith({ intraOpNumThreads: 1, interOpNumThreads: 1 });
  });

  it("leaves ONNX its default threads when asked", async () => {
    await start({ onnxThreads: 'default' });
    expect(setSessionThreadOptions).not.toHaveBeenCalled();
  });

  it('sends the execution provider with each result', async () => {
    await start(null);
    threads.port.listener?.({ id: 7, texts: ['a'] });
    await vi.waitFor(() => expect(threads.port.posted).toHaveLength(1));
    expect(threads.port.posted[0]).toMatchObject({ type: 'result', id: 7, ok: true, provider: 'dml' });
  });
});
