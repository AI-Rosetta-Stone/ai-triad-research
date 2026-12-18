// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Paired flight-recorder dumps (t/908). A dump is correlated by a client-chosen
 * dumpId across two files in <dataRoot>/admin/flight-recorder-dumps/:
 *   client-{dumpId}.jsonl  — the renderer's ring buffer (uploaded)
 *   server-{dumpId}.jsonl  — this server's ring buffer (admin-only)
 * Both join client↔server events on the shared x-request-id (`requestId`).
 *
 * Retention keeps the last 20 dumpId *pairs* (not files) and enforces a 50 MB
 * cap, deleting whole pairs oldest-first so a client/server half is never
 * orphaned.
 */

import path from 'path';
import { createHash } from 'crypto';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { getConfig } from './runtimeConfig.js';
import { getUserContentBackend } from './storage/fileIO.js';
import { updateFileConditionally } from './storage/conditionalUpdate.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { isTopicId } from '../../../lib/topic/topicId.js';

/** t/2319: size-less claims (a topic and no byte sizes) older than this are dropped by the retention sweep; a fresh one is a write in flight. */
export const STALE_CLAIM_MS = 60 * 60 * 1000;

/** t/2319: an entry with no sizes that is older than STALE_CLAIM_MS: a claim whose write never landed. */
function isStaleClaim(e: DumpIndexEntry, now: number): boolean {
  return typeof e.client !== 'number' && typeof e.server !== 'number' && now - (typeof e.ts === 'number' ? e.ts : 0) > STALE_CLAIM_MS;
}

export const MAX_DUMP_GROUPS = 20;
export const MAX_DUMP_BYTES = 50 * 1024 * 1024;

// t/1350: dumps persist through the durable StorageBackend (Azure Blob in
// production — survives ACA replica recycling and is shared across replicas),
// NOT the ephemeral container filesystem. The backend exposes no per-file
// size/mtime, so retention is driven by a sidecar index (dumps-index.json,
// written through the same backend) that records each dump's write time and
// per-half byte size. The tested selectExpiredDumps() pure function is fed from
// the index instead of fs.statSync, so the 20-group/50 MB cap is unchanged.
export interface DumpIndexEntry {
  ts: number; client?: number; server?: number;
  /** t/677 item 3: who uploaded the client half, as dumpOwnerTag(storageUserId). Absent on dumps written before t/677. */
  owner?: string;
  /** t/2164 K3b: the topic of the request that first wrote this dumpId, from the request context only. IMMUTABLE once set. Absent on dumps written before this: those are readable and writable under the default topic only. */
  topic?: string;
}

/** t/677 item 3 (t/574 §3, SO t/579): the owner tag kept in the index for a dump's uploader: a short SHA-256 of the
 *  storage id, so the index never holds the id itself. */
export function dumpOwnerTag(storageUserId: string): string {
  return createHash('sha256').update(`fr-dump-owner:${storageUserId}`).digest('hex').slice(0, 24);
}

/** t/677 item 3: the owner tag recorded for a dump, or undefined when none is recorded (unknown or pre-t/677 dump). */
export async function dumpOwnerOf(dataRoot: string, dumpId: string): Promise<string | undefined> {
  return (await readDumpIndex(dataRoot))[dumpId]?.owner;
}
export type DumpIndex = Record<string, DumpIndexEntry>;

/** t/2164 K3b: the topic a dump request runs under (from the request context, validated) and the site's default topic. */
export interface DumpTopicScope { topicId: string; defaultTopicId: string }

/**
 * May this request see (or write to) a dump stored under `stored`? A dump belongs to the topic it was first written under; one with NO stored topic
 * (written before K3b, or with no index entry) belongs to nothing and is visible under the default topic ONLY (Security, p/93#469).
 */
export function dumpTopicVisible(stored: string | undefined, scope: DumpTopicScope): boolean {
  return stored === undefined ? scope.topicId === scope.defaultTopicId : stored === scope.topicId;
}

