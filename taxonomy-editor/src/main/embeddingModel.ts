// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3713: the desktop's local embedding model. It lives in one worker thread (lib/embeddings), so loading it and
// running it never block the main process, and there is one copy in memory. Callers bring their own fallbacks:
// an error from here means the model could not load or run, not that the worker was busy. No Electron import.

import { Worker } from 'node:worker_threads';
import {
  computeEmbeddingsOffThread,
  configureEmbeddingWorkerPool,
  getWorkerExecutionProvider,
  isWorkerPoolShedError,
  __setEmbeddingWorkerFactory,
  type EmbeddingWorkerData,
  type EmbeddingWorkerLike,
} from '../../../lib/embeddings/offThreadEmbedding.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

/** The first load and first run on a PC short of memory can pass the usual 8 s; a kill then would only repeat it. */
const FIRST_RESULT_TIMEOUT_MS = 60_000;
/** How much one request to the worker carries, so a query need not wait for a long batch to end. */
const BATCH_SIZE = 64;
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 5_000;
/** How long a worker that keeps refusing work (restarting) is waited for. */
const MAX_BUSY_WAIT_MS = 60_000;
/** How long a quit waits for the request in progress. */
const MAX_QUIT_WAIT_MS = 20_000;

let configured = false;
/** True after the model last failed, until it next succeeds. */
let failed = false;
let tail: Promise<unknown> = Promise.resolve();
/** The request the worker is on. */
let current: Promise<unknown> | null = null;
let quitting = false;

function configure(): void {
  if (configured) return;
  configured = true;
  __setEmbeddingWorkerFactory((): EmbeddingWorkerLike => {
    // Default threads: one thread is about 4x slower on a PC without a usable GPU (t/3713).
    const workerData: EmbeddingWorkerData = { onnxThreads: 'default' };
    return new Worker(new URL('../../../lib/embeddings/embeddingWorker.js', import.meta.url), { workerData }) as unknown as EmbeddingWorkerLike;
  });
  configureEmbeddingWorkerPool(1, { firstResultTimeoutMs: FIRST_RESULT_TIMEOUT_MS });
}

/**
 * One request. A refusal from a busy or restarting worker is waited out; any other failure is tried once more
 * (a crashed worker restarts), then thrown.
 */
async function ask(texts: string[], requester: string): Promise<number[][]> {
  configure();
  const started = Date.now();
  let delay = RETRY_FIRST_MS;
  let failures = 0;
  for (;;) {
    try {
      const vectors = await computeEmbeddingsOffThread(texts, { requester });
      failed = false;
      return vectors.map((v) => Array.from(v));
    } catch (err) {
      const giveUp = isWorkerPoolShedError(err) ? Date.now() - started >= MAX_BUSY_WAIT_MS : ++failures > 1;
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'embedding-model', level: 'warn',
        message: giveUp ? 'The local embedding model failed' : 'The local embedding model did not answer, trying again',
        data: { requester, texts: texts.length },
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      if (giveUp) {
        failed = true;
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    }
  }
}

/** Vectors for `texts`, in order. One request at a time reaches the worker, so its queue limits never apply. */
export async function embedWithLocalModel(texts: string[], requester: string): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    const turn = tail.then(() => {
      // Nothing starts once the app is quitting; an answer nobody reads is never given, so no fallback starts either.
      if (quitting) return new Promise<never>(() => {});
      const running = ask(batch, requester);
      current = running;
      return running.finally(() => { if (current === running) current = null; });
    });
    tail = turn.catch(() => undefined); // the caller gets the failure from `turn`
    vectors.push(...await turn);
  }
  return vectors;
}

export function localModelInfo(): { backend: string; execution_provider?: string } {
  const provider = getWorkerExecutionProvider();
  if (provider) return { backend: 'onnx', execution_provider: provider };
  return { backend: failed ? 'python' : 'unknown' };
}

/**
 * For quitting. Ending the process while the worker is loading the model ends it with an error (t/3713), so: false
 * when the worker is idle, otherwise true, and `done` is called when the request in progress ends.
 */
export function holdQuitForModel(done: () => void): boolean {
  const already = quitting;
  quitting = true;
  if (already || !current) return false;
  const limit = new Promise<void>((resolve) => setTimeout(() => {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'embedding-model', level: 'warn',
      message: `Quitting without waiting further: the model had not answered after ${MAX_QUIT_WAIT_MS / 1000} s`,
    });
    resolve();
  }, MAX_QUIT_WAIT_MS).unref());
  void Promise.race([current.then(() => undefined, () => undefined), limit]).then(done);
  return true;
}
