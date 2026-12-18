// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Types, constants and path/poll helpers of githubAPIBackend.ts (t/1300, ADR-007 item 2). Moved out of the class file
 * unchanged, so the file that holds GitHubAPIBackend is the class and its imports; githubAPIBackend.ts re-exports the
 * names it always exported, from its original path. Nothing here holds state or touches the class.
 */

import fs from 'fs/promises';
import path from 'path';
import { ActionableError } from '../../../../lib/debate/errors.js';
import type { FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { gitBlobSha } from './gitBlobSha.js';
import { log } from '../logger.js';
import type { SyncCredentials } from '../security/githubAppAuth.js';
import { type SharedOverlayStore } from './sharedOverlayStore.js';
import { BlobServiceClient, RestError } from '@azure/storage-blob';

// ── Types ────────────────────────────────────────────────────────────────

export interface SessionContext {
  userId: string;
  branchName?: string;  // null = no session branch, read from main
}

export interface TreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree';
  sha: string;
  size?: number;
}

export interface FileChange {
  path: string;
  content: string;
}

export interface CompareResult {
  ahead_by: number;
  behind_by: number;
  status: 'ahead' | 'behind' | 'diverged' | 'identical';
  files: Array<{ filename: string; status: string; patch?: string }>;
  total_commits: number;
  /** SHA of the merge-base commit of base and head (GitHub `merge_base_commit`).
   *  null when unavailable (no creds / API error). Used for three-way diffs. */
  merge_base_sha: string | null;
}

export interface CacheManifest {
  version: 1;
  generation: number;
  lastCommitSha: string;
  lastUpdated: string;
  files: Record<string, { sha: string; etag: string; cachedAt: string }>;
}

export interface GitHubAPIBackendConfig {
  cacheDir: string;
  /** t/2173 PR6: where this backend gets its repository credentials. Omitted keeps today's process-wide ladder (getCredentials()),
   *  so a one-topic site is unchanged. A per-topic backend passes `() => getCredentialsFor(entry)`; null stays "no credentials" (fail closed). */
  credentials?: () => Promise<SyncCredentials | null>;
  /** t/2172 PR4: the absolute data root whose prefix `toRepoPath` strips from an incoming path. Omitted keeps the process-wide getDataRoot(), so a one-topic site is unchanged;
   *  a topic backend passes its entry's `dataRoot`, so absolute paths a topic context built resolve inside THAT topic's repository. */
  dataRoot?: string;
  /** t/2173 PR6: this backend's base branch. Omitted keeps GITHUB_BRANCH (default 'main'). */
  baseBranch?: string;
  recorder?: FlightRecorder;
  pollIntervalMs?: number;
  coherencyProbeRate?: number;   // 0.0–1.0, default 0.01
  maxOverlayBytesPerUser?: number; // per-user uncommitted-overlay cap (t/727)
  /** t/4179 (TL design, t/4179#2/#7): cross-replica single-holder poll
   *  coordination via `blobLease.ts`. Omitted, or `maxReplicas <= 1`, keeps
   *  today's behavior unchanged — every replica polls GitHub directly. */
  pollLease?: {
    accountUrl: string;
    container?: string; // default 'poll-coordination'
    /** t/2173 PR6: a per-topic lease blob (`<topicKey>/poll-state`); omitted keeps the one process-wide POLL_STATE_BLOB. */
    blobName?: string;
    maxReplicas: number;
    serviceClient?: BlobServiceClient; // test seam (Azurite)
  };
  /** t/4311 follow-up (read-path + write-through): a `SharedOverlayStore`
   *  for cross-replica overlay read visibility. Omitted → today's
   *  local-map-only behavior, unchanged. Even when supplied, the actual
   *  effect is also gated by `OVERLAY_SHARED_STATE_ENABLED` (env) AND
   *  `OVERLAY_SHARED_STATE_COMMIT_READY` (hardcoded `false` until the
   *  commit-path follow-up PR ships, t/4311#30 R2) — `forceActiveForTesting`
   *  bypasses that second gate for tests exercising this PR's wiring before
   *  the real flag can ever flip; never set outside tests. */
  sharedOverlayState?: {
    store: SharedOverlayStore;
    forceActiveForTesting?: boolean;
    /** t/552: DRAINING rollback. With shared state active, saves are refused (503 OVERLAY_DRAINING) while commits and
     *  reads go on, so the store empties and the flag can then be turned off without losing an edit. Defaults to env
     *  OVERLAY_SHARED_STATE_DRAINING=1. */
    draining?: boolean;
    /** t/549 (t/503 PR 1, interface only; used from t/550): the per-user commit lease, in the same
     *  container as the store (one grant scope, t/503#5 ruling 4). `maxHoldMs` caps how long one
     *  commit may keep renewing, so a hung GitHub call lets the lease lapse instead of starving the
     *  user under 'busy' (SO t/503#8 condition 3). */
    commitLock?: {
      accountUrl: string;
      container: string;
      leaseSeconds?: number; // default 60 (the Azure maximum)
      renewEveryMs?: number; // default 20_000
      maxHoldMs?: number; // default 300_000
      serviceClient?: BlobServiceClient; // test seam (Azurite)
    };
  };
}

