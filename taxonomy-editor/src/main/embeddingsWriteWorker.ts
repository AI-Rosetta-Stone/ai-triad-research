// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3709: the worker thread for one embeddings.json write or lookup (embeddingsWriteRunner.ts). It has no flight recorder:
// a failure goes back to the main process, which records it.

import { parentPort, workerData } from 'node:worker_threads';
import { readStoredVectors, writeEmbeddings, type EmbeddingsReadJob, type EmbeddingsWriteJob } from './embeddingsWrite.js';

try {
  const job = workerData as EmbeddingsWriteJob | EmbeddingsReadJob;
  parentPort?.postMessage({ ok: true, result: 'kind' in job ? readStoredVectors(job) : writeEmbeddings(job) });
} catch (err) {
  /* telemetry — silent by design */ // not silent: posted to the main process, which records it
  const e = err as Error & { code?: string };
  parentPort?.postMessage({ ok: false, error: { name: e.name, message: e.message, stack: e.stack, code: e.code } });
}
