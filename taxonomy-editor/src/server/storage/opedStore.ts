// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Op-ed set persistence — atomic finalize, partial-set semantics, .inprogress tier.
 * Parallel to debateStore.ts (ADR-007, t/2572). Re-exported from fileIO.ts.
 *
 * Visibility contract: .inprogress blobs are NEVER surfaced by listOpedSets or
 * loadOpedSet. Only finalizeOpedSet promotes a set to the visible final state.
 * Nothing sweeps an orphaned .inprogress blob (t/3008: a listing deletes nothing); it goes with its set, on a delete or an anonymous expiry.
 *
 * t/665 (t/500): a VERIFIED anonymous visitor (storage id `anon-<uuid v4>`, from the signed anon_session_id
 * cookie, t/664) stores op-eds at `anon-oped/<uuid>/` in the user-content container (t/500#36), never under
 * `users/`. Each anonymous set carries a last-access stamp; a set not opened by its owner for
 * getAnonOpEdRetentionMs() (default 24 h) is removed from the app: the owner's read returns null and deletes it,
 * list drops and deletes it, and the periodic sweep deletes unread ones (t/500#47, #49). Only the owner's own read
 * or write refreshes the stamp, and at most hourly. An anonymous request WITHOUT a verified key (`_local`) is
 * refused as before: it never reaches `anon-oped/`, `oped-sets/` or `users/`. Signed-in users are unchanged.
 *
 * t/2172 2a: a signed-in user's sets answer for the request topic (`userStoreScope.ts`); the per-user limit counts every topic. Anonymous sets of a non-default topic are
 * REFUSED until PR5: the expiry sweep below only reads the default location, so they would never expire.
 */

import { opedSummaryTitleFields } from './opedSummaryTitle.js';
import path from 'path';
import { userStoreScope, userStoreScopesAllTopics, isOtherTopicRequest, type UserStoreScope } from './userStoreScope.js';
import { listingStore } from './listingStore.js';
import { resolveDataPath } from '../config.js';
import type { OpEdSet, OpEdSetSummary, PovKey } from '../../../../lib/oped/types.js';
import { parseOpEdSet } from '../../../../lib/oped/schemas.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { getConfig } from '../runtimeConfig.js';
import { getStorageUserId, isAnonymousUser } from '../security/userContext.js';
import { checkQuota, type QuotaCheckResult } from '../security/quotas.js';
import { getUserContentBackend, assertSafeId } from './fileIO.js';
import { unpublishOpedShare } from './opedShareStore.js';

// ── t/665: anonymous op-ed location, retention and stamps ──

/** The root for anonymous op-ed sets in the user-content container (t/500#36). No signed-in path starts with it. */
export const ANON_OPED_ROOT = 'anon-oped';
/** A full uuid v4, as crypto.randomUUID() makes it: the only directory names the sweep or the resolver accepts. */
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DEFAULT_ANON_OPED_RETENTION_MS = 24 * 60 * 60 * 1000;
/** The stamp is rewritten at most this often, so a busy owner doesn't rewrite the set blob on every read. */
export const ANON_OPED_STAMP_INTERVAL_MS = 60 * 60 * 1000;
/** The sweep visits at most this many visitor directories per run (t/665). */
export const ANON_OPED_SWEEP_MAX_DIRS = 200;
const DEFAULT_ANON_OPED_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
/** The stamp field, in an anonymous set blob and its `_index.json` entry. Never returned to the client. */
const STAMP_FIELD = 'last_accessed_at';

/** How long an anonymous set lives after its owner last opened it: runtime config `sessions.anonOpEdRetentionMs`
 *  (t/500#12, #49; in RuntimeConfig since c975c2cd1), default 24 h. A missing or non-positive value uses the default,
 *  with a WARN for a bad value. */
export function getAnonOpEdRetentionMs(): number {
  const raw: unknown = getConfig().sessions?.anonOpEdRetentionMs;
  if (raw === undefined) return DEFAULT_ANON_OPED_RETENTION_MS;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  log.server.warn({ value: raw }, 'runtime config sessions.anonOpEdRetentionMs is not a positive number; using the 24 h default (t/665)');
  return DEFAULT_ANON_OPED_RETENTION_MS;
}

/** The verified anonymous visitor's uuid, or null. Verified means anonymous with a storage id `anon-<uuid v4>`; the
 *  cookie signature is checked upstream (t/664), and an unsigned or forged cookie arrives here as `_local`. */
function verifiedAnonUuid(): string | null {
  if (!isAnonymousUser()) return null;
  const id = getStorageUserId();
  if (!id.startsWith('anon-')) return null;
  const uuid = id.slice('anon-'.length);
  return UUID_V4_RE.test(uuid) ? uuid : null;
}

/** Where the current request's op-ed sets live, or null when it may not have any (anonymous without a verified key). */
type OpedDir = Pick<UserStoreScope, 'backend' | 'dir' | 'join'>;
type OpedOwner = OpedDir & { anon: boolean };
function resolveOpedOwner(): OpedOwner | null {
  if (isAnonymousUser()) {
    const uuid = verifiedAnonUuid();
    if (uuid === null) return null;
    if (isOtherTopicRequest()) {
      throw Object.assign(new ActionableError({ goal: 'Open anonymous op-ed sets', problem: 'anonymous op-ed sets are not available under this topic yet', location: 'server/storage/opedStore.ts → resolveOpedOwner', nextSteps: ['Sign in to write op-eds on this topic'] }), { statusCode: 403 });
    }
    return { ...anonDir(uuid), anon: true };
  }
  return { ...userStoreScope(getStorageUserId(), 'oped-sets', getUserContentBackend), anon: false };
}

/** An anonymous visitor's folder (default topic only). */
function anonDir(uuid: string): OpedDir {
  const dir = resolveDataPath(`${ANON_OPED_ROOT}/${uuid}`);
  return { backend: getUserContentBackend(), dir, join: (...parts) => path.join(dir, ...parts) };
}

function stampOf(rec: unknown): number {
  const r = rec as Record<string, unknown> | null;
  for (const k of [STAMP_FIELD, 'updated_at', 'created_at']) {
    const t = typeof r?.[k] === 'string' ? Date.parse(r[k] as string) : NaN;
    if (Number.isFinite(t)) return t;
  }
  return 0; // no usable stamp
}

function isExpired(rec: unknown, now: number): boolean {
  const stamp = stampOf(rec);
  return stamp > 0 && now - stamp > getAnonOpEdRetentionMs(); // t/3008: an undated record is kept
}

function withoutStamp<T>(rec: T): T {
  if (!rec || typeof rec !== 'object') return rec;
  const { [STAMP_FIELD]: _drop, ...rest } = rec as Record<string, unknown>;
  return rest as T;
}

// ── Dir helpers ──

const OPED_INDEX_FILE = '_index.json';
const setFile = (at: OpedDir, setId: string) => at.join(`oped-set-${setId}.json`);
const inProgressFile = (at: OpedDir, setId: string) => at.join(`oped-set-${setId}.json.inprogress`);
/** t/3026: when the sweep first found an anonymous set with no usable date. Written by the sweep only; a real date on the set outranks it. */
const firstSeenFile = (at: OpedDir, setId: string) => at.join(`oped-set-${setId}.json.first-seen`);

// ── Index helpers (take the folder, so the sweep can use them outside a request) ──

async function readOpedSetIndex(at: OpedDir): Promise<OpEdSetSummary[] | null> {
  const raw = await listingStore(at.backend).readFile(at.join(OPED_INDEX_FILE));
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch { /* telemetry — silent by design */ return null; }
}

async function writeOpedSetIndex(at: OpedDir, entries: OpEdSetSummary[]): Promise<void> {
  await at.backend.writeFile(at.join(OPED_INDEX_FILE), JSON.stringify(entries, null, 2));
}

async function upsertOpedSetIndex(at: OpedDir, summary: OpEdSetSummary): Promise<void> {
  const entries = (await readOpedSetIndex(at)) ?? [];
  const idx = entries.findIndex(e => e.set_id === summary.set_id);
  if (idx >= 0) entries[idx] = summary;
  else entries.push(summary);
  await writeOpedSetIndex(at, entries);
}

async function removeFromOpedSetIndex(at: OpedDir, setId: string): Promise<void> {
  const entries = await readOpedSetIndex(at);
  if (!entries) return;
  const filtered = entries.filter(e => e.set_id !== setId);
  if (filtered.length !== entries.length) await writeOpedSetIndex(at, filtered);
}

/** The index entries that stay: unexpired ones, and expired-looking ones whose set file says otherwise or cannot be read. The sweep also asks about undated ones (t/3026). */
async function dropExpiredAnonEntries(at: OpedDir, entries: OpEdSetSummary[], now: number, reason: 'list' | 'sweep'): Promise<OpEdSetSummary[]> {
  const live: OpEdSetSummary[] = [];
  for (const e of entries) {
    const candidate = isExpired(e, now) || (reason === 'sweep' && stampOf(e) === 0);
    if (!candidate || !(await deleteExpiredAnonSet(at, e.set_id, reason))) live.push(e);
  }
  return live;
}

/** t/3026: drop a first-seen time that no longer counts, so a later failure cannot fall back on an old one. Best-effort, never throws. */
async function dropFirstSeen(at: OpedDir, setId: string, source: string): Promise<void> {
  await at.backend.deleteFile(firstSeenFile(at, setId), { intent: 'maintenance:anon-expiry', source }).catch((err: unknown) => {
    log.server.warn({ errorName: (err as Error).name, setId }, 'anonymous op-ed first-seen time could not be removed (t/3026)');
  });
}

async function readFirstSeen(at: OpedDir, setId: string): Promise<number> {
  const t = Date.parse((await at.backend.readFile(firstSeenFile(at, setId))) ?? '');
  return Number.isFinite(t) ? t : 0;
}

/** t/3026 (TL t/3026#2), SWEEP ONLY: an undated anonymous set is not kept forever. The first sweep to find it records the time in its own file, never in the set.
 *  `unreadable`: the set cannot be read at all, so it is kept. */
async function dateUndatedAnonSet(at: OpedDir, setId: string, now: number): Promise<'newly-dated' | 'unreadable' | 'nothing'> {
  try {
    const raw = await at.backend.readFile(setFile(at, setId));
    if (raw === null) return 'nothing';
    if (stampOf(JSON.parse(raw)) !== 0) {
      if ((await readFirstSeen(at, setId)) > 0) await dropFirstSeen(at, setId, 'dateUndatedAnonSet');
      return 'nothing';
    }
    if ((await readFirstSeen(at, setId)) > 0) return 'nothing';
    await at.backend.writeFile(firstSeenFile(at, setId), new Date(now).toISOString());
    return 'newly-dated';
  } catch (err: unknown) {
    log.server.warn({ errorName: (err as Error).name, setId }, 'anonymous op-ed set kept: it could not be read or dated, so its age is unknown (t/3026)');
    return 'unreadable';
  }
}

/** Every entry of one visitor that looks undated or expired: date the sets that have none. */
async function dateUndatedAnonEntries(at: OpedDir, entries: OpEdSetSummary[], now: number): Promise<{ newlyDated: number; unreadable: number }> {
  const out = { newlyDated: 0, unreadable: 0 };
  for (const e of entries.filter(x => stampOf(x) === 0 || isExpired(x, now))) {
    const dated = await dateUndatedAnonSet(at, e.set_id, now);
    if (dated === 'newly-dated') out.newlyDated++;
    else if (dated === 'unreadable') out.unreadable++;
  }
  return out;
}

/** t/3008: the set file itself, read just before the delete. Only a readable, dated, expired record may go; a missing one is already gone. */
async function anonSetMayBeDeleted(at: OpedDir, setId: string): Promise<boolean> {
  try {
    const raw = await at.backend.readFile(setFile(at, setId));
    if (raw === null) return true;
    const rec: unknown = JSON.parse(raw);
    if (stampOf(rec) !== 0) return isExpired(rec, Date.now());
    const seen = await readFirstSeen(at, setId);
    return seen > 0 && Date.now() - seen > getAnonOpEdRetentionMs();
  } catch (err: unknown) {
    log.server.warn({ errorName: (err as Error).name, setId }, 'anonymous op-ed set kept: it could not be read, so its age is unknown (t/3008)');
    return false;
  }
}

/** t/3008 NAMED EXCEPTION (with anonymousSessionStore's expiry): the one place a read may delete a user's file, because the data is anonymous and past retention.
 *  t/665: removes the set blob, its .inprogress blob and its share. Returns false when the set was KEPT, so the caller keeps its index entry. Never throws. */
async function deleteExpiredAnonSet(at: OpedDir, setId: string, reason: 'read' | 'list' | 'sweep'): Promise<boolean> {
  const { backend } = at;
  if (!(await anonSetMayBeDeleted(at, setId))) return false;
  await unpublishOpedShare(setId).catch((err: unknown) => {
    log.server.warn({ err: String(err), setId }, 'expired anonymous op-ed: share revocation failed (best-effort; t/665)');
  });
  await backend.deleteFile(setFile(at, setId), { intent: 'maintenance:anon-expiry', source: 'deleteExpiredAnonSet' }).catch((err: unknown) => {
    log.server.warn({ err: String(err), setId, reason }, 'expired anonymous op-ed: set delete failed; the next read or sweep retries (t/665)');
  });
  await backend.deleteFile(inProgressFile(at, setId), { intent: 'maintenance:anon-expiry', source: 'deleteExpiredAnonSet' }).catch(() => { /* best-effort — .inprogress may not exist */ });
  await backend.deleteFile(firstSeenFile(at, setId), { intent: 'maintenance:anon-expiry', source: 'deleteExpiredAnonSet' }).catch(() => { /* best-effort — usually absent */ });
  log.server.info({ setId, reason }, 'anonymous op-ed set removed: not opened by its owner within the retention window (t/665)');
  return true;
}

/** t/665: refresh the stamp in the set blob and its index entry, at most hourly. Owner reads and writes only. */
async function refreshAnonStamp(at: OpedDir, setId: string, setDoc: Record<string, unknown>, now: number): Promise<void> {
  if (now - stampOf(setDoc) < ANON_OPED_STAMP_INTERVAL_MS) return;
  const stamp = new Date(now).toISOString();
  // t/3026: the owner is here. Removed BEFORE the write, so a failed stamp write cannot leave an undated set with an old first-seen time.
  if (stampOf(setDoc) === 0) await dropFirstSeen(at, setId, 'refreshAnonStamp');
  try {
    await at.backend.writeFile(setFile(at, setId), JSON.stringify({ ...setDoc, [STAMP_FIELD]: stamp }, null, 2));
    const entries = (await readOpedSetIndex(at)) ?? [];
    const idx = entries.findIndex(e => e.set_id === setId);
    if (idx >= 0) {
      entries[idx] = { ...entries[idx], [STAMP_FIELD]: stamp } as OpEdSetSummary;
      await writeOpedSetIndex(at, entries);
    }
  } catch (err: unknown) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'oped-store', level: 'warn',
      message: 'anonymous op-ed last-access stamp could not be written; the set keeps its older stamp (t/665)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

// ── Public API ──

/** Oped-set quota status for the current user — exact count + cap.
 *  Shared by finalizeOpedSet and the GET /api/oped-sets/quota-status pre-check so
 *  they can never diverge (Shared Utility Rule, mirrors getDebatesQuotaStatus). */
export async function getOpedSetsQuotaStatus(): Promise<QuotaCheckResult> {
  const owner = resolveOpedOwner();
  if (!owner) return checkQuota('opeds', 0);
  // t/2172#40: one limit for the user over every topic. An anonymous visitor only has the default topic's folder.
  const folders: OpedDir[] = owner.anon ? [owner] : userStoreScopesAllTopics(getStorageUserId(), 'oped-sets', getUserContentBackend);
  const lists = await Promise.all(folders.map(at => at.backend.listDirectory(at.dir)));
  return checkQuota('opeds', lists.reduce((n, names) => n + names.filter(f => f.startsWith('oped-set-') && f.endsWith('.json')).length, 0));
}

/** List oped-sets for the current user — reads _index.json only, never individual docs.
 *  .inprogress blobs are invisible.
 *  t/665: for an anonymous visitor, expired entries are dropped and deleted; a list never refreshes a stamp. */
export async function listOpedSets(): Promise<OpEdSetSummary[]> {
  const owner = resolveOpedOwner();
  if (!owner) return [];
  const entries = (await readOpedSetIndex(owner)) ?? [];
  if (!owner.anon) return entries;
  const now = Date.now();
  const live = await dropExpiredAnonEntries(owner, entries, now, 'list');
  if (live.length !== entries.length) {
    await writeOpedSetIndex(owner, live).catch((err: unknown) => {
      log.server.warn({ err: String(err) }, 'anonymous op-ed index rewrite after expiry failed (best-effort; t/665)');
    });
  }
  return live.map(withoutStamp);
}

/** Load a finalized oped-set doc by setId; returns null if not found.
 *  Never surfaces .inprogress blobs.
 *  t/665: for an anonymous visitor, a set past retention returns null and is deleted now; otherwise this read (the
 *  owner's own) refreshes the stamp, at most hourly. */
export async function loadOpedSet(setId: string): Promise<unknown> {
  assertSafeId(setId, 'oped-set id');
  const owner = resolveOpedOwner();
  if (!owner) return null;
  const raw = await owner.backend.readFile(setFile(owner, setId));
  if (raw === null) return null;
  let doc: Record<string, unknown>;
  try { doc = JSON.parse(raw); } catch { /* telemetry — silent by design */ return null; }
  if (!owner.anon) return doc;
  const now = Date.now();
  if (isExpired(doc, now) && await deleteExpiredAnonSet(owner, setId, 'read')) {
    await removeFromOpedSetIndex(owner, setId).catch(() => { /* best-effort; list or the sweep retries */ });
    return null;
  }
  await refreshAnonStamp(owner, setId, doc, now);
  return withoutStamp(doc);
}

/** Write a partial snapshot during generation. Invisible to list/load paths. */
export async function saveOpedSetInProgress(setId: string, partial: unknown): Promise<void> {
  assertSafeId(setId, 'oped-set id');
  const owner = resolveOpedOwner();
  if (!owner) return;
  await owner.backend.writeFile(inProgressFile(owner, setId), JSON.stringify(partial, null, 2));
}

/** Load the in-progress snapshot; returns null if not found. */
export async function loadOpedSetInProgress(setId: string): Promise<unknown> {
  assertSafeId(setId, 'oped-set id');
  const owner = resolveOpedOwner();
  if (!owner) return null;
  const raw = await owner.backend.readFile(inProgressFile(owner, setId));
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch { /* telemetry — silent by design */ return null; }
}

/**
 * Atomic finalize: write final doc → upsert index → delete .inprogress (best-effort).
 *
 * Accepts any mix of member statuses (partial-set contract, e/91#2 condition 1).
 * Step (a) is atomic on blob — backend.writeFile either completes or fails; no
 * partial write is possible. Steps (b) and (c) are best-effort.
 * t/665: an anonymous set is stamped now (its owner's write), in the blob and its index entry.
 */
export async function finalizeOpedSet(set: OpEdSet): Promise<void> {
  assertSafeId(set.set_id, 'oped-set id');
  const owner = resolveOpedOwner();
  if (!owner) return;
  const { backend } = owner;
  const now = new Date().toISOString();

  // Quota check — only for NEW sets; re-finalizing an existing set is never blocked
  const isNew = (await backend.readFile(setFile(owner, set.set_id))) === null;
  if (isNew) {
    const q = await getOpedSetsQuotaStatus();
    if (!q.allowed) {
      throw Object.assign(new ActionableError({
        goal: 'Finalize op-ed set',
        problem: `Op-ed set quota exceeded (${q.current}/${q.limit})`,
        location: 'server/storage/opedStore.ts → finalizeOpedSet',
        nextSteps: ['Delete existing op-ed sets to free space'],
      }), { statusCode: 429, quotaInfo: q });
    }
  }

  // Validate shape before writing — rejects PS short-code pov / PascalCase grounding fields
  const validated = parseOpEdSet(set);
  const stamp = owner.anon ? { [STAMP_FIELD]: now } : {};

  // (a) Write final doc — single write, atomic on blob
  await backend.writeFile(setFile(owner, set.set_id), JSON.stringify({ ...validated, ...stamp }, null, 2));

  // (b) Upsert index
  const summary = {
    set_id: set.set_id,
    topic: set.topic,
    camps: [...new Set(set.opeds.map(m => m.pov))] as PovKey[],
    voice_count: set.opeds.length,
    created_at: set.created_at,
    updated_at: now,
    outlet: set.params.outlet,
    ...opedSummaryTitleFields(validated),
    ...stamp,
  } as OpEdSetSummary;
  await upsertOpedSetIndex(owner, summary).catch((err) => {
    log.server.warn({ err, setId: set.set_id }, 'Oped-set index upsert failed (best-effort)');
  });

  // (c) Delete .inprogress — best-effort, never throws
  void backend.deleteFile(inProgressFile(owner, set.set_id), { intent: 'user-delete', source: 'finalizeOpedSet' })
    .catch((err) => { log.server.warn({ err, setId: set.set_id }, 'Oped-set .inprogress cleanup failed (best-effort)'); });
}

/** Delete a finalized oped-set + remove from index. Revokes any share first. Cleans up .inprogress if present. */
export async function deleteOpedSet(setId: string): Promise<void> {
  assertSafeId(setId, 'oped-set id');
  const owner = resolveOpedOwner();
  if (!owner) return;
  const { backend } = owner;
  await unpublishOpedShare(setId).catch((err) => {
    log.server.warn({ err, setId }, 'Oped-set share revocation failed (best-effort); continuing with delete');
  });
  await backend.deleteFile(setFile(owner, setId), { intent: 'user-delete', source: 'deleteOpedSet' });
  void removeFromOpedSetIndex(owner, setId).catch((err) => {
    log.server.warn({ err, setId }, 'Oped-set index removal failed (best-effort)');
  });
  void backend.deleteFile(inProgressFile(owner, setId), { intent: 'user-delete', source: 'deleteOpedSet' })
    .catch(() => { /* best-effort — .inprogress may not exist */ });
  if (owner.anon) {
    void backend.deleteFile(firstSeenFile(owner, setId), { intent: 'user-delete', source: 'deleteOpedSet' }).catch(() => { /* best-effort — usually absent */ });
  }
}

// ── t/665: the periodic sweep of anonymous op-ed sets nobody opens ──

/** Which visitor directories the next run starts from, so 200 per run rotates through all of them. */
let sweepCursor = 0;

/** The sweep's read of one visitor's index: the entries, and whether the file is there but cannot be understood (its sets then never expire). */
async function readSweepIndex(at: OpedDir): Promise<{ entries: OpEdSetSummary[]; corrupt: boolean }> {
  const raw = await listingStore(at.backend).readFile(at.join(OPED_INDEX_FILE));
  if (raw === null) return { entries: [], corrupt: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return { entries: parsed as OpEdSetSummary[], corrupt: false };
  } catch { /* telemetry — silent by design: counted and WARNed by the sweep */ }
  return { entries: [], corrupt: true };
}

/** Delete expired anonymous sets under `anon-oped/` only (never `users/`), visiting at most `maxDirs` directories whose
 *  name is a full uuid v4. Reads index stamps only and never refreshes one. Never throws. */
export async function sweepExpiredAnonOpedSets(
  opts: { now?: number; maxDirs?: number } = {},
): Promise<{ dirsScanned: number; setsDeleted: number }> {
  const now = opts.now ?? Date.now();
  const maxDirs = opts.maxDirs ?? ANON_OPED_SWEEP_MAX_DIRS;
  const backend = getUserContentBackend();
  const root = resolveDataPath(ANON_OPED_ROOT);
  let names: string[];
  try {
    names = (await backend.listDirectory(root)).filter(n => UUID_V4_RE.test(n)).sort();
  } catch (err: unknown) {
    log.server.warn({ err: String(err) }, 'anonymous op-ed sweep: could not list anon-oped/; next run retries (t/665)');
    return { dirsScanned: 0, setsDeleted: 0 };
  }
  if (names.length === 0) return { dirsScanned: 0, setsDeleted: 0 };
  const start = sweepCursor % names.length;
  const batch = [...names.slice(start), ...names.slice(0, start)].slice(0, maxDirs);
  sweepCursor = (start + batch.length) % names.length;

  let setsDeleted = 0;
  // t/3026: undated sets get a date here (and expire from it); what cannot be read at all is kept and reported.
  let newlyDated = 0;
  let unreadableSets = 0;
  let corruptIndexes = 0;
  for (const uuid of batch) {
    const at = anonDir(uuid);
    try {
      const { entries, corrupt } = await readSweepIndex(at);
      if (corrupt) corruptIndexes++;
      const dated = await dateUndatedAnonEntries(at, entries, now);
      newlyDated += dated.newlyDated;
      unreadableSets += dated.unreadable;
      const live = await dropExpiredAnonEntries(at, entries, now, 'sweep');
      if (live.length === entries.length) continue;
      setsDeleted += entries.length - live.length;
      if (live.length === 0) await at.backend.deleteFile(at.join(OPED_INDEX_FILE), { intent: 'maintenance:index-cleanup', source: 'sweepExpiredAnonOpedSets' });
      else await writeOpedSetIndex(at, live);
    } catch (err: unknown) {
      log.server.warn({ err: String(err) }, 'anonymous op-ed sweep: one visitor directory failed; continuing (t/665)');
    }
  }
  if (newlyDated > 0) log.server.warn({ newlyDated }, 'anonymous op-ed sweep found sets with no usable date; they expire after the retention period from now (t/3026)');
  if (unreadableSets > 0 || corruptIndexes > 0) {
    log.server.warn({ dirsScanned: batch.length, unreadableSets, corruptIndexes },
      'anonymous op-ed sweep kept data it cannot read: it never expires until it is repaired or removed (t/3026)');
  }
  if (setsDeleted > 0) log.server.info({ dirsScanned: batch.length, setsDeleted }, 'anonymous op-ed sweep removed expired sets (t/665)');
  return { dirsScanned: batch.length, setsDeleted };
}

/** Start the periodic sweep (default hourly). Returns a stop function for shutdown. The server.ts call is
 *  TaxonomyServer's. The timer is unref'd so it never holds the process open. */
export function startAnonOpedSweep(intervalMs: number = DEFAULT_ANON_OPED_SWEEP_INTERVAL_MS): () => void {
  const timer = setInterval(() => { void sweepExpiredAnonOpedSets(); }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Test-only: reset the sweep's rotation. */
export function resetAnonOpedSweepCursorForTests(): void {
  sweepCursor = 0;
}