/** The index entry for a dumpId, or undefined (no entry). */
export async function dumpEntryOf(dataRoot: string, dumpId: string): Promise<DumpIndexEntry | undefined> {
  const index = await readDumpIndex(dataRoot);
  return Object.prototype.hasOwnProperty.call(index, dumpId) ? index[dumpId] : undefined;
}

/** Legacy file dumps (`flight-recorder/`, named by time) carry their topic in the name: `...--topic-<id>.jsonl`. */
const LEGACY_TOPIC_SUFFIX = /--topic-([a-z0-9-]+)\.jsonl$/;

export function legacyDumpFilename(baseWithoutExt: string, topicId: string): string {
  return `${baseWithoutExt}--topic-${topicId}.jsonl`;
}

/** The topic a legacy dump filename records, or undefined (no suffix, or a suffix that is not a valid topic id). */
export function legacyDumpTopic(filename: string): string | undefined {
  const m = LEGACY_TOPIC_SUFFIX.exec(filename);
  return m && isTopicId(m[1]) ? m[1] : undefined;
}

function indexPath(dataRoot: string): string {
  return path.join(dumpsDir(dataRoot), 'dumps-index.json');
}

async function readDumpIndex(dataRoot: string): Promise<DumpIndex> {
  try {
    const raw = await getUserContentBackend().readFile(indexPath(dataRoot), { optional: true });
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as DumpIndex : {};
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
      message: 'Dump retention index unreadable — starting fresh',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return {};
  }
}

/** The index is one small file every dump write touches, so a burst of writers loses races to each other: allow more retries than the helper's default of 5 (each retry is one cheap read). */
const INDEX_UPDATE_ATTEMPTS = 20;
/** t/2319 item 2 (K3b part 2): every index change is a conditional read-modify-write (storage/conditionalUpdate.ts, ServerStorage t/2540), so two writers (two replicas,
 *  or two requests) cannot lose each other's entry. `mutate` gets the CURRENT index (a fresh copy on every attempt, so it may run more than once and must not keep state
 *  between runs) and edits it in place; it returns false to leave the file as it is. An unreadable index starts fresh, as `readDumpIndex` does. */
async function updateDumpIndex(dataRoot: string, mutate: (index: DumpIndex) => boolean | void): Promise<void> {
  // The callback may run up to INDEX_UPDATE_ATTEMPTS times; the (ADR-003) record stays literally in the catch, but a flag keeps it to ONE per update (ServerStorage p/52#346).
  let recorded = false;
  await updateFileConditionally(getUserContentBackend(), indexPath(dataRoot), (current) => {
    let index: DumpIndex = {};
    if (current) {
      try {
        const parsed = JSON.parse(current) as unknown;
        if (parsed && typeof parsed === 'object') index = parsed as DumpIndex;
      } catch (err) {
        if (!recorded) {
          recorded = true;
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
            message: 'Dump retention index unreadable — starting fresh',
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
        }
      }
    }
    return mutate(index) === false ? null : JSON.stringify(index);
  }, { maxAttempts: INDEX_UPDATE_ATTEMPTS });
}

/** dumpIds are client-generated UUIDs; constrain to a safe filename segment. */
export function isValidDumpId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

export function dumpsDir(dataRoot: string): string {
  return path.join(dataRoot, 'admin', 'flight-recorder-dumps');
}

const DUMP_RE = /^(client|server)-(.+)\.jsonl$/;

export interface DumpFileInfo { name: string; dumpId: string; mtime: number; size: number }

/**
 * Pure retention decision: given the dump files in a dir, return the file names
 * to delete so that at most `maxGroups` dumpId pairs survive and their combined
 * size is ≤ `maxBytes`. Groups are ranked by most-recent mtime; whole groups are
 * dropped oldest-first.
 */
