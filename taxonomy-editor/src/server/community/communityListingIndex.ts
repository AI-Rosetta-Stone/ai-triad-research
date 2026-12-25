// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import type { CommunityStoreScope } from './communityTopicStore.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { keylessFallbackCount, warnIndexNotPersisted } from './submitterPseudonym.js';


// ── Listing index (t/726) ──
//
// Community chats/debates are append-only shared data on `main`. Listing them by
// reading every file (1 listDirectory + N readFile) cost ~51 GitHub API calls /
// 10-15s for 50 items on a cold cache. Instead each directory keeps a sibling
// `_index.json` holding the lean metadata each listing returns; reads serve from
// it (1 read) and a count-based staleness check — listDirectory() uses the
// in-memory repoTree, so it costs 0 API calls — triggers a rebuild when the file
// count drifts. The index is a cache only: a missing/stale index always falls
// back to a full scan, so it can never serve data the directory doesn't have.
//
// This mirrors listDebateSessionsMeta() in fileIO.ts. Submissions are
// intentionally NOT indexed here: their records are mutable (status flips on
// approve/reject) under a split-ref write model (submit → main, approve/reject →
// session branch), so a count-based index would serve stale statuses. They keep
// per-file reads until the write flow is unified or moved to blob storage (t/695).

export const COMMUNITY_INDEX_FILE = '_index.json';

// Bump when toEntry shape changes so stale caches are replaced on next list.
export const CHAT_INDEX_VERSION = 'chat-v6'; // v6: pover by the topic's camps (t/3362); v5: short_title, title_provenance, title_model (t/2539); v2: added model (t/2779); v3: added pover (t/4721); v4: pseudonym display (t/693)
export const DEBATE_INDEX_VERSION = 'debate-v5'; // v5: camps by the topic's camps (t/3362); v2: added model + turn_count (t/2362/t/2384); v3: pseudonym display (t/693); v4: camps (t/1313)
export const OPED_INDEX_VERSION = 'oped-v5'; // v5: short_title, title_provenance, title_model, headline (t/2546); v2: added outlet (t/2993); v3: added tag (t/3991); v4: pseudonym display (t/693)
export const INQUIRY_INDEX_VERSION = 'inquiry-v2'; // t/3621; v2: pseudonym display (t/693)

interface ListingIndexSpec<T> {
  /** t/2176: the topic's collection (backend, directory and file names); the default topic is today's. */
  scope: CommunityStoreScope;
  prefix: string;
  toEntry: (parsed: any) => T;
  malformedMessage: string;
  version: string;
}

interface ListingIndex<T> {
  version: string;
  entries: T[];
}

/** Direct-child item files in `dir` matching `prefix` (excludes `_index.json`). */
async function listIndexedFiles(scope: CommunityStoreScope, prefix: string): Promise<string[]> {
  return (await scope.backend.listDirectory(scope.dir))
    .filter(f => f.startsWith(prefix) && f.endsWith('.json') && !f.endsWith('-glossary.json') && !f.endsWith('-diagnostics.json')); // t/1534: the admin glossary file sits beside the item files and is not an item; a bulk copy, export or mirror of this folder must skip it too (Security t/2161#26, debateItemFile.ts)
}

/** Full scan: read every item file, build the lean index, persist it (best-effort). */
async function rebuildListingIndex<T>(spec: ListingIndexSpec<T>): Promise<T[]> {
  const backend = spec.scope.backend;
  const files = await listIndexedFiles(spec.scope, spec.prefix);
  const entries: T[] = [];
  const fallbacksBefore = keylessFallbackCount();
  for (const f of files) {
    try {
      const raw = await backend.readFile(spec.scope.file(f));
      if (raw === null) continue;
      entries.push(spec.toEntry(JSON.parse(raw)));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'community',
        level: 'warn',
        message: spec.malformedMessage,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      /* skip malformed */
    }
  }
  // A build that had to show the fixed word because no pseudonym key was loaded must not be cached: the cached
  // copy would keep the fixed word after the key loads. Not persisting means the next read rebuilds (t/693#29).
  if (keylessFallbackCount() !== fallbacksBefore) { warnIndexNotPersisted(spec.scope.dir); return entries; }
  // Best-effort: a read-only context (or exhausted API) just keeps full-scanning.
  const index: ListingIndex<T> = { version: spec.version, entries };
  await backend.writeFile(
    spec.scope.file(COMMUNITY_INDEX_FILE),
    JSON.stringify(index, null, 2),
  ).catch((err) => { log.server.warn({ err }, 'Community listing index write failed (best-effort)'); });
  return entries;
}

/**
 * Serve a community listing from its `_index.json`, rebuilding when the index is
 * absent (cold start), its version doesn't match the current toEntry schema, or its
 * entry count no longer matches the directory. A version mismatch (toEntry schema
 * change) forces a synchronous rebuild so callers always get up-to-date fields.
 * A count drift returns the cached copy immediately and rebuilds in the background.
 * Returns entries unsorted — callers apply their own sort.
 */
export async function listViaIndex<T>(spec: ListingIndexSpec<T>): Promise<T[]> {
  const backend = spec.scope.backend;
  let cached: T[] | null = null;
  try {
    const raw = await backend.readFile(spec.scope.file(COMMUNITY_INDEX_FILE));
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      // Old format was a bare array; new format is { version, entries }.
      // Any version mismatch (incl. old format) → cache miss → synchronous rebuild.
      if (!Array.isArray(parsed) && parsed?.version === spec.version) {
        cached = (parsed as ListingIndex<T>).entries;
      }
    }
  } catch { /* telemetry — silent by design */ cached = null; }

  if (cached !== null) {
    try {
      const files = await listIndexedFiles(spec.scope, spec.prefix);
      if (files.length === cached.length) return cached;
      // Count drift — refresh in the background, serve the cached copy now for speed.
      void rebuildListingIndex(spec).catch((err) => { log.server.warn({ err }, 'Background community index rebuild failed'); });
      return cached;
    } catch {
      /* telemetry — silent by design */
      return cached; // tree unavailable — trust the index
    }
  }
  return rebuildListingIndex(spec);
}
