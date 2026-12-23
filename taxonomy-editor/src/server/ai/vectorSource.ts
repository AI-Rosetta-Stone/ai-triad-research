// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2941 (TL decision t/2941#4): the default topic's vector files (embeddings.json, entity_embeddings.json) come from the same store and ref as its taxonomy.
// Hosted, that is the data repository; the mounted share's copy is a fallback ONLY for a derived topic list (with an explicit SITE_TOPICS the mount may hold another
// topic's file). server.ts says which, and where the default topic keeps its taxonomy; unconfigured (desktop, tests) is the data root's `taxonomy/Origin`, no fallback.

import path from 'path';
import { readDataFile, readLargeDataFile, type LargeDataFile } from '../storage/readDataFile.js';
import { STORAGE_MODE } from '../config.js';

/** After a fallback to the share the repository is tried again at most this often; with nothing loaded, every EMBEDDINGS_LOAD_RETRY_MS. */
export const VECTOR_RETRY_MS = 10 * 60 * 1000;

let allowShareFallback = false;
let taxonomyDir: () => Promise<string> = async () => path.join('taxonomy', 'Origin');

export function configureVectorSource(opts: { allowShareFallback: boolean; taxonomyDir: () => Promise<string> }): void {
  allowShareFallback = opts.allowShareFallback;
  taxonomyDir = opts.taxonomyDir;
}

/** True when the vectors are read from the repository over the network, so a failed read is not repeated on every request (VECTOR_RETRY_MS). */
export const isRepoBackedSource = (): boolean => STORAGE_MODE === 'github-api';

export async function readVectorFile(name: 'embeddings.json' | 'entity_embeddings.json'): Promise<LargeDataFile> {
  const relPath = path.join(await taxonomyDir(), name);
  // filesystem mode IS the taxonomy's store: today's read (the same call readLargeDataFile makes there)
  if (STORAGE_MODE !== 'github-api') return { buf: await readDataFile(relPath, { largeFile: true }), source: 'repo' };
  return readLargeDataFile(relPath, { allowShareFallback });
}
