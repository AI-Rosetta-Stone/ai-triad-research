// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Replica-safe (t/4177): the in-memory cache re-reads the shared file at most ALLOWLIST_CACHE_TTL_MS
// after its last load, so a revocation made on one replica takes effect on every replica within the
// TTL. (This replaces the single-replica cache marker the scale guard used to block maxReplicas > 1.)

// t/3497 (t/3495 epic — admin-managed shared Gemini key): storage for the admin
// Gemini allowlist. Persists to <stateRoot>/admin/admin-allowlist.json — the
// class-A WRITABLE state root (config.ts getStateRoot()), same family as
// feature-flags.json / runtimeConfig / the key store, via raw `fs` (the
// documented state-root exception to the StorageBackend-for-persistence rule;
// see featureFlags.ts).
//
// MULTI-REPLICA (t/4177; was a single-replica assumption, t/3497#2-4): this is an ACL, so cache
// staleness is a security gap — a removed user keeps access on a replica whose cache predates the
// removal. The cache is therefore bounded by a TTL (the featureFlags.ts pattern): the writing
// replica updates its own cache immediately, and every other replica re-reads within
// ALLOWLIST_CACHE_TTL_MS. Prod's state root is the shared Azure Files mount, so all replicas read
// the same file. The revocation window across replicas is the TTL — keep it short.

// t/2429 (D-195 c, group 1; design docs/design/site-state-to-blob.md): the allowlist is the 'admin-allowlist' site-state store. Every read and write goes through the SiteStateStore
// module, which picks the copy (file or blob) by the store's PHASE (SITE_STATE_PHASES, an environment setting of the revision). It is a NO-FALLBACK store (Security, t/2425#6):
// from phase 3 on an unreadable blob is an unreadable store and the read fails CLOSED to [] (never the file: a stale file could give back revoked access). Unconfigured (desktop,
// local, tests) the store is a phase-0 pass-through to the file, as before. The API is async because a blob read is.

import fs from 'fs';
import path from 'path';
import { getStateRoot } from '../config.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { AllowlistEntry } from '../../../../lib/allowlist/types.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { SiteState, type SiteStateStore, type FileSide, type StateRead } from './siteStateStore.js';
import { StateConflictError } from './siteStatePort.js';

interface AllowlistFile {
  version: 1;
  entries: AllowlistEntry[];
}

export const ALLOWLIST_STORE_NAME = 'admin-allowlist';

function allowlistPath(): string {
  return path.join(getStateRoot(), 'admin', 'admin-allowlist.json');
}

