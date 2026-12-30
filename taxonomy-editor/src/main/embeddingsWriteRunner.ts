// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3709: runs one embeddings.json write, or lookup (t/3713), off the main thread. A worker per job, so the parsed
// 69 MB is freed when it ends and never goes stale. Electron loads it from inside app.asar (checked on Electron 45),
// so nothing needs unpacking.

import { Worker } from 'node:worker_threads';
import type { EmbeddingsReadJob, EmbeddingsWriteJob, EmbeddingsWriteResult } from './embeddingsWrite.js';
import type { EmbeddingNode } from '../../../lib/electron-shared/embeddingIO.js';

type Reply<T> =
  | { ok: true; result: T }
  | { ok: false; error: { name: string; message: string; stack?: string; code?: string } };

const SCRIPT = (): URL => new URL('./embeddingsWriteWorker.js', import.meta.url);

export function runEmbeddingsWrite(job: EmbeddingsWriteJob, script: URL = SCRIPT()): Promise<EmbeddingsWriteResult> {
  return run(job, script);
}

export function runEmbeddingsRead(job: EmbeddingsReadJob, script: URL = SCRIPT()): Promise<Record<string, EmbeddingNode> | null> {
  return run(job, script);
}

function run<T>(job: EmbeddingsWriteJob | EmbeddingsReadJob, script: URL): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(script, { workerData: job });
    worker.once('message', (reply: Reply<T>) => {
      if (reply.ok) resolve(reply.result);
      else reject(Object.assign(new Error(reply.error.message), { name: reply.error.name, stack: reply.error.stack, code: reply.error.code }));
    });
    worker.once('error', reject);
    // After a reply this rejects a settled promise, which does nothing.
    worker.once('exit', (code) => reject(new Error(`The embeddings worker stopped (exit ${code}) before answering`)));
  });
}