export function selectExpiredDumps(files: DumpFileInfo[], maxGroups = MAX_DUMP_GROUPS, maxBytes = MAX_DUMP_BYTES): string[] {
  const groups = new Map<string, { files: DumpFileInfo[]; mtime: number; size: number }>();
  for (const f of files) {
    const g = groups.get(f.dumpId) ?? { files: [], mtime: 0, size: 0 };
    g.files.push(f);
    g.mtime = Math.max(g.mtime, f.mtime);
    g.size += f.size;
    groups.set(f.dumpId, g);
  }
  const ranked = [...groups.values()].sort((a, b) => b.mtime - a.mtime); // newest first
  const toDelete: string[] = [];

  // 1. Drop groups beyond the count cap.
  const kept = ranked.slice(0, maxGroups);
  for (const g of ranked.slice(maxGroups)) toDelete.push(...g.files.map(f => f.name));

  // 2. Enforce the byte cap on the survivors, dropping oldest-first.
  let total = kept.reduce((s, g) => s + g.size, 0);
  for (let i = kept.length - 1; i >= 0 && total > maxBytes; i--) {
    toDelete.push(...kept[i].files.map(f => f.name));
    total -= kept[i].size;
  }
  return toDelete;
}

/** t/2326 (Second Opinion p/252#270): a stale size-less claim may still have a file behind it (the file landed, the index update after it failed). Dropping only
 *  the entry would leave a dump with no topic and no owner, readable under the default topic by its dumpId. So the named files are deleted FIRST (a missing one is a
 *  no-op in every backend), and the entry goes only when both deletes succeeded: a failed delete keeps the claim for the next sweep. */
