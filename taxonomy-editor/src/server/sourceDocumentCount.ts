// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1217 (Home "N source documents", t/1192): the number of distinct BASE source documents that have a stored summary.
 *
 *   - every summaries/<doc_id>.json is one candidate;
 *   - a doc_id that is a key of the legacy-chunk manifest (docs/specs/source-identity-legacy-chunks.json, spec 6.2)
 *     counts toward its base, not on its own;
 *   - a doc_id on the accepted-orphan list (docs/specs/source-identity-accepted-orphans.json) is not counted;
 *   - both files are read at count time: no hard-coded list here.
 *
 * Never a wrong number: when the summaries folder is missing or empty, or either file cannot be read, the answer is
 * `{ unavailable: true }` (the hosted data volume may hold no summaries/ at all, t/1072), never `{ count: 0 }`.
 */

import fsSync from 'fs';
import path from 'path';
import { loadLegacyChunkManifest, type LegacyChunkManifest } from '../../../lib/sourceIndex/evidenceUnion.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { getProjectRoot, loadDataConfig, resolveDataPath } from './config.js';
import { getBackend } from './storage/fileIO.js';
import { BASE_BRANCH_REF } from './storage/baseBranchRef.js';
import { log } from './logger.js';

export type SourceDocumentCount = { count: number } | { unavailable: true };

const CHUNKS_REL = path.join('docs', 'specs', 'source-identity-legacy-chunks.json');
const ORPHANS_REL = path.join('docs', 'specs', 'source-identity-accepted-orphans.json');
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Pure: how many distinct base documents the summary doc ids make. */
export function countBaseDocuments(
  docIds: readonly string[], chunks: LegacyChunkManifest, acceptedOrphans: ReadonlySet<string>,
): number {
  const bases = new Set<string>();
  for (const id of docIds) {
    if (acceptedOrphans.has(id)) continue;
    bases.add(has(chunks, id) ? chunks[id] : id);
  }
  return bases.size;
}

/** The accepted-orphan source ids from the file's JSON; throws on a wrong shape. */
export function parseAcceptedOrphans(json: unknown): Set<string> {
  const list = (json as { accepted?: unknown } | null)?.accepted;
  if (!Array.isArray(list) || !list.every(e => typeof (e as { source_id?: unknown })?.source_id === 'string' && (e as { source_id: string }).source_id.length > 0)) {
    throw new Error('accepted-orphans file must be { accepted: [{ source_id: string, ... }] }');
  }
  return new Set(list.map(e => (e as { source_id: string }).source_id));
}

function readJson(rel: string): unknown {
  return JSON.parse(fsSync.readFileSync(path.join(getProjectRoot(), rel), 'utf-8'));
}

function unavailable(reason: string, err?: unknown): { unavailable: true } {
  log.server.warn({ reason, err: err === undefined ? undefined : String((err as Error)?.message ?? err) },
    'Source-document count unavailable (t/1217); Home shows no number');
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'source-document-count', level: 'warn', message: `source-document count unavailable: ${reason}`,
    ...(err === undefined ? {} : { error: { name: (err as Error)?.name ?? 'Error', message: String((err as Error)?.message ?? err), stack: (err as Error)?.stack } }),
  });
  return { unavailable: true };
}

/** Count at call time. Reads the summaries listing (pinned to the base branch, like the node-source index) and the two spec files. */
export async function countSourceDocuments(): Promise<SourceDocumentCount> {
  let docIds: string[];
  try {
    const summariesDir = resolveDataPath(loadDataConfig().summaries_dir);
    const entries = await getBackend().listDirectory(summariesDir, { ref: BASE_BRANCH_REF });
    docIds = entries.filter(f => f.endsWith('.json')).map(f => f.slice(0, -'.json'.length));
  } catch (err) {
    return unavailable('the summaries folder could not be listed', err);
  }
  if (docIds.length === 0) return unavailable('the summaries folder is missing or empty');
  let chunks: LegacyChunkManifest;
  try { chunks = loadLegacyChunkManifest(readJson(CHUNKS_REL)); } catch (err) { return unavailable('the legacy-chunk manifest could not be read', err); }
  let orphans: Set<string>;
  try { orphans = parseAcceptedOrphans(readJson(ORPHANS_REL)); } catch (err) { return unavailable('the accepted-orphan list could not be read', err); }
  return { count: countBaseDocuments(docIds, chunks, orphans) };
}