/** The store's own file: `read` is null when it does not exist (ENOENT); any other error throws. Writes are tmp + rename. */
const fileSide: FileSide = {
  async read(): Promise<string | null> {
    if (!fs.existsSync(allowlistPath())) return null; // no file yet: the read path WARNs (readFresh), the write path starts from []
    return fs.promises.readFile(allowlistPath(), 'utf-8'); // any other failure throws to the caller's fail-closed handling
  },
  async write(text: string): Promise<void> {
    const p = allowlistPath();
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}-${Date.now()}`;
    await fs.promises.writeFile(tmp, text);
    await fs.promises.rename(tmp, p);
  },
};

let _site: SiteStateStore | null = null;
/** server.ts hands over the module's store at startup. Never set (desktop, local, tests): a phase-0 pass-through to the file. */
export function configureAllowlistState(store: SiteStateStore | null): void { _site = store; _resetAllowlistCache(); }
function site(): SiteStateStore { return (_site ??= new SiteState().store(ALLOWLIST_STORE_NAME)); }

function unreadable(problem: string): ActionableError {
  return new ActionableError({ goal: 'Read the admin allowlist', problem, location: 'server/storage/allowlistStore.ts', nextSteps: ['Check the allowlist file and, from phase 3, its blob (site-state/admin-allowlist/current.json)'] });
}

function parseEntries(text: string | null): AllowlistEntry[] {
  if (text === null) return [];
  const data = JSON.parse(text) as Partial<AllowlistFile>;
  if (!Array.isArray(data.entries)) throw unreadable('the stored allowlist has no entries array');
  return data.entries;
}

/**
 * Read the store fresh (no cache): the copy the phase names, then parsed. Used to populate the cache and, on the write path, as the read-modify-write base.
 * `forWrite`: distinguishes the two very different failure semantics:
 *   - read path (forWrite=false): fail-CLOSED to `[]` with a WARN, always: denying access safely is always correct. Nothing stored is `admin-allowlist-absent`; any error
 *     (corrupt, unreadable, an unreadable blob) is `admin-allowlist-unreadable`, so that line means a real fault (t/2429#53).
 *   - write path (forWrite=true): a missing file is legitimately "no data yet" (`[]`: nothing to lose). A parse or read error is NOT safe to treat as `[]`: merging a mutation onto `[]`
 *     and persisting it would truncate a real allowlist to one entry. So the write path re-throws and the caller aborts.
 */
async function readFresh(forWrite: boolean): Promise<{ entries: AllowlistEntry[]; read: StateRead | null }> {
  try {
    const read = await site().read(fileSide);
    if (read.text === null && !forWrite) { // a missing store fails closed with a WARN of its own (t/3497 requires the WARN)
      log.server.warn({ cause: 'admin-allowlist-absent' }, 'admin allowlist absent (no file or blob): the allowlist is empty (t/3497, t/2429)');
      return { entries: [], read };
    }
    return { entries: parseEntries(read.text), read };
  } catch (err) {
    if (forWrite) throw err;
    log.server.warn({ err, path: allowlistPath(), cause: 'admin-allowlist-unreadable' },
      'admin allowlist unreadable (file or blob): failing CLOSED to an empty allowlist (t/3497, t/2429)');
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'allowlist-store', level: 'warn',
      message: 'Admin allowlist unreadable: failing closed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { entries: [], read: null };
  }
}

/** Cross-replica revocation window (t/4177): every replica re-reads the store this often. */
export const ALLOWLIST_CACHE_TTL_MS = 30_000;

let _cache: AllowlistEntry[] | null = null;
let _cacheLoadedAt = 0;
let _loading: Promise<AllowlistEntry[]> | null = null;

async function getCached(): Promise<AllowlistEntry[]> {
  if (_cache !== null && Date.now() - _cacheLoadedAt <= ALLOWLIST_CACHE_TTL_MS) return _cache;
  _loading ??= readFresh(false).then(r => { _cache = r.entries; _cacheLoadedAt = Date.now(); return r.entries; }).finally(() => { _loading = null; });
  return _loading;
}

/** All allowlist entries. Fail-CLOSED: `[]` if the store is missing, corrupt, or unreadable. */
export async function getEntries(): Promise<AllowlistEntry[]> {
  return getCached();
}

/** Whether `userId` is allowlisted. Keyed on `userId` only, never email (SO cond 4). */
export async function isAllowlisted(userId: string): Promise<boolean> {
  return (await getCached()).some(e => e.userId === userId);
}

const WRITE_ATTEMPTS = 5;

/** Read-modify-write against the version that was read: a refused conditional write (another replica wrote first) re-reads and retries; never forced. */
async function mutateNow(change: (entries: AllowlistEntry[]) => AllowlistEntry[] | null): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const { entries, read } = await readFresh(true);
    const next = change(entries);
    if (next === null) return; // nothing to change: no write, cache untouched
    try {
      await site().write(JSON.stringify({ version: 1, entries: next } satisfies AllowlistFile, null, 2), read as StateRead, fileSide);
    } catch (err) {
      if (err instanceof StateConflictError && attempt < WRITE_ATTEMPTS) continue; // telemetry — silent by design: the module counted and WARNed the conflict; this is the retry
      throw err;
    }
    _cache = next; // the in-process cache now reflects the write
    _cacheLoadedAt = Date.now();
    return;
  }
}

/**
 * The changes of THIS process run one at a time (Second Opinion, #8078 condition 1): at phases 0 and 1 the write is unconditional, so two overlapping admin calls (each reads, then
 * writes) could lose one change, and a lost REMOVAL keeps an access meant to be revoked. Another replica is still covered by the conditional write from phase 3.
 */
let _chain: Promise<void> = Promise.resolve();
function mutate(change: (entries: AllowlistEntry[]) => AllowlistEntry[] | null): Promise<void> {
  const run = _chain.then(() => mutateNow(change));
  _chain = run.catch(() => undefined); // telemetry — silent by design: the caller of `run` gets the rejection; the chain only has to keep going for the next change
  return run;
}

/** Upsert by `userId` (idempotent: a repeat add replaces the existing entry, not a duplicate). */
export async function addEntry(entry: AllowlistEntry): Promise<void> {
  await mutate(entries => [...entries.filter(e => e.userId !== entry.userId), entry]);
}

/** Idempotent: a no-op (no write, cache untouched) if `userId` isn't present. */
export async function removeEntry(userId: string): Promise<void> {
  await mutate(entries => (entries.some(e => e.userId === userId) ? entries.filter(e => e.userId !== userId) : null));
}

/** Test-only: reset the in-memory cache. */
export function _resetAllowlistCache(): void { _cache = null; _cacheLoadedAt = 0; _loading = null; }