async function dropStaleClaims(dataRoot: string, removed: Set<string>, staleIds: string[]): Promise<void> {
  const backend = getUserContentBackend();
  for (const dumpId of staleIds) {
    try {
      for (const kind of ['client', 'server'] as const) await backend.deleteFile(path.join(dumpsDir(dataRoot), `${kind}-${dumpId}.jsonl`));
      removed.add(dumpId);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
        message: 'A stale dump claim kept: its file could not be deleted',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  }
}

/** Apply retention against the durable backend using the sidecar index
 *  (best-effort). Evicts whole expired dumpId groups oldest-first and removes
 *  them from the index. The decision is made from one read; the removal is a
 *  conditional update (t/2319 item 2) that deletes only those ids from the
 *  CURRENT index, so a concurrent writer's entry is never lost. */
export async function pruneDumps(dataRoot: string): Promise<void> {
  const backend = getUserContentBackend();
  try {
    const idx = await readDumpIndex(dataRoot);
    const removed = new Set<string>();
    const files: DumpFileInfo[] = [];
    const now = Date.now();
    const stale: string[] = [];
    for (const [dumpId, e] of Object.entries(idx)) {
      // t/2319: an old entry with no sizes is a claim whose write never landed; it counts toward no cap, so drop it here. A fresh one is a write in flight.
      if (isStaleClaim(e, now)) { stale.push(dumpId); continue; }
      if (typeof e.client === 'number') files.push({ name: `client-${dumpId}.jsonl`, dumpId, mtime: e.ts, size: e.client });
      if (typeof e.server === 'number') files.push({ name: `server-${dumpId}.jsonl`, dumpId, mtime: e.ts, size: e.server });
    }
    await dropStaleClaims(dataRoot, removed, stale);
    const toDelete = selectExpiredDumps(files, getConfig().flightRecorder.maxRetainedDumps, getConfig().flightRecorder.maxTotalDumpSizeBytes);
    for (const name of toDelete) {
      try { await backend.deleteFile(path.join(dumpsDir(dataRoot), name)); } catch { /* telemetry — silent by design */ }
    }
    // selectExpiredDumps evicts whole groups, so any deleted file drops its whole
    // dumpId from the index.
    for (const name of toDelete) {
      const id = DUMP_RE.exec(name)?.[2];
      if (id) removed.add(id);
    }
    if (removed.size > 0) await updateDumpIndex(dataRoot, (current) => {
      let changed = false;
      for (const id of removed) if (Object.prototype.hasOwnProperty.call(current, id)) { delete current[id]; changed = true; }
      return changed;
    });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
      message: 'Dump retention sweep failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

// t/1352: map the StorageBackend implementation to a stable diagnostic label so
// a dump's destination is visible from the flight-recorder log without reading
// source. constructor.name is reliable here — server code is tsc-compiled, not
// minified.
const STORAGE_BACKEND_LABELS: Record<string, string> = {
  AzureBlobBackend: 'blob',
  GitHubAPIBackend: 'github-api',
  FilesystemBackend: 'local-fs',
};
function storageBackendLabel(backend: object): string {
  return STORAGE_BACKEND_LABELS[backend.constructor.name] ?? backend.constructor.name;
}

/** Write one half of a paired dump through the durable backend, update the
 *  retention index, and prune. Returns the (logical) dump path. Async: the
 *  backend is blob-backed in production so dumps survive replica recycling and
 *  are readable from any replica (t/1350). */
/** t/2164 K3b, t/2312: the dump's topic is claimed in the index BEFORE the file is written, then confirmed, so two first writes of the same dumpId from two
 *  topics at the same instant cannot both leave their bytes under the first topic's entry: the loser sees the other topic on the re-read and is refused before it
 *  writes. A write under another topic is refused even for the same owner; an entry with no stored topic is claimed only under the default topic.
 *  The check and the claim are one conditional update (t/2319 item 2, ServerStorage's `updateFileConditionally`), which closes the residual t/2312 documented: a claim made
 *  between our read and our write is seen on the retry. dumpIds are random UUIDs. */
async function claimDumpTopic(dataRoot: string, dumpId: string, scope: DumpTopicScope): Promise<boolean> {
  const refuse = (): never => {
    throw new ActionableError({
      goal: 'Write a flight-recorder dump',
      problem: 'this dumpId is already in use',
      location: 'flightRecorderDumps.writeDump',
      nextSteps: ['Use a fresh dumpId.'],
      code: 'dump_topic_mismatch',
      httpStatus: 409,
    });
  };
  // t/2319 item 2: the check and the claim are ONE conditional update against the CURRENT index, so a claim another writer made between our read and our write is seen on
  // the retry and refused here (a throw from `mutate` is rethrown unretried). No separate re-read is needed any more.
  let created = false;
  await updateDumpIndex(dataRoot, (index) => {
    created = false;
    const existing = Object.prototype.hasOwnProperty.call(index, dumpId) ? index[dumpId] : undefined;
    if (existing && !dumpTopicVisible(existing.topic, scope)) refuse();
    // t/2326 (Second Opinion p/252#272): a claim being (re)used is a write in flight NOW. A size-less entry keeps no old `ts`, or a sweep during this write would see a stale claim
    // and delete the file being written.
    const fresh = existing !== undefined && isStaleClaim(existing, Date.now()) ? { ...existing, ts: Date.now() } : existing;
    if (existing?.topic === scope.topicId) {
      if (fresh === existing) return false; // already ours and current: nothing to write
      index[dumpId] = fresh as DumpIndexEntry; // refresh the age of a reused, size-less claim
      return true;
    }
    index[dumpId] = { ...(fresh ?? { ts: Date.now() }), topic: scope.topicId };
    created = existing === undefined; // true only when THIS call created the entry (so a failed write may take it back)
    return true;
  });
  return created;
}

/** t/2319: a write that failed after this call created the claim takes the claim back, so the dumpId is not pinned to a topic by a dump that never landed.
 *  Only an entry that this call created and that still has no sizes is removed. Best effort: a failure here is recorded, never thrown over the write's error. */
async function releaseFailedClaim(dataRoot: string, dumpId: string, scope: DumpTopicScope): Promise<void> {
  try {
    await updateDumpIndex(dataRoot, (index) => {
      const e = Object.prototype.hasOwnProperty.call(index, dumpId) ? index[dumpId] : undefined;
      if (!e || e.topic !== scope.topicId || typeof e.client === 'number' || typeof e.server === 'number') return false;
      delete index[dumpId];
      return true;
    });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
      message: 'Dump claim release after a failed write did not complete',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** t/2347, t/2410: the dump id joins into a path and is an index key, so every function that does either refuses an id that is not path-safe itself, whatever the caller checked.
 *  The id is never echoed (it is untrusted). */
function assertValidDumpId(dumpId: unknown, goal: string, location: string): asserts dumpId is string {
  if (isValidDumpId(dumpId)) return;
  throw new ActionableError({
    goal,
    problem: 'the dumpId is not a path-safe string (1-128 characters of letters, digits, underscore or hyphen)',
    location,
    nextSteps: ['Use a UUID-safe dumpId.'],
    code: 'dump_id_invalid',
    httpStatus: 400,
  });
}

export async function writeDump(dataRoot: string, kind: 'client' | 'server', dumpId: string, ndjson: string, owner: string | undefined, scope: DumpTopicScope): Promise<string> {
  assertValidDumpId(dumpId, 'Write a flight-recorder dump', 'flightRecorderDumps.writeDump'); // t/2347
  const backend = getUserContentBackend();
  const filePath = path.join(dumpsDir(dataRoot), `${kind}-${dumpId}.jsonl`);
  const sizeBytes = Buffer.byteLength(ndjson, 'utf-8');
  const created = await claimDumpTopic(dataRoot, dumpId, scope);
  try {
    await backend.writeFile(filePath, ndjson);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
      message: `Dump ${kind}-${dumpId} file write failed`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    if (created) await releaseFailedClaim(dataRoot, dumpId, scope);
    throw err;
  }

  // t/1352: record where the dump landed (which backend) so storage-related dump
  // diagnostics are a single FR grep, not a source read. Diagnostic context, not
  // a failure → debug level.
  getGlobalRecorder()?.record({
    type: 'flight-recorder.dump.written',
    component: 'flight-recorder-dumps',
    level: 'debug',
    message: `Dump ${kind}-${dumpId} written to ${storageBackendLabel(backend)} storage`,
    data: { storageBackend: storageBackendLabel(backend), dumpId, path: filePath, sizeBytes, kind },
  });

  await updateDumpIndex(dataRoot, (index) => { // t/2319 item 2: the size, owner and topic go in against the CURRENT index
    const entry = index[dumpId] ?? { ts: Date.now() };
    entry.ts = Date.now();
    entry[kind] = sizeBytes;
    if (kind === 'client' && owner && !entry.owner) entry.owner = owner; // t/677 item 3: first uploader owns the dumpId
    entry.topic ??= scope.topicId; // t/2164 K3b: the claim above already fixed it; this keeps the entry whole if the index was rewritten meanwhile
    index[dumpId] = entry;
  });
  await pruneDumps(dataRoot); // retention, from a fresh read of the index
  return filePath;
}

// ── Merge logic (t/939) ────────────────────────────────────────────────

interface ParsedDump {
  header: Record<string, unknown> | null;
  dictionary: Record<string, unknown>[];
  context: Record<string, unknown> | null;
  events: Record<string, unknown>[];
  triggers: Record<string, unknown>[];
}

function parseDumpNdjson(ndjson: string): ParsedDump {
  const result: ParsedDump = { header: null, dictionary: [], context: null, events: [], triggers: [] };
  const skippedLineNumbers: number[] = [];
  const lines = ndjson.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as Record<string, unknown>;
      switch (rec._type) {
        case 'header': result.header = rec; break;
        case 'dictionary': result.dictionary.push(rec); break;
        case 'context': result.context = rec; break;
        case 'trigger': result.triggers.push(rec); break;
        default: result.events.push(rec); break;
      }
      // t/1323 rule 2: a per-line skip in a bulk parse is aggregated into ONE
      // record after the loop (per-line recording would flood on a corrupt dump).
      // Line numbers only, not content — dumps may hold user data.
      // eslint-disable-next-line local/require-flight-recorder-in-catch -- aggregated after the loop (rule 2)
    } catch {
      skippedLineNumbers.push(i + 1);
    }
  }
  if (skippedLineNumbers.length > 0) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
      message: `Skipped ${skippedLineNumbers.length} malformed NDJSON line(s) while parsing a dump`,
      data: { skippedCount: skippedLineNumbers.length, firstSkippedLineNumbers: skippedLineNumbers.slice(0, 5) },
    });
  }
  return result;
}

