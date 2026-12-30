// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3709: the read, merge and write of embeddings.json (about 69 MB), and the lookup of stored vectors (t/3713).
// Runs in embeddingsWriteWorker.ts, so it may not import Electron.

import fs from 'fs';
import path from 'path';
import { createDataFiles, type DataFiles } from './packDataFiles.js';
import { mergeFreshVectors, serializeEmbeddingsFile } from './embeddingsFormat.js';
import { renameSyncWithRetry } from '../../../lib/debate/persistence.js';
import { recordLockHolder } from '../../../lib/debate/lockHolder.js';
import { fileStamp, type EmbeddingNode, type EmbeddingsFile } from '../../../lib/electron-shared/embeddingIO.js';

/** fileIO.ts's budget for a rename while the file is held. */
const RENAME_RETRY_MS = 700;

export interface EmbeddingsWriteJob {
  /** The data root and whether it is a topic pack: what the safe path checks the file against (t/3217). */
  root: string;
  isPack: boolean;
  filePath: string;
  nodes: { id: string; pov: string }[];
  vectors: Record<string, number[]>;
  exclVectors: Record<string, number[]>;
}

export interface EmbeddingsWriteResult {
  /** Requested nodes whose stored vector is now current. */
  written: string[];
  changed: number;
  nodeCount: number;
  /** The file's stamp before the read and after the write. */
  before: string | null;
  after: string | null;
}

/** Older than any write in progress, ours or embed_taxonomy.py's. */
const STALE_TEMPORARY_MS = 10 * 60 * 1000;

/** A write stopped between the temporary file and the rename (a forced quit) leaves about 69 MB behind. */
function removeStaleTemporaries(files: DataFiles, filePath: string): void {
  const dir = path.dirname(filePath);
  const prefix = `${path.basename(filePath)}.`;
  for (const name of files.list(dir) ?? []) {
    // packFiles.ts temporaryName: <file>.<12 hex>.tmp
    if (!name.startsWith(prefix) || !/^[0-9a-f]{12}\.tmp$/.test(name.slice(prefix.length))) continue;
    const temporary = path.join(dir, name);
    const age = Date.now() - (fs.statSync(temporary, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > STALE_TEMPORARY_MS) files.remove(temporary);
  }
}

export function writeEmbeddings(job: EmbeddingsWriteJob): EmbeddingsWriteResult {
  const files = createDataFiles({ root: () => job.root, isPack: () => job.isPack });
  const before = fileStamp(job.filePath);
  let data: EmbeddingsFile;
  const stored = files.exists(job.filePath) ? files.read(job.filePath).toString('utf-8') : null; // a refused link throws here
  try {
    data = JSON.parse(stored ?? '') as EmbeddingsFile;
  } catch {
    /* telemetry — silent by design */
    data = { model: 'all-MiniLM-L6-v2', dimension: 384, node_count: 0, nodes: {} };
  }

  const { written, changed } = mergeFreshVectors(data, job.nodes, job.vectors, job.exclVectors);

  // Only persist when a vector actually changed: a total embed failure must not rewrite the file, and a prior
  // read-miss default structure would CLOBBER the existing embeddings.json with an empty one (t/2060).
  if (changed > 0) {
    removeStaleTemporaries(files, job.filePath);
    data.node_count = Object.keys(data.nodes).length;
    // The canonical writer's bytes (json.dumps indent=2 + newline, floats as Python prints them), t/1686.
    // Temp file then rename: quitting mid-write leaves the old file or the new one.
    files.write(job.filePath, serializeEmbeddingsFile(data),
      (from, to) => renameSyncWithRetry(from, to, undefined, RENAME_RETRY_MS, recordLockHolder));
  }

  return { written: [...written], changed, nodeCount: data.node_count, before, after: fileStamp(job.filePath) };
}

export interface EmbeddingsReadJob {
  kind: 'read';
  root: string;
  isPack: boolean;
  filePath: string;
  ids: string[];
}

/** The stored entries for those of `ids` the file has; null when there is no file. A refused link throws. */
export function readStoredVectors(job: EmbeddingsReadJob): Record<string, EmbeddingNode> | null {
  const files = createDataFiles({ root: () => job.root, isPack: () => job.isPack });
  if (!files.exists(job.filePath)) return null;
  const { nodes } = JSON.parse(files.read(job.filePath).toString('utf-8')) as EmbeddingsFile;
  // Own keys only, and fromEntries: an id such as '__proto__' must stay an ordinary entry (t/2782).
  return Object.fromEntries(job.ids.filter((id) => Object.hasOwn(nodes, id) && nodes[id]).map((id) => [id, nodes[id]]));
}
