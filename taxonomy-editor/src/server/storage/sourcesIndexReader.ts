// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reads `sources-index.json` (t/4334#18, `lib/sourceIndex/sourcesIndexSchema.ts`)
 * — the precomputed index of `ai-triad-sources` that `nodeSourceIndex.ts` uses
 * in place of a direct per-doc scan of `getSourcesDir()`. Hosted (github-api
 * mode) has no access to that separate repo at all (the t/4334 AC1 incident:
 * `listDirectory` on a sibling-repo path silently returned `[]`, so every
 * doc's title/url/hash/authors was unavailable with zero WARN anywhere).
 *
 * **Never return `[]`/empty silently.** Any failure to produce a usable
 * index — missing file, malformed JSON, unrecognized `schema_version` — is
 * WARN-logged here, and the caller falls back to the direct-sourcesDir-scan
 * path (which itself now WARNs on an empty configured directory, t/4334#18
 * point 4). This module only verifies the index parses as the schema it
 * expects; whether its *content* is actually current relative to the live
 * `ai-triad-sources` HEAD is the generator workflow's job (DevOps wiring it
 * to run on push plus nightly), not something a reader with no access to
 * that repo can independently check.
 *
 * **Always reads `ref: 'main'`, never the caller's session branch.** This is
 * shared, pipeline-generated data — like community submissions and
 * calibration logs, the other `ref: 'main'` reads in this codebase — not
 * per-user content. Without the pin, `readFile`'s default (the request's
 * effective session-branch ref) 404s until that user's branch happens to
 * include the commit that added the file, hiding every newer `main` file
 * from them indefinitely (t/4334#48 — caught live on prod: the index existed
 * on `main` but every real request still read it as missing).
 */

import path from 'path';
import { createHash } from 'crypto';
import { loadDataConfig, resolveDataPath } from '../config.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import {
  SOURCES_INDEX_SCHEMA_VERSION, SOURCES_INDEX_FILENAME, type SourcesIndexFile,
} from '../../../../lib/sourceIndex/sourcesIndexSchema.js';
import { getBackend } from './fileIO.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';

function sourcesIndexPath(): string {
  return resolveDataPath(path.join(loadDataConfig().taxonomy_dir, SOURCES_INDEX_FILENAME));
}

function warnSourcesIndexUnusable(reason: string, detail: Record<string, unknown>): void {
  log.server.warn({ reason, ...detail }, `sources-index.json unusable, falling back to direct source reads: ${reason}`);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'node-source-index', level: 'warn',
    message: `sources-index.json unusable, falling back to direct source reads: ${reason}`,
    data: { reason, ...detail },
  });
}

/** Loose shape check before trusting the parsed JSON as `SourcesIndexFile` —
 *  catches a hand-edited or wrong-schema file, not just a parse error. */
function looksLikeSourcesIndexFile(value: unknown): value is { schema_version: unknown; docs: unknown } {
  return typeof value === 'object' && value !== null && 'schema_version' in value && 'docs' in value;
}

/** t/1278: the base branch's current version of sources-index.json ('' when the file is absent). The node
 *  source index folds it into its invalidation signature, so a new or changed sources-index.json rebuilds
 *  the index without a restart. That signature is checked on every index-cache use, and the read is a file
 *  fetch (a raw GitHub fetch on every call when the file is absent, since an absent file is never
 *  negative-cached by the backend), so the answer, including 'absent', is memoized for a short while.
 *  A read failure keeps the last token (no signature change, so no spurious rebuild), is memoized for the
 *  same window (no retry storm), and WARNs once per outage, not once per request. */
const VERSION_TTL_MS = 45_000;
let versionMemo: { indexPath: string; token: string; expiresAt: number } | null = null;
let versionOutageWarned = false;

/** Test hook: forget the memoized version and the outage flag. */
export function clearSourcesIndexVersionMemoForTests(): void {
  versionMemo = null;
  versionOutageWarned = false;
}

export async function sourcesIndexVersion(): Promise<string> {
  const indexPath = sourcesIndexPath();
  const now = Date.now();
  if (versionMemo && versionMemo.indexPath === indexPath && versionMemo.expiresAt > now) return versionMemo.token;
  const backend = getBackend();
  try {
    let token: string;
    if (backend.readFileWithVersion) {
      token = (await backend.readFileWithVersion(indexPath, { ref: BASE_BRANCH_REF }))?.version ?? '';
    } else {
      const raw = await backend.readFile(indexPath, { ref: BASE_BRANCH_REF, optional: true });
      token = raw === null ? '' : createHash('sha1').update(raw).digest('hex');
    }
    versionOutageWarned = false;
    versionMemo = { indexPath, token, expiresAt: now + VERSION_TTL_MS };
    return token;
  } catch (err) {
    if (!versionOutageWarned) {
      versionOutageWarned = true;
      log.server.warn({ indexPath, err: String(err) }, 'sources-index.json version unreadable while checking the node source index; keeping the last token until it reads again (t/1278)');
    }
    const last = versionMemo?.indexPath === indexPath ? versionMemo.token : '';
    versionMemo = { indexPath, token: last, expiresAt: now + VERSION_TTL_MS };
    return last;
  }
}

/** Returns the parsed index, or `null` (WARN-logged) when it's missing,
 *  unreadable, malformed, or built from a `schema_version` this reader
 *  doesn't recognize. Never throws. */
export async function loadSourcesIndex(): Promise<SourcesIndexFile | null> {
  const indexPath = sourcesIndexPath();
  let raw: string | null;
  try {
    raw = await getBackend().readFile(indexPath, { ref: BASE_BRANCH_REF, optional: true });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: 'sources-index.json unusable, falling back to direct source reads: read failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      data: { reason: 'read failed', indexPath },
    });
    log.server.warn({ reason: 'read failed', indexPath, err }, 'sources-index.json unusable, falling back to direct source reads: read failed');
    return null;
  }
  if (raw === null) {
    warnSourcesIndexUnusable('missing', { indexPath });
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'node-source-index', level: 'warn',
      message: 'sources-index.json unusable, falling back to direct source reads: malformed JSON',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      data: { reason: 'malformed JSON', indexPath },
    });
    log.server.warn({ reason: 'malformed JSON', indexPath, err }, 'sources-index.json unusable, falling back to direct source reads: malformed JSON');
    return null;
  }

  if (!looksLikeSourcesIndexFile(parsed) || !Array.isArray(parsed.docs) || typeof parsed.schema_version !== 'number') {
    warnSourcesIndexUnusable('unexpected shape', { indexPath });
    return null;
  }
  if (parsed.schema_version !== SOURCES_INDEX_SCHEMA_VERSION) {
    warnSourcesIndexUnusable('schema_version mismatch (stale)', {
      indexPath, found: parsed.schema_version, expected: SOURCES_INDEX_SCHEMA_VERSION,
    });
    return null;
  }

  return parsed as SourcesIndexFile;
}