/**
 * Merge a paired client + server dump into a single interleaved NDJSON string.
 * Events are sorted by `_wall` timestamp and tagged with `_source` and `_merged_seq`.
 * Mirrors the `Merge-FlightRecorderDumps` PowerShell cmdlet.
 */
// t/903 (SO p/252#114 on #5712): `server_source.requested_by` says who DOWNLOADED a merged dump, not whose dump it is. The upload
// stamps the uploader's identity CLASSES (frCallerContext: idp, has_stable_id, is_admin, has_session_branch, quota tier; never a
// name, email or id) into the client dump's header line as `uploaded_by`, and the merged header repeats it as
// `client_source.uploaded_by`, so a dump keeps its subject wherever the server half is omitted.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A line as a header object, or null when it is blank, not JSON or not a header. This is exactly parseDumpNdjson's test
 *  (a trimmed-nonblank line that JSON.parses to a `_type: 'header'` record), so the stamp and the merge cannot disagree
 *  about which lines are headers (SO p/252#147). */
function parseHeaderLine(line: string): Record<string, unknown> | null {
  if (!line.trim()) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { /* telemetry — silent by design: not JSON, the line is left exactly as uploaded */ return null; }
  return isRecord(parsed) && parsed._type === 'header' ? parsed : null;
}

/** Stamp `uploaded_by` into EVERY header line of a client dump, overwriting anything the client put there. The merge keeps the
 *  LAST header line wherever it sits (parseDumpNdjson), so stamping only the first would let a later, forged header line
 *  carry the uploader's own claimed classes (SO p/252#147). Every other line is byte-for-byte unchanged, and a dump with no
 *  header line is returned as it is (never invented). */
export function stampUploadedBy(ndjson: string, uploadedBy: object): string {
  const lines = ndjson.split('\n');
  let stamped = false;
  for (let i = 0; i < lines.length; i++) {
    const header = parseHeaderLine(lines[i]);
    if (!header) continue;
    lines[i] = JSON.stringify({ ...header, uploaded_by: uploadedBy });
    stamped = true;
  }
  return stamped ? lines.join('\n') : ndjson;
}

const QUOTA_TIERS = new Set(['admin', 'elevated', 'default']);
const isBoolOrNull = (v: unknown): v is boolean | null => v === null || typeof v === 'boolean';

/** The identity providers the merged header may name (SO p/252#147); frCallerContext also says 'anonymous' and 'unknown'. Any other
 *  provider string becomes 'other' rather than passing through, so a stored header cannot put free text in the merged dump. */
const KNOWN_IDPS = new Set(['github', 'google', 'aad', 'anonymous', 'unknown']);
function projectIdp(idp: unknown): string | undefined {
  if (typeof idp !== 'string') return undefined;
  return KNOWN_IDPS.has(idp) ? idp : 'other';
}

/** The class fields of `auth`, type-checked and copied, or undefined when any is wrong. */
function projectAuthClasses(auth: unknown): Record<string, unknown> | undefined {
  if (!isRecord(auth) || typeof auth.in_request !== 'boolean') return undefined;
  const idp = auth.idp === null ? null : projectIdp(auth.idp);
  if (idp === undefined) return undefined;
  if (!isBoolOrNull(auth.has_stable_id) || !isBoolOrNull(auth.is_admin) || !isBoolOrNull(auth.has_session_branch)) return undefined;
  return { in_request: auth.in_request, idp, has_stable_id: auth.has_stable_id, is_admin: auth.is_admin, has_session_branch: auth.has_session_branch };
}

/** The `uploaded_by` value as the merged header may show it: only the fixed class fields, with their types checked, copied
 *  into a fresh object. A stored header is untrusted (an older client, a tampered file), so nothing else passes through. */
export function projectUploadedBy(raw: unknown): { auth: Record<string, unknown>; quota: { tier: string | null } } | undefined {
  if (!isRecord(raw) || !isRecord(raw.quota)) return undefined;
  const auth = projectAuthClasses(raw.auth);
  const tier = raw.quota.tier;
  if (!auth) return undefined;
  if (tier !== null && !(typeof tier === 'string' && QUOTA_TIERS.has(tier))) return undefined;
  return { auth, quota: { tier } };
}

/** t/903: whose dump the client half is (the uploader's classes), whether or not the server half is present. */
function addClientSource(mergedHeader: Record<string, unknown>, client: ParsedDump | null): void {
  const uploadedBy = projectUploadedBy(client?.header?.uploaded_by);
  if (uploadedBy) mergedHeader.client_source = { uploaded_by: uploadedBy };
}

/** Merged header line: overall metadata + per-source timestamps/capacity.
 * t/3081: stamps `server_source` so a missing server half is never silently absent —
 * callers see whether the server was omitted intentionally (reason) or included. */
function buildMergedHeaderLine(
  client: ParsedDump | null,
  server: ParsedDump | null,
  serverOmissionReason?: string,
  requestedBy?: object,
): string {
  const mergedHeader: Record<string, unknown> = {
    _type: 'header',
    merged: true,
    merge_timestamp: new Date().toISOString(),
    sources: [client && 'client', server && 'server'].filter(Boolean),
    total_events: (client?.events.length ?? 0) + (server?.events.length ?? 0),
  };
  // t/3081: explicit server_source annotation — never leave the absence silent.
  mergedHeader.server_source = server !== null
    ? { attempted: true, events_contributed: server.events.length }
    : { attempted: false, reason: serverOmissionReason ?? 'unknown' };
  // t/899: who DOWNLOADED this merged dump (identity classes only), present even when the server half is omitted.
  // It describes the requester, not the dump's subject: an admin triaging someone else's dump sees their own
  // classes here (SO p/252#114), hence `requested_by`, never `caller` or `user`.
  if (requestedBy) (mergedHeader.server_source as Record<string, unknown>).requested_by = requestedBy;
  addClientSource(mergedHeader, client);
  for (const [src, dump] of [['client', client], ['server', server]] as const) {
    if (!dump?.header) continue;
    const h = dump.header;
    mergedHeader[`${src}_timestamp`] = h.timestamp ?? h._wall;
    mergedHeader[`${src}_uptime_ms`] = h.uptime_ms;
    mergedHeader[`${src}_capacity`] = h.capacity;
    mergedHeader[`${src}_retained`] = h.retained;
    mergedHeader[`${src}_lost`] = h.lost;
  }
  return JSON.stringify(mergedHeader);
}

/** Merged dictionary lines — deduplicate by category:value, re-handle sequentially. */
function buildMergedDictionaryLines(client: ParsedDump | null, server: ParsedDump | null): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  let handle = 0;
  for (const [src, dump] of [['client', client], ['server', server]] as const) {
    if (!dump) continue;
    for (const entry of dump.dictionary) {
      const key = `${entry.category}:${entry.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(JSON.stringify({ ...entry, handle: handle++, source: src }));
    }
  }
  return lines;
}

/** Merged context line — union fields across sources, track per-source provenance. */
function buildMergedContextLine(client: ParsedDump | null, server: ParsedDump | null): string {
  const mergedCtx: Record<string, unknown> = { _type: 'context' };
  const clientFields: string[] = [];
  const serverFields: string[] = [];
  for (const [src, dump, arr] of [['client', client, clientFields], ['server', server, serverFields]] as const) {
    if (!dump?.context) continue;
    for (const [k, v] of Object.entries(dump.context)) {
      if (k === '_type') continue;
      if (!(k in mergedCtx)) mergedCtx[k] = v;
      (arr as string[]).push(k);
    }
  }
  mergedCtx._client_fields = clientFields;
  mergedCtx._server_fields = serverFields;
  return JSON.stringify(mergedCtx);
}

/** Interleave events from both sources by _wall timestamp, stamping _merged_seq. */
function buildInterleavedEventLines(client: ParsedDump | null, server: ParsedDump | null): string[] {
  const allEvents: Record<string, unknown>[] = [];
  if (client) for (const e of client.events) allEvents.push({ ...e, _source: 'client' });
  if (server) for (const e of server.events) allEvents.push({ ...e, _source: 'server' });
  allEvents.sort((a, b) => {
    const wa = typeof a._wall === 'string' ? a._wall : '';
    const wb = typeof b._wall === 'string' ? b._wall : '';
    return wa < wb ? -1 : wa > wb ? 1 : 0;
  });
  const lines: string[] = [];
  for (let i = 0; i < allEvents.length; i++) {
    allEvents[i]._merged_seq = i;
    lines.push(JSON.stringify(allEvents[i]));
  }
  return lines;
}

/** Trigger lines from both sources, tagged with provenance. */
function buildTriggerLines(client: ParsedDump | null, server: ParsedDump | null): string[] {
  const lines: string[] = [];
  if (client) for (const t of client.triggers) lines.push(JSON.stringify({ ...t, _source: 'client' }));
  if (server) for (const t of server.triggers) lines.push(JSON.stringify({ ...t, _source: 'server' }));
  return lines;
}

export function mergeDumps(clientNdjson: string | null, serverNdjson: string | null, serverOmissionReason?: string, requestedBy?: object): string {
  const client = clientNdjson ? parseDumpNdjson(clientNdjson) : null;
  const server = serverNdjson ? parseDumpNdjson(serverNdjson) : null;

  // t/3724 (Class 6 silent degradation, root AGENTS.md fallback-logging rule): a merge that
  // attempted the server source and got zero events back reads identically in the dump to a
  // genuinely quiet server — the diagnostic channel going silent must say so itself.
  if (server !== null && server.events.length === 0) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'flight-recorder-dumps', level: 'warn',
      message: 'Server flight recorder contributed zero events to merged dump — diagnostic channel may be silent',
      data: { serverEventCount: 0, clientEventCount: client?.events.length ?? 0 },
    });
  }

  // Section order is the dump contract: header → dictionary → context → events → triggers.
  const lines: string[] = [
    buildMergedHeaderLine(client, server, server === null ? serverOmissionReason : undefined, requestedBy),
    ...buildMergedDictionaryLines(client, server),
    buildMergedContextLine(client, server),
    ...buildInterleavedEventLines(client, server),
    ...buildTriggerLines(client, server),
  ];

  return lines.join('\n') + '\n';
}

/**
 * Read and merge a paired dump by dumpId. Returns null if no readable half exists.
 *
 * `includeServer` (default true) gates the server half: the server ring buffer can
 * contain other users' request internals, so multi-user callers pass `false` for
 * non-admins — they still get their own client dump merged (t/1064). When false,
 * the server file is never read, so a server-only dumpId yields null for them.
 */
export async function readMergedDump(
  dataRoot: string,
  dumpId: string,
  opts: { includeServer?: boolean; serverOmissionReason?: string; requestedBy?: object } = {},
): Promise<string | null> {
  assertValidDumpId(dumpId, 'Read a flight-recorder dump', 'flightRecorderDumps.readMergedDump'); // t/2410
  const includeServer = opts.includeServer !== false;
  const backend = getUserContentBackend();
  const dir = dumpsDir(dataRoot);

  const clientNdjson = await backend.readFile(path.join(dir, `client-${dumpId}.jsonl`), { optional: true });
  const serverNdjson = includeServer
    ? await backend.readFile(path.join(dir, `server-${dumpId}.jsonl`), { optional: true })
    : null;
  if (clientNdjson === null && serverNdjson === null) return null;

  // t/3081: pass the omission reason so the merged header stamps server_source explicitly.
  return mergeDumps(clientNdjson, serverNdjson, !includeServer ? opts.serverOmissionReason : undefined, opts.requestedBy);
}