/** Published to the poll-coordination blob by the current holder. */
export interface PollState {
  holderId: string;
  generation: number;
  lastCommitSha: string;
  /** Capped-length history of per-generation changed paths, oldest first —
   *  lets a non-holder catch up without replaying every tick, and lets it
   *  detect a gap (its last-seen generation predates the oldest entry here). */
  changedSinceGeneration: Array<{ generation: number; paths: string[] | null }>; // t/547: null = unknown, invalidate all
  publishedAt: string; // ISO timestamp — staleness detection
}

export async function streamToStringForPoll(readable: NodeJS.ReadableStream | undefined): Promise<string> {
  if (!readable) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of readable) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array | string));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/** Shared-store entries as the commit's writes (content) and deletes (tombstones). */
export function splitOverlayEntries(listed: ReadonlyArray<{ repoPath: string; entry: { content: string | null } }>): { writes: { path: string; content: string }[]; deletes: string[] } {
  return {
    writes: listed.filter(e => e.entry.content !== null).map(e => ({ path: e.repoPath, content: e.entry.content as string })),
    deletes: listed.filter(e => e.entry.content === null).map(e => e.repoPath),
  };
}

/** t/685: overlay paths whose staged content is already the branch's blob (a tombstone: the path is absent). */
export function landedOverlayPaths(
  entries: { writes: { path: string; content: string }[]; deletes: string[] },
  shaByPath: ReadonlyMap<string, string>,
): string[] {
  return [
    ...entries.writes.filter(w => shaByPath.get(w.path) === gitBlobSha(w.content)).map(w => w.path),
    ...entries.deletes.filter(p => !shaByPath.has(p)),
  ];
}

export function isBlobNotFoundForPoll(err: unknown): boolean {
  return err instanceof RestError ? (err.statusCode === 404 || err.code === 'BlobNotFound') : false;
}

// ── Constants ────────────────────────────────────────────────────────────

// t/727: cap uncommitted session-overlay memory per user (taxonomy POV files are
// 1–2 MB each; many concurrent editors could otherwise exhaust memory).
export const DEFAULT_MAX_OVERLAY_BYTES_PER_USER = 20 * 1024 * 1024; // 20 MB

export const POLL_INTERVAL_MS = 60_000;

export const ERROR_BUFFER_CAPACITY = 100;

// t/4179 (TL R1/R2/R3): single-holder poll coordination constants.
export const POLL_STATE_BLOB = 'poll-state.json';
export const POLL_STATE_HISTORY_CAP = 50;
// t/547: GitHub's compare API lists at most 300 files; a list that long may have been cut.
export const COMPARE_FILES_CAP = 300;
// A non-holder falls back to direct polling once the published state is
// older than this multiple of the poll interval — fails toward coherence,
// never toward silent staleness (TL t/4179#2 §2 point 2).
export const POLL_STATE_STALE_FACTOR = 3;

// t/4215: bounds how long a plain session-branch read can serve stale
// content after a head move the server didn't make (a resync conflict
// resolved on GitHub, another replica) before re-checking the live ref.
export const SESSION_READ_CACHE_REVALIDATE_MS = 30_000;

export const MANIFEST_FILE = 'manifest.json';

// t/4311 follow-up (read-path + write-through). Raw env flag — never
// consulted directly; see OVERLAY_SHARED_STATE_COMMIT_READY below.
export const OVERLAY_SHARED_STATE_ENABLED = process.env.OVERLAY_SHARED_STATE_ENABLED === '1';

// t/503: true now that the commit path exists (t/550 commit lease and commit from the store, clear by ETag, t/551
// discard and rebase on the shared entries, t/552 DRAINING rollback). It was hardcoded false until then (t/4311#30
// R2), because nothing cleared a shared entry. It is never an env var. Shared state is still OFF unless the
// deployment also sets OVERLAY_SHARED_STATE_ENABLED=1 (Azure's Bicep, t/554, staging first) and server.ts passes
// sharedOverlayState with commitLock.
export const OVERLAY_SHARED_STATE_COMMIT_READY = true;

/** t/549 (SO t/503#10): a reader re-lists a user's shared overlay entries at least this often even when
 *  `_gen` has not moved, because a stage whose `_gen` bump failed is still acknowledged. */
export const SHARED_OVERLAY_RELIST_MS = 10_000;

/** t/550: attempts for one shared save whose conditional upload keeps losing to concurrent saves, before a 503. */
export const SHARED_SAVE_MAX_ATTEMPTS = 5;

/** t/550: what a shared save checks before staging (the caller table on t/503#15). */
export type SharedSaveMode = { kind: 'precondition'; baseSha: string } | { kind: 'ifAbsent' } | { kind: 'latestWins' };

/** t/4499: bounded concurrency for readFilesBatch's GraphQL chunks — same
 *  shape as nodeSourceIndex.ts's mapWithConcurrencyLimit, duplicated rather
 *  than shared since it's an 8-line generic and the two call sites (summary
 *  reads, GraphQL chunks) have no other coupling. */
