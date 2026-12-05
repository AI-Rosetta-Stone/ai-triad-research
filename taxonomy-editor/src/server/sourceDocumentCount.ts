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
import { ActionableError } from '../../../lib/debate/errors.js';
import { getProjectRoot, loadDataConfig, resolveDataPath } from './config.js';
import { getBackend } from './storage/fileIO.js';
import { BASE_BRANCH_REF } from './storage/baseBranchRef.js';
import { log } from './logger.js';

export type SourceDocumentCount = { count: number } | { unavailable: true };

const CHUNKS_REL = path.join('docs', 'specs', 'source-identity-legacy-chunks.json');
const ORPHANS_REL = path.join('docs', 'specs', 'source-identity-accepted-orphans.json');
/** The GitHub Contents API lists at most 1000 entries per directory and does not say when it cut the list (SO, t/1217). For a backend that cannot report truncation (no listDirectoryDetailed), a listing this long may be short, so it is never published as a count. */
export const LISTING_CAP = 1000;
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
    throw new ActionableError({
      goal: 'Read the accepted-orphan list',
      problem: 'The file must be { accepted: [{ source_id: string, ... }] }.',
      location: 'sourceDocumentCount.ts: parseAcceptedOrphans',
      nextSteps: ['Check docs/specs/source-identity-accepted-orphans.json'],
    });
  }
  return new Set(list.map(e => (e as { source_id: string }).source_id));
}

function readJson(rel: string): unknown {
  return JSON.parse(fsSync.readFileSync(path.join(getProjectRoot(), rel), 'utf-8'));
}

const UNAVAILABLE_MSG = 'Source-document count unavailable (t/1217); Home shows no number';

/** The flight-recorder half of an "unavailable" answer; the caller logs the WARN itself (the log call stays literally in each catch, ADR-003). */
function recordUnavailable(reason: string, err?: unknown): { unavailable: true } {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'source-document-count', level: 'warn', message: `source-document count unavailable: ${reason}`,
    ...(err === undefined ? {} : { error: { name: (err as Error)?.name ?? 'Error', message: String((err as Error)?.message ?? err), stack: (err as Error)?.stack } }),
  });
  return { unavailable: true };
}

/** Count at call time. Reads the summaries listing and the two spec files. The listing asks for the base branch (BASE_BRANCH_REF), which is exact on the Contents API path; the in-memory repo-tree path ignores `ref` and merges the session overlay (see listDirectoryDetailed). */
export async function countSourceDocuments(): Promise<SourceDocumentCount> {
  let docIds: string[];
  let capGuard = true; // a backend that cannot report truncation keeps the length guard
  try {
    const summariesDir = resolveDataPath(loadDataConfig().summaries_dir);
    const backend = getBackend() as { listDirectoryDetailed?: (d: string, o?: { ref?: string }) => Promise<{ names: string[]; degraded: string | null }> } & ReturnType<typeof getBackend>;
    let entries: string[];
    if (typeof backend.listDirectoryDetailed === 'function') {
      // t/1220: the GitHub backend re-lists at the Contents API 1000-entry cap through the Git Trees API and says so (degraded)
      // when it cannot show a listing complete. A degraded listing is never published as a count; a complete one is trusted at any length.
      const listing = await backend.listDirectoryDetailed(summariesDir, { ref: BASE_BRANCH_REF });
      if (listing.degraded) {
        const reason = `the summaries listing is degraded (${listing.degraded})`;
        log.server.warn({ reason }, UNAVAILABLE_MSG);
        return recordUnavailable(reason);
      }
      entries = listing.names;
      capGuard = false;
    } else {
      entries = await backend.listDirectory(summariesDir, { ref: BASE_BRANCH_REF });
    }
    docIds = entries.filter(f => f.endsWith('.json')).map(f => f.slice(0, -'.json'.length));
  } catch (err) {
    const reason = 'the summaries folder could not be listed';
    log.server.warn({ reason, err: String((err as Error)?.message ?? err) }, UNAVAILABLE_MSG);
    return recordUnavailable(reason, err);
  }
  if (capGuard && docIds.length >= LISTING_CAP) {
    const reason = `the summaries listing has ${docIds.length} entries, at or over the ${LISTING_CAP}-entry directory-listing cap: it may be truncated`;
    log.server.warn({ reason }, UNAVAILABLE_MSG);
    return recordUnavailable(reason);
  }
  if (docIds.length === 0) {
    const reason = 'the summaries folder is missing or empty';
    log.server.warn({ reason }, UNAVAILABLE_MSG);
    return recordUnavailable(reason);
  }
  let chunks: LegacyChunkManifest;
  try { chunks = loadLegacyChunkManifest(readJson(CHUNKS_REL)); } catch (err) {
    const reason = 'the legacy-chunk manifest could not be read';
    log.server.warn({ reason, err: String((err as Error)?.message ?? err) }, UNAVAILABLE_MSG);
    return recordUnavailable(reason, err);
  }
  let orphans: Set<string>;
  try { orphans = parseAcceptedOrphans(readJson(ORPHANS_REL)); } catch (err) {
    const reason = 'the accepted-orphan list could not be read';
    log.server.warn({ reason, err: String((err as Error)?.message ?? err) }, UNAVAILABLE_MSG);
    return recordUnavailable(reason, err);
  }
  return { count: countBaseDocuments(docIds, chunks, orphans) };
}