export async function mapWithLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/** t/4584/t/4586: the reason taxonomy for every `null` `fetchFileFromGitHub`/
 *  `readFileFromMainCache` return — logged unconditionally (a WARN, not just
 *  in `strict` mode) so a dashboard/alert can see every one of these, not
 *  only the ones a `readFileStrict` caller happens to care about. */
export type NullReadReason = 'not_found' | 'rate_limited' | 'circuit_open' | 'no_creds' | `status=${number}`;

/** t/4585: the three-way result of a main-pinned raw.githubusercontent.com
 *  attempt. `fallback` means "don't trust this as an answer, fall through
 *  to the existing REST Contents-API path" — covers a genuine raw outage
 *  (429/5xx/network/timeout) AND a raw 404 for a path the tree says exists
 *  (TL condition 1: the exact t/4584 failure class — a read failure must
 *  never silently collapse to "absent"). Only a 404 for a path NOT in the
 *  tree is `not_found` — unless the manifest itself is stale (t/4615, TL
 *  edge case on t/4585#6): a file added to main after the manifest's
 *  `lastCommitSha` is "not in tree" by construction until the next poll,
 *  so a stale manifest can't vouch for a path's absence either. `disabled`
 *  is the rawDisabled early-return's own reason (t/4615 — previously
 *  reused `status=503`, conflating with genuine 503 fallbacks in the
 *  stats). */
export type RawFallbackReason = 'raw_404_but_in_tree' | 'raw_404_manifest_stale' | 'status=429' | `status=${number}` | 'network_error' | 'disabled' | 'invalid_path' | 'private_repo';

/** t/372 (CodeQL #6229, #6230): join a repo-relative path under `base` and refuse, before any
 *  write, anything that resolves outside `base`. toRepoPath's `..` check does not reach these
 *  call sites in CodeQL's model, so the cache writes confine their own path. */
export async function confineToDir(base: string, rel: string): Promise<string> {
  const root = path.resolve(base);
  const abs = path.resolve(root, rel);
  if (!(isWithinDir(abs, root) && await realpathWithin(abs, root))) {
    throw new ActionableError({
      goal: 'Confine disk cache access to the cache directory',
      problem: `Path escapes the cache directory: ${rel}`,
      location: 'githubAPIBackend.confineToDir',
      nextSteps: ['Use a repo-relative path with no ".." segments, and no symlink inside the cache directory'],
      code: 'PATH_OUTSIDE_ROOT',
      httpStatus: 400,
    });
  }
  // Return the join, not the resolved absolute path: the read side builds keys with path.join,
  // so an in-cache write must keep the same string.
  return path.join(base, rel);
}

/** Lexical containment of `abs` in `root` (case-insensitive on win32). */
export function isWithinDir(abs: string, root: string): boolean {
  const a = process.platform === 'win32' ? abs.toLowerCase() : abs;
  const r = process.platform === 'win32' ? root.toLowerCase() : root;
  return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** t/432: a symlink or junction already inside the cache directory must not lead out. Resolve the
 *  deepest existing ancestor of `abs` and require it to stay inside the real root. Fails closed on any
 *  error other than "does not exist yet" (containment cannot be proven). A missing root has no symlinks. */
export async function realpathWithin(abs: string, root: string): Promise<boolean> {
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true; // telemetry — a missing root has no symlinks
    log.storage.warn({ root, err: String(err) }, 'confineToDir: cannot resolve the cache root; refusing the write (t/432)');
    return false;
  }
  let probe = abs;
  for (;;) {
    try {
      return isWithinDir(await fs.realpath(probe), realRoot);
    } catch (err: unknown) {
      const parent = path.dirname(probe);
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === probe) {
        log.storage.warn({ probe, err: String(err) }, 'confineToDir: cannot verify containment; refusing (t/432)');
        return false;
      }
      // A dangling link is an entry that exists but whose target does not: realpath fails with ENOENT,
      // and a write through it would create the target outside the cache. Refuse it.
      try {
        await fs.lstat(probe);
        log.storage.warn({ probe }, 'confineToDir: dangling link in the cache directory; refusing (t/432)');
        return false;
      } catch (lerr: unknown) {
        if ((lerr as NodeJS.ErrnoException).code !== 'ENOENT') {
          log.storage.warn({ probe, err: String(lerr) }, 'confineToDir: cannot inspect a cache entry; refusing (t/432)');
          return false;
        }
        // telemetry — the entry does not exist at all: an ordinary not-yet-created path
      }
      probe = parent; // telemetry — a not-yet-created ancestor is the normal case
    }
  }
}

/** t/268: why a directory listing returned [] without a genuine answer. */
export type DirListingDegradation = 'non-holder-tree-empty' | 'circuit-breaker-open' | 'api-unavailable' | 'no-credentials' | 'listing-truncated';

export type RawFetchResult =
  | { kind: 'hit'; content: string; sha: string }
  | { kind: 'not_found' }
  | { kind: 'fallback'; reason: RawFallbackReason };

