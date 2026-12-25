// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Debate + chat session persistence — extracted from fileIO.ts (ADR-007).
 *
 * Read/write/list/delete for debate sessions (plus the lightweight `_index.json`
 * and the version-aware delta merge, t/1635) and chat sessions. Anonymous users
 * route through the in-memory anon store; authenticated users hit the
 * user-content backend under `users/{id}/…`, or, for a non-default request topic, that
 * topic's `users` blob store (t/2172 2a, `userStoreScope.ts`). Re-exported from fileIO.ts, so the
 * public surface and the `server/fileIO.ts → …` diagnostic locations are unchanged.
 */

import { chatTitleFields, type ChatTitleFields } from './chatSummaryTitle.js';
import path from 'path';
import { resolveDataPath } from '../config.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { safeSerialize } from '../../../../lib/debate/persistence.js';
import { applyDebateDelta } from '../../../../lib/debate/applyDebateDelta.js';
import { keepStoredServerOwnedFields, SERVER_OWNED_DEBATE_FIELDS } from '../../../../lib/debate/serverOwnedFields.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { DebateDelta, DebateSession } from '../../../../lib/debate/types.js';
import { normalizeDebateOrigin } from '../../../../lib/debate/types.js';
import type { DebateCamp } from '../../../../lib/debate/debateCamps.js';
import { log } from '../logger.js';
import { getStorageUserId, isAnonymousUser, getAnonymousSessionId } from '../security/userContext.js';
import { getAnonymousSessionStore } from './anonymousSessionStore.js';
import { checkQuota, type QuotaCheckResult } from '../security/quotas.js';
import { getUserContentBackend, assertSafeId } from './fileIO.js';
import { listingScope, type ListingStore } from './listingStore.js';
import { requestTopicCamps, userStoreScope, userStoreScopesAllTopics, type UserStoreScope } from './userStoreScope.js';
import type { StorageBackend } from './storageBackend.js';
import { emptyGlossary, stampAudit, stripAdminFields, validateForWrite, invalidGlossaryError, type GlossaryFile } from './glossaryFile.js';
import { deleteLeadImages } from './leadImageStore.js';

function getAnonStore() {
  const store = getAnonymousSessionStore();
  const sessionId = getAnonymousSessionId();
  return store && sessionId ? { store, sessionId } : null;
}

// ── Debate sessions ──

/** This user's debates folder for the request topic (t/2172 2a). */
export function debatesScope(): UserStoreScope {
  return userStoreScope(getStorageUserId(), 'debates', getUserContentBackend);
}
export function getDebatesDir(): string {
  return debatesScope().dir;
}

/** `dir/...parts`. A non-default topic's folder is a blob name, which is '/'-joined on every platform; a directory on disk is absolute. */
function inDir(dir: string, ...parts: string[]): string {
  return path.isAbsolute(dir) ? path.join(dir, ...parts) : path.posix.join(dir, ...parts);
}

/** How many files of this user match, over EVERY topic of the site: a per-user limit does not grow with the number of topics (t/2172#40). */
async function countAllTopics(folder: 'debates' | 'chats', matches: (name: string, dir: string) => boolean): Promise<number> {
  const scopes = userStoreScopesAllTopics(getStorageUserId(), folder, getUserContentBackend);
  const lists = await Promise.all(scopes.map(at => at.backend.listDirectory(at.dir)));
  return lists.reduce((sum, names, i) => sum + names.filter(f => matches(f, scopes[i]!.dir)).length, 0);
}

/** The debates folder of ANY storage user, for the request topic (t/2248: the public share reads the owner's lead image, and the caller is not the owner). The id is
 *  checked: it becomes a path segment. Read with `scope.backend` and `scope.join`. */
export function debatesScopeOfUser(userId: string): UserStoreScope {
  if (userId !== '_local') assertSafeId(userId, 'storage user id');
  return userStoreScope(userId, 'debates', getUserContentBackend);
}

/** @deprecated for Community's callers until they move to `debatesScopeOfUser` (t/2961): a directory alone is only right with the default backend, so under a
 *  non-default topic this THROWS rather than let a default-topic debate with the same id be read. */
export function debatesDirOfUser(userId: string): string {
  const scope = debatesScopeOfUser(userId);
  if (scope.otherTopic) {
    throw new ActionableError({
      goal: "Read another user's debate",
      problem: 'this read is not converted to topics: it would answer from the default topic',
      location: 'server/storage/debateStore.ts → debatesDirOfUser',
      nextSteps: ['Use debatesScopeOfUser and read through the backend it returns (t/2961)'],
    });
  }
  return scope.dir;
}

const DEBATE_INDEX_FILE = '_index.json';

/** t/2970: files named `debate-<id>-<kind>.json` belong to a debate and are NOT debates, so no debate may take an id that looks like one (t/2992: it would be neither
 *  counted nor listed, and `<x>-comments` would overwrite debate x's comments). `undefined` is what an earlier scan wrote its casualties to. */
const isReservedDebateId = (id: string): boolean => id === 'undefined' || /-(comments|glossary)$/.test(id);
/** The id a debate may be saved under: safe as a path, and not the name of another file. */
function assertSavableDebateId(id: string): void {
  assertSafeId(id, 'debate id');
  if (!isReservedDebateId(id)) return;
  throw Object.assign(new ActionableError({ goal: 'Save debate session', problem: `"${id}" is a reserved name, not a debate id`, location: 'server/storage/debateStore.ts → saveDebateSession', nextSteps: ['Save the debate under its own id'] }), { statusCode: 400 });
}
/** A debate's own files and earlier casualties. Never scanned, moved or counted. */
const isDebateSidecarFile = (f: string): boolean => f.startsWith('debate-') && f.endsWith('.json') && isReservedDebateId(f.slice('debate-'.length, -'.json'.length));
/** t/2993: paths the last scan could not list (no id, unsafe id, wrong name, unreadable). Kept so they are not counted either: a count that never matches the index
 *  rebuilds it on every listing. In memory only; a scan that can list a path again removes it. */
const unlistableDebateFiles = new Set<string>();
/** A file the debate limit counts. */
const isCountedDebateFile = (f: string, dir: string): boolean => f.startsWith('debate-') && f.endsWith('.json') && !isDebateSidecarFile(f) && !unlistableDebateFiles.has(inDir(dir, f));

/** One row of the lightweight debate index. `model`/`turn_count` are part of the schema
 *  (t/2725) — the upsert path MUST populate them or the table renders "—" for those rows
 *  while full-rebuild rows show real values (t/2892). `turn_count` is always a number
 *  (0 when no transcript) so it doubles as the schema-drift sentinel. */
type DebateIndexEntry = {
  id: string; title: string; created_at: string; updated_at: string; phase: string; model?: string; turn_count?: number;
  /** Camps that spoke (t/1312, contract t/1306#4): absent = unknown (a row from before this field), [] = no camp spoke. */
  camps?: DebateCamp[];
  /** Set only for Ask a Question debates (t/4678/t/4680) — drives the "Question" badge in My
   *  Debates. Mirrors lib/debate/debateIndex.ts's extractInquiryFields (t/4679), independently
   *  because this index is a different schema/file (one row set per user, not per-debate mtime
   *  cache) — kept in sync by using the same normalizeDebateOrigin helper. */
  origin_mode?: 'inquiry';
  inquiry_id?: string;
};

/** Read the lightweight debate index (one file read).  Returns null if the index doesn't exist. */
async function readDebateIndex(): Promise<DebateIndexEntry[] | null> {
  const { backend } = debatesScope();
  const raw = await backend.readFile(inDir(getDebatesDir(), DEBATE_INDEX_FILE));
  if (raw === null) return null;
  let parsed: DebateIndexEntry[];
  try { parsed = JSON.parse(raw); } catch { /* telemetry — silent by design */ return null; }
  if (!Array.isArray(parsed)) return null;
  const deduped = dedupeDebateEntries(parsed);
  warnDroppedDuplicates(parsed, deduped);
  return deduped;
}

// t/1177 (TL p/16#724): a duplicate row in the index means some writer appended an id twice. Reads heal it silently, so say so, once per
// process per id: a recurring duplicate writer stays visible instead of being quietly healed.
const warnedDuplicateIds = new Set<string>();
function warnDroppedDuplicates(before: DebateIndexEntry[], after: DebateIndexEntry[]): void {
  if (after.length === before.length) return;
  const kept = new Map<string, number>();
  for (const e of before) kept.set(e.id, (kept.get(e.id) ?? 0) + 1);
  const dupes = [...kept.entries()].filter(([id, n]) => n > 1 && !warnedDuplicateIds.has(id));
  if (dupes.length === 0) return;
  for (const [id] of dupes) warnedDuplicateIds.add(id);
  log.server.warn({ droppedRows: before.length - after.length, ids: dupes.map(([id, n]) => ({ id, rows: n })) },
    'Debate index held the same id more than once; reads collapse it to one row (t/1198). A writer is appending duplicates.');
}
export function _resetWarnedDuplicateIdsForTest(): void { warnedDuplicateIds.clear(); }

/** t/1198: one row per debate id. The index is a read-modify-write file, so two concurrent first saves of a new id (or two replicas)
 *  can each append it and leave the SAME id listed twice (prod: 959fab38). Keep the row with the latest updated_at (the later row on a
 *  tie), at the position of the first occurrence. Pure; also heals the file on the next write, since every writer reads through here. */
export function dedupeDebateEntries<T extends { id: string; updated_at?: string }>(entries: T[]): T[] {
  const at = new Map<string, number>();
  const out: T[] = [];
  for (const e of entries) {
    const i = at.get(e.id);
    if (i === undefined) { at.set(e.id, out.length); out.push(e); continue; }
    if ((e.updated_at ?? '') >= (out[i].updated_at ?? '')) out[i] = e;
  }
  return out;
}

/** Write the debate index to disk. */
async function writeDebateIndex(entries: DebateIndexEntry[]): Promise<void> {
  const { backend } = debatesScope();
  await backend.writeFile(
    inDir(getDebatesDir(), DEBATE_INDEX_FILE),
    JSON.stringify(entries, null, 2),
  );
}

// t/1198: upserts are queued one after another within this process, so concurrent saves cannot interleave their read-modify-write and
// append the same id twice. (Across replicas the dedupe in readDebateIndex covers it.)
let upsertChain: Promise<unknown> = Promise.resolve();

/** Upsert a single debate entry in the index. */
function upsertDebateIndex(summary: DebateIndexEntry): Promise<void> {
  const run = upsertChain.then(async () => {
    const entries = (await readDebateIndex()) ?? [];
    const idx = entries.findIndex(e => e.id === summary.id);
    if (idx >= 0) entries[idx] = summary;
    else entries.push(summary);
    await writeDebateIndex(entries);
  });
  upsertChain = run.catch(() => undefined); // a failed upsert must not wedge the queue; the caller still sees its own rejection
  return run;
}

/** Remove a debate entry from the index by ID. */
async function removeFromDebateIndex(id: string): Promise<void> {
  const entries = await readDebateIndex();
  if (!entries) return;
  const filtered = entries.filter(e => e.id !== id);
  if (filtered.length !== entries.length) await writeDebateIndex(filtered);
}

/**
 * Fast debate listing — reads a single index file instead of every debate JSON.
 * Falls back to full scan (listDebateSessions) and rebuilds the index on first call
 * or when the file count in the tree doesn't match the index (staleness check).
 */
/**
 * t/2725: a cached index whose rows predate the model/turn_count summary fields must be
 * rebuilt — the count-only staleness check below can't detect a schema ADDITION (row count
 * is unchanged), so it would keep serving fieldless rows (Turns/Model render empty).
 */
/** t/1312: a row without `camps` is also stale, except an Ask a Question row (origin_mode 'inquiry'): a full
 *  rebuild carries those over from the index as they are, so counting them would rebuild on every call. */
export function isDebateIndexSchemaStale(cached: unknown[]): boolean {
  // Scan EVERY row, not just cached[0] (t/2892): the upsert path historically wrote rows
  // without turn_count, so an index can be mixed — new rows have it, older upsert rows don't.
  // Key on turn_count only: it is always a number after rebuild/upsert (0 when no transcript),
  // so it never false-triggers a rebuild loop the way an optional `model` would.
  return cached.some(r => {
    const row = r as Record<string, unknown>;
    return !('turn_count' in row) || (row.origin_mode !== 'inquiry' && !('camps' in row));
  });
}

export async function listDebateSessionsMeta(): Promise<unknown[]> {
  if (isAnonymousUser()) { const a = getAnonStore(); return a ? await a.store.listDebatesMeta(a.sessionId) : []; }
  const { backend, dir } = debatesScope();
  const cached = await readDebateIndex();
  if (cached !== null && cached.length > 0) {
    // t/2725: rebuild synchronously on schema drift so this request returns populated fields.
    if (isDebateIndexSchemaStale(cached)) return rebuildDebateIndex();
    // Lightweight staleness check: compare file count from tree with index size.
    // listDirectory() uses the in-memory repoTree — zero API calls.
    try {
      // t/4680: inquiry-debate-* rows now live in this same index (listed, quota-exempt),
      // so the file count this staleness check compares against must include them too —
      // otherwise every cold read would see a permanent count mismatch and loop a
      // background rebuild on every call.
      const files = (await backend.listDirectory(dir))
        .filter(f => isCountedDebateFile(f, dir) || (f.startsWith('inquiry-debate-') && f.endsWith('.json')));
      if (files.length === cached.length) return cached;
      // Count mismatch — rebuild in background, return stale data now for speed
      void rebuildDebateIndex().catch((err) => { log.server.warn({ err }, 'Background debate index rebuild failed'); });
      return cached;
    } catch {
      /* telemetry — silent by design */
      return cached; // tree unavailable — trust the index
    }
  }
  // Cold start: full scan to build the index
  return rebuildDebateIndex();
}

/** Full-scan rebuild of the debate index. */
async function rebuildDebateIndex(): Promise<unknown[]> {
  const summaries = await listDebateSessions();
  const typed = summaries as DebateIndexEntry[];
  await writeDebateIndex(typed).catch((err) => { log.server.warn({ err }, 'Debate index write failed (best-effort)'); });
  return typed;
}

const isCliDebateSource = (f: string): boolean => !f.startsWith('debate-') && f.endsWith('-debate.json');

/** t/3008: the CLI sources of debate `id`. A listing copies one into place and leaves it, so the user's delete has to remove it or the debate comes back.
 *  Removed BEFORE the debate: a failure fails the delete. A source that is not JSON is left (it cannot be copied either); one that cannot be read fails the delete. */
async function deleteCliDebateSources(backend: StorageBackend, dir: string, id: string): Promise<void> {
  for (const scanDir of [dir, inDir(dir, 'cli-runs')]) {
    for (const f of (await backend.listDirectory(scanDir)).filter(isCliDebateSource)) {
      const content = await backend.readFile(inDir(scanDir, f));
      if (content !== null && parsedId(content) === id) await backend.deleteFile(inDir(scanDir, f), { intent: 'user-delete', source: 'deleteDebateSession' });
    }
  }
}
function parsedId(content: string): unknown {
  try { return (JSON.parse(content) as { id?: unknown } | null)?.id; } catch { /* telemetry — silent by design: not JSON, so no scan can copy it */ return undefined; }
}

/** WARN and record a file the scan leaves out. Names only, never contents. */
function warnScanSkip(file: string, why: string): void {
  log.server.warn({ file }, `Debate scan: ${why}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: `Debate scan: ${why}: ${file}` });
}

/**
 * t/2970 (incident), t/3008: this is a READ path. It deletes and moves nothing. The one write is a COPY of a CLI-generated `{slug}-debate.json` to `debate-{id}.json`,
 * when its id is safe and that target does not exist yet; the source stays, and the user's delete removes it. Returns the id to list, or null to leave the file out.
 */
async function settleDebateFile(
  store: ListingStore, dir: string, scanDir: string, file: string, content: string, id: unknown,
): Promise<string | null> {
  if (typeof id !== 'string' || id === '') { warnScanSkip(file, 'a file with no debate id was left in place and not listed'); return null; }
  try { assertSafeId(id, 'debate id'); } catch (err) {
    log.server.warn({ err, file }, 'Debate scan: a file with an unsafe debate id was left in place and not listed');
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: `Debate scan: a file with an unsafe debate id was left in place: ${file}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return null;
  }
  if (file.startsWith('debate-')) {
    if (scanDir === dir && file === `debate-${id}.json`) return id;
    warnScanSkip(file, 'a debate file that is not where its id says was left in place and not listed');
    return null;
  }
  // 'exists' is the normal state of a source already copied; the debate is listed from its own file.
  return (await store.createFile(inDir(dir, `debate-${id}.json`), content)) === 'created' ? id : null;
}

/** t/2992: the error NAME only, never its message: a JSON parse error quotes the user's file. Only unreadable CONTENT is remembered (t/2993);
 *  a read or write that failed for another reason is tried again on the next listing. */
function recordUnreadableDebateFile(scanDir: string, file: string, err: unknown): void {
  const errorName = (err as Error).name ?? 'Error';
  if (err instanceof SyntaxError) unlistableDebateFiles.add(inDir(scanDir, file));
  getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: `Debate scan: a file could not be read: ${file}`, error: { name: errorName, message: 'detail withheld (user content)' } });
}

async function scanDebateFiles(): Promise<DebateIndexEntry[]> {
  const { store, dir } = listingScope(debatesScope());
  const summaries: DebateIndexEntry[] = [];
  const campsOf = await requestTopicCamps();
  const scanDirs = [dir, inDir(dir, 'cli-runs')];

  for (const scanDir of scanDirs) {
    const files = (await store.listDirectory(scanDir))
      .filter(f => f.endsWith('.json') && !isDebateSidecarFile(f) && (f.startsWith('debate-') || isCliDebateSource(f)));
    for (const f of files) {
      try {
        const rawContent = await store.readFile(inDir(scanDir, f));
        if (rawContent === null) continue;
        const raw = JSON.parse(rawContent);
        const id = await settleDebateFile(store, dir, scanDir, f, rawContent, raw.id);
        if (id === null) { unlistableDebateFiles.add(inDir(scanDir, f)); continue; }
        unlistableDebateFiles.delete(inDir(scanDir, f));
        const entry: DebateIndexEntry = {
          id,
          title: raw.title || raw.topic || 'Untitled',
          created_at: raw.created_at || '',
          updated_at: raw.updated_at || raw.created_at || '',
          phase: raw.phase || 'unknown',
          model: raw.debate_model,
          turn_count: (Array.isArray(raw.transcript) ? raw.transcript : [])
            .filter((t: { type?: string }) => t.type === 'statement' || t.type === 'opening').length,
          camps: campsOf(raw.transcript),
        };
        summaries.push(entry);
      } catch (err) {
        log.server.warn({ errorName: (err as Error).name, file: f }, 'Debate scan: a file could not be read or parsed; left in place and not listed');
        recordUnreadableDebateFile(scanDir, f, err);
      }
    }
  }
  return summaries;
}

export async function listDebateSessions(): Promise<unknown[]> {
  // t/4680: anonymous debates already live in one flat per-session directory with no
  // filename-based quota/listing split (AnonymousSessionStore.listDebates lists every
  // file in <session>/debates/ regardless of prefix, and saveDebateSession's anonymous
  // branch ignores excludeFromQuota/listedButExempt entirely) — so "inquiry-debate-*
  // listed, quota-exempt" parity already holds for anon users with no code change here.
  if (isAnonymousUser()) { const a = getAnonStore(); return a ? await a.store.listDebates(a.sessionId) : []; }

  const summaries = await scanDebateFiles();

  // t/4680: inquiry-debate-*.json files are quota-exempt by filename alone (see
  // quotaExemptDebatePath below) but, unlike the pre-t/4680 behavior, ARE listed —
  // t/4678 wants "Ask a Question" debates visible in My Debates, labelled "Question".
  // Back-fill any such file not yet in the index (idempotent by id), then merge the
  // index's inquiry rows into this full-scan result.
  await discoverAndPersistInquiryDebates().catch((err) => {
    log.server.warn({ err }, 'Inquiry debate back-fill failed (best-effort)');
  });
  const indexEntries = (await readDebateIndex()) ?? [];
  for (const entry of indexEntries) {
    if (entry.origin_mode === 'inquiry') summaries.push(entry); // t/1198: an id the scan also found is collapsed below, the richer index row winning the tie
  }

  return dedupeDebateEntries(summaries).sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
}

function extractTitle(raw: Record<string, unknown>): string {
  if (typeof raw.title === 'string' && raw.title) return raw.title;
  const topic = raw.topic as { final?: string; original?: string } | string | undefined;
  if (typeof topic === 'string') return topic;
  if (typeof topic === 'object' && topic) return topic.final ?? topic.original ?? 'Untitled';
  return 'Untitled';
}

/** Build a `DebateIndexEntry`-shaped summary from a raw parsed debate JSON blob,
 *  filling `origin_mode`/`inquiry_id` for Ask a Question debates via the shared
 *  `normalizeDebateOrigin` (t/4679) so a debate is never mislabeled. Single source
 *  of summary-projection logic shared by the full scan, the inquiry back-fill, and
 *  the index upsert on save. */
function summaryFromRaw(id: string, raw: Record<string, unknown>, campsOf: (transcript: unknown) => DebateCamp[]): DebateIndexEntry {
  const transcript = Array.isArray(raw.transcript) ? raw.transcript as { type?: string }[] : [];
  const entry: DebateIndexEntry = {
    id,
    title: extractTitle(raw),
    created_at: (raw.created_at as string) || '',
    updated_at: (raw.updated_at as string) || (raw.created_at as string) || '',
    phase: (raw.phase as string) || 'unknown',
    model: raw.debate_model as string | undefined,
    turn_count: transcript.filter(t => t.type === 'statement' || t.type === 'opening').length,
    camps: campsOf(raw.transcript),
  };
  const normalizedOrigin = normalizeDebateOrigin(raw.origin, raw.inquiryJobId);
  if (normalizedOrigin?.mode === 'inquiry') {
    entry.origin_mode = 'inquiry';
    if (normalizedOrigin.inquiry_id) entry.inquiry_id = normalizedOrigin.inquiry_id;
  }
  return entry;
}

const INQUIRY_DEBATE_PREFIX = 'inquiry-debate-';

/**
 * t/4680: discovers `inquiry-debate-*.json` files under the user's debates dir that
 * aren't yet in the lightweight index (legacy files written before t/4680, or written
 * by any future caller directly) and persists them into the index — idempotent by id,
 * so a second call finds nothing new and re-parses nothing already indexed.
 *
 * Uses `StorageBackend.listDirectory()` — never a raw `fs` scan — so this works
 * identically across backends:
 *   - FilesystemBackend: one `readdir`, local disk, no network cost.
 *   - GitHubAPIBackend: served from the in-memory repoTree cache — zero API calls
 *     (see the staleness-check comment on `listDebateSessionsMeta` above).
 *   - AzureBlobBackend (production/hosted): one "List Blobs" transaction per call —
 *     real network I/O, billed per transaction by Azure. Called once per user per
 *     `listDebateSessions()` invocation — not looped or batched further.
 *
 * A file that fails to parse (corrupt JSON) is skipped with a WARN; the rest of the
 * back-fill continues.
 */
async function discoverAndPersistInquiryDebates(): Promise<{ found: number; added: number }> {
  const { store, dir } = listingScope(debatesScope());
  const userId = getStorageUserId();
  const campsOf = await requestTopicCamps();
  const files = (await store.listDirectory(dir)).filter(f => f.startsWith(INQUIRY_DEBATE_PREFIX) && f.endsWith('.json'));

  const entries = (await readDebateIndex()) ?? [];
  const existingIds = new Set(entries.map(e => e.id));

  const discovered: DebateIndexEntry[] = [];
  for (const f of files) {
    const idFromFile = f.slice(INQUIRY_DEBATE_PREFIX.length, -'.json'.length);
    if (existingIds.has(idFromFile)) continue; // already indexed — idempotent, no re-parse
    try {
      const raw = await store.readFile(inDir(dir, f));
      if (raw === null) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      discovered.push(summaryFromRaw((parsed.id as string) || idFromFile, parsed, campsOf));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-store', level: 'warn',
        message: `Inquiry debate back-fill: legacy file failed to parse — skipped: ${f}`,
        error: { name: (err as Error).name ?? 'Error', message: 'detail withheld (user content)' },
      });
      log.server.warn({ errorName: (err as Error).name, file: f, userId }, 'Inquiry debate back-fill: legacy file failed to parse — skipped');
    }
  }

  if (discovered.length > 0) {
    await writeDebateIndex([...entries, ...discovered]);
  }
  log.server.info({ userId, found: files.length, added: discovered.length },
    `inquiry back-fill user=${userId} found=${files.length} added=${discovered.length}`);
  return { found: files.length, added: discovered.length };
}

/** t/4338/t/4680: inquiry sessions (`saveDebateSession(..., {excludeFromQuota: true})`
 *  or `saveDebateSession(..., {listedButExempt: true})`) are stored under this prefix
 *  instead of `debate-`, so the quota count (`getDebatesQuotaStatus`, filters
 *  `startsWith('debate-')`) skips them structurally — no per-file `origin` read on
 *  every quota check. Unlike pre-t/4680, they ARE listed (see discoverAndPersistInquiryDebates
 *  + the index merge in listDebateSessions above) — filename alone now decides both
 *  quota-exemption AND listedness, no separate `listedButExempt` flag is consulted here. */
function quotaExemptDebatePath(id: string): string {
  return inDir(getDebatesDir(), `${INQUIRY_DEBATE_PREFIX}${id}.json`);
}

/** `code` of the ActionableError loadDebateSession throws when the debate does not exist (t/2248: a writer that must tell not-found from a storage failure). */
export const DEBATE_NOT_FOUND_CODE = 'DEBATE_NOT_FOUND';

export async function loadDebateSession(id: string): Promise<unknown> {
  assertSafeId(id, 'debate id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    const data = a ? await a.store.loadDebate(a.sessionId, id) : null;
    if (data === null) throw new ActionableError({ goal: 'Load debate session', code: DEBATE_NOT_FOUND_CODE, problem: `Debate session not found: ${id}`, location: 'server/fileIO.ts → loadDebateSession (anonymous)', nextSteps: ['Verify the debate ID exists'] });
    return data;
  }
  const { backend } = debatesScope();
  const filePath = inDir(getDebatesDir(), `debate-${id}.json`);
  const raw = await backend.readFile(filePath);
  if (raw !== null) return JSON.parse(raw);

  // t/4338: not found under the normal key — try the quota-exempt key before
  // reporting not-found, so a quota-exempt (e.g. inquiry) session still loads.
  const exemptRaw = await backend.readFile(quotaExemptDebatePath(id));
  if (exemptRaw !== null) return JSON.parse(exemptRaw);

  log.server.info({ backendName: backend.backendName, debateId: id, blobKey: filePath, result: 'not-found' }, 'Debate session not found on backend');
  throw new ActionableError({
    goal: 'Load debate session',
    problem: `Debate session not found: ${id}`,
    code: DEBATE_NOT_FOUND_CODE,
    location: 'server/fileIO.ts → loadDebateSession',
    nextSteps: ['Verify the debate ID exists via listDebateSessions()'],
  });
}

/** Debate quota status for the current (non-anonymous) user — the exact count +
 *  cap the save path enforces. Shared by saveDebateSession and the read-only
 *  GET /api/debates/quota-status pre-check (t/1360) so the pre-check can never
 *  diverge from enforcement (Shared Utility Rule). */
export async function getDebatesQuotaStatus(): Promise<QuotaCheckResult> {
  return checkQuota('debates', await countAllTopics('debates', isCountedDebateFile));
}

/** Shared write-then-map-conflict tail for every versioned save in this
 *  module — one backend.writeFile under baseSha, WRITE_CONFLICT recorded and
 *  mapped to the same typed 409 everywhere, any other error rethrown as-is. */
async function writeVersionedOrThrowConflict(
  backend: StorageBackend, filePath: string, json: string, baseSha: string | undefined, entityId: string, currentVersion: number,
): Promise<void> {
  try {
    await backend.writeFile(filePath, json, { baseSha });
  } catch (err) {
    if (!isWriteConflict(err)) throw err;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'debate-store', level: 'warn',
      message: `Save hit a backend WRITE_CONFLICT (concurrent write detected): ${entityId}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw debateVersionConflict(entityId, currentVersion);
  }
}

async function enforceDebateQuota(): Promise<void> {
  const q = await getDebatesQuotaStatus();
  if (q.allowed) return;
  throw Object.assign(new ActionableError({ goal: 'Save debate session', problem: `Debate quota exceeded (${q.current}/${q.limit})`, location: 'server/fileIO.ts → saveDebateSession', nextSteps: ['Delete existing debates to free space'] }), { statusCode: 429, quotaInfo: q });
}

/**
 * t/4331: layered concurrency check, same shape the delta path (t/1635)
 * established — now closed against true concurrent writes, not just a stale
 * client:
 *  1. Domain check — `opts.expectedVersion` (when supplied) against the
 *     `_saveVersion` read right here. A mismatch is the client having loaded
 *     an old version; 409 immediately, no write attempted.
 *  2. Storage check — the write is conditioned on `baseSha` from the SAME
 *     `readFileWithVersion()` read used for the domain check, so a write
 *     landing between this read and this write (a race `expectedVersion`
 *     alone can't see, since no two in-flight requests observe the same
 *     stale version through two different checks) is caught atomically by
 *     the backend's own precondition (GitHub SHA / Blob's atomic `ifMatch`,
 *     t/4191) and mapped to the identical 409.
 * `opts.expectedVersion` omitted preserves today's unconditional-overwrite
 * behavior for back-compat, logging a once-per-user WARN so renderer
 * adoption is visible (condition 3; follow-up ticket makes it mandatory once
 * the WARN count is zero for 7 days).
 *
 * `opts.excludeFromQuota` (t/4338, CL review on #3511) and `opts.listedButExempt`
 * (t/4680, TL review t/4680#2) both store the session under
 * `inquiry-debate-<id>.json` instead of `debate-<id>.json` — the quota count
 * (`getDebatesQuotaStatus`, filters `startsWith('debate-')`) skips that prefix
 * structurally, so neither ever consumes a debate slot. They are mutually
 * exclusive (passing both throws) because historically `excludeFromQuota` also
 * hid the session from the user's debate list; as of t/4680 that hiding is
 * gone — inquiry-debate-* sessions ARE listed (t/4678: "Ask a Question" debates
 * should appear in My Debates, labelled "Question") via the index merge in
 * `listDebateSessions`/`discoverAndPersistInquiryDebates` above. `loadDebateSession`
 * still finds the session via its own fallback, so a direct-by-id load (e.g.
 * "View raw run") works unchanged either way.
 */
function validateSaveOptions(opts?: { excludeFromQuota?: boolean; listedButExempt?: boolean }): void {
  if (opts?.excludeFromQuota && opts?.listedButExempt) {
    throw new ActionableError({
      goal: 'Save a quota-exempt debate session',
      problem: '`excludeFromQuota` and `listedButExempt` were both set — conflicting options (t/4680)',
      location: 'server/storage/debateStore.ts → saveDebateSession',
      nextSteps: ['Pass exactly one of `excludeFromQuota` or `listedButExempt`, not both.'],
    });
  }
}

export async function saveDebateSession(
  clientSession: unknown, caller: string,
  opts?: { expectedVersion?: number; mustNotExist?: boolean; excludeFromQuota?: boolean; listedButExempt?: boolean },
): Promise<{ newVersion: number }> {
  validateSaveOptions(opts);
  // t/2243 (TL p/32#749, p/32#751): the server-owned fields (lead image, round titles) are never taken from the caller's session. Anonymous debates
  // have none; a stored debate's are carried over below from the copy read under the versioned write. There is no option to switch this off:
  // the server's own writers use saveServerOwnedFields.
  let session = keepStoredServerOwnedFields(clientSession, null);
  const s = session as { id: string; title?: string; topic?: { final?: string; original?: string }; created_at?: string; updated_at?: string; phase?: string; _saveVersion?: number };
  assertSavableDebateId(s.id);
  if (isAnonymousUser()) {
    // t/4680: anon debates have no filename-based quota/listing split (see the
    // listDebateSessions comment above) — excludeFromQuota/listedButExempt are
    // no-ops here by design, not an oversight.
    const a = getAnonStore();
    if (a) {
      await a.store.saveDebate(a.sessionId, session);
      // t/1108: where the file landed and whether it is there now (names and counts only).
      const st = await a.store.debateFileState(a.sessionId, s.id);
      log.server.info({ debateId: s.id, relPath: st.relPath, bytes: st.bytes, existsAfterWrite: st.exists }, 'Anonymous debate saved (t/1108)');
      if (!st.exists) log.server.warn({ debateId: s.id, relPath: st.relPath }, 'Anonymous debate file is missing right after a successful write (t/1108)');
    } else {
      // t/1108: this used to return success silently. The save is skipped, so say so.
      log.server.warn(
        { debateId: s.id, anonymousSessionIdPresent: getAnonymousSessionId() !== undefined, storePresent: getAnonymousSessionStore() !== null },
        'Anonymous debate save skipped: no verified anonymous session id or no anonymous store (t/1108)',
      );
    }
    return { newVersion: (s._saveVersion ?? 0) + 1 };
  }
  const isInquiryExempt = Boolean(opts?.excludeFromQuota || opts?.listedButExempt);
  const { backend } = debatesScope();
  const campsOf = await requestTopicCamps();
  const debatePath = isInquiryExempt ? quotaExemptDebatePath(s.id) : inDir(getDebatesDir(), `debate-${s.id}.json`);
  const { existing, currentVersion } = await resolveVersionedWrite(backend, debatePath, s.id, 'debate', opts);
  if (existing === null && !isInquiryExempt) await enforceDebateQuota();
  // Only "not found" (existing === null) is a new debate; a read that failed has already thrown above, and a stored copy that cannot be parsed refuses the save.
  session = keepStoredServerOwnedFields(clientSession, existing === null ? null : parseStoredForCarryOver(existing.content, s.id));
  const newVersion = resolveSaveVersion(session as Record<string, unknown>, currentVersion, opts !== undefined);
  const bodyToWrite = opts !== undefined ? { ...(session as object), _saveVersion: newVersion } : session;
  const { json, hadError, errorMessage } = safeSerialize(bodyToWrite, 2);
  if (hadError) {
    log.server.warn({ debateId: s.id, errorMessage }, 'Debate session serialized with sanitizing replacer — non-serializable fields stripped');
  }
  await writeVersionedOrThrowConflict(backend, debatePath, json, existing ? existing.version : '', s.id, currentVersion);
  log.server.info({ caller, debateId: s.id, backendName: backend.backendName, blobKey: debatePath, bytes: json.length, writeAck: true }, 'Debate session saved');
  // t/4680: the index is now maintained for EVERY session, including
  // inquiry-debate-* ones — they are listed, not hidden, as of this ticket.
  void upsertDebateIndex(buildDebateIndexEntry(s.id, { ...(session as DebateSession), _saveVersion: newVersion }, campsOf))
    .catch((err) => { log.server.warn({ err }, 'Debate index upsert failed (best-effort)'); });
  return { newVersion };
}

function parseStoredForCarryOver(content: string, debateId: string): unknown {
  try { return JSON.parse(content); } catch (err) {
    log.server.warn({ debateId, err: String(err) }, 'Stored debate cannot be parsed: save refused so its server-owned fields are not erased (t/2243)');
    throw Object.assign(new ActionableError({
      goal: 'Save debate session', problem: `The stored debate ${debateId} cannot be read, so its server-owned fields cannot be kept`,
      location: 'server/storage/debateStore.ts → saveDebateSession', nextSteps: ['Repair or restore the stored debate file, then retry the save.'],
    }), { statusCode: 500 });
  }
}

/** How old a `fetch-failed` lead image attempt must be before it counts as stale (lib/debate leadImagePickInput treats it as due again at 24 h). */
const STALE_FETCH_FAILED_MS = 24 * 60 * 60 * 1000;

/** True only for the `lead_image_attempt` field of a debate that has NO `lead_image` and whose stored attempt is a `fetch-failed` one of 24 h or more. Never a `lead_image`, never `no-match`, `stored` or `disabled`. */
export function isStaleFetchFailedAttempt(field: string, stored: Record<string, unknown>, now: number = Date.now()): boolean {
  if (field !== 'lead_image_attempt' || stored.lead_image !== undefined) return false;
  const a = stored.lead_image_attempt;
  if (a === null || typeof a !== 'object' || Array.isArray(a)) return false;
  const { outcome, at } = a as { outcome?: unknown; at?: unknown };
  const t = typeof at === 'string' ? Date.parse(at) : NaN;
  return outcome === 'fetch-failed' && Number.isFinite(t) && now - t >= STALE_FETCH_FAILED_MS;
}

export type ServerOwnedFieldValues = Partial<Record<(typeof SERVER_OWNED_DEBATE_FIELDS)[number], unknown>>;

/**
 * The trusted write (t/2243, TL p/32#751): sets ONLY the server-owned fields of a stored debate (lead image, round titles), nothing else of the
 * session. Imported only by the server's own writers (the lead-image and round-titles passes), never by a route that takes a client body. A field
 * whose value is `undefined` is left as stored; any key outside the four is ignored. The first attempt must find `expectedVersion` stored; if a
 * write lands between the read and the write, ONE retry re-reads and applies the same fields to the newest copy (a client cannot change these
 * fields, so there is nothing of theirs to lose). A debate that does not exist throws DEBATE_NOT_FOUND.
 */
export async function saveServerOwnedFields(
  debateId: string, fields: ServerOwnedFieldValues, expectedVersion: number,
): Promise<{ newVersion: number }> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) {
    throw new ActionableError({ goal: 'Save server-owned debate fields', problem: 'Anonymous debates have no server-owned fields', location: 'server/storage/debateStore.ts → saveServerOwnedFields', nextSteps: ['Do not call this for an anonymous user.'] });
  }
  const { backend } = debatesScope();
  const campsOf = await requestTopicCamps();
  for (let attempt = 1; ; attempt++) {
    let filePath = inDir(getDebatesDir(), `debate-${debateId}.json`);
    let existing = await readWithVersionOrFallback(backend, filePath);
    if (existing === null) { filePath = quotaExemptDebatePath(debateId); existing = await readWithVersionOrFallback(backend, filePath); }
    if (existing === null) {
      throw new ActionableError({ goal: 'Save server-owned debate fields', code: DEBATE_NOT_FOUND_CODE, problem: `Debate session not found: ${debateId}`, location: 'server/storage/debateStore.ts → saveServerOwnedFields', nextSteps: ['Verify the debate ID exists'] });
    }
    const stored = parseStoredForCarryOver(existing.content, debateId) as Record<string, unknown>;
    const currentVersion = typeof stored._saveVersion === 'number' ? stored._saveVersion : 0;
    if (attempt === 1 && currentVersion !== expectedVersion) throw debateVersionConflict(debateId, currentVersion);
    // The retry recheck (t/2296 item 10): after a lost race, a field another pass wrote in between is kept, never overwritten; nothing left to write means no write.
    // t/2365: the one thing a retry may replace is a STALE `fetch-failed` attempt (24 h or more old, no image stored): lib treats it as due again, so a new attempt or image must be able to follow it.
    const toWrite = SERVER_OWNED_DEBATE_FIELDS.filter(f => fields[f] !== undefined && (attempt === 1 || stored[f] === undefined || isStaleFetchFailedAttempt(f, stored)));
    if (toWrite.length === 0) {
      log.server.warn({ debateId }, 'Server-owned fields already present after a lost race: nothing to write (t/2296)');
      return { newVersion: currentVersion };
    }
    const merged: Record<string, unknown> = { ...stored, _saveVersion: currentVersion + 1 };
    for (const f of toWrite) merged[f] = fields[f];
    const { json } = safeSerialize(merged, 2);
    try {
      await writeVersionedOrThrowConflict(backend, filePath, json, existing.version, debateId, currentVersion);
    } catch (err) {
      if (attempt === 1 && (err as { code?: string } | null)?.code === 'version_conflict') {
        log.server.warn({ debateId }, 'Server-owned fields write lost a race: re-reading once (t/2243)');
        continue;
      }
      throw err;
    }
    log.server.info({ debateId, backendName: backend.backendName, newVersion: currentVersion + 1 }, 'Server-owned debate fields saved');
    void upsertDebateIndex(buildDebateIndexEntry(debateId, merged as unknown as DebateSession, campsOf)).catch((err) => { log.server.warn({ err }, 'Debate index upsert failed (best-effort)'); });
    return { newVersion: currentVersion + 1 };
  }
}

/** Build the typed 409 version-conflict error carrying the server's current
 *  `_saveVersion` (null when no stored session exists). The client maps this to
 *  a re-read + full PUT, so a missing blob self-heals on the next save. */
function debateVersionConflict(debateId: string, currentVersion: number | null): ActionableError {
  return Object.assign(new ActionableError({
    goal: 'Apply an incremental debate-save delta to the stored session',
    problem: currentVersion === null
      ? `No stored debate session found for delta apply: ${debateId}`
      : `Delta baseVersion does not match the stored _saveVersion (${currentVersion}) for debate ${debateId}`,
    location: 'server/fileIO.ts → applyDebateDeltaToStorage',
    nextSteps: ['Re-read the full session, recompute against the returned currentVersion, and retry as a full PUT.'],
  }), { statusCode: 409, code: 'version_conflict', currentVersion });
}

/** t/4331: a backend `WRITE_CONFLICT` means a write landed between our own
 *  `readFileWithVersion()` and our `writeFile({baseSha})` — a true concurrent
 *  race, not just a client holding a stale `_saveVersion`. Each call site
 *  records the detection itself (ADR-003 requires the record() call literally
 *  in the catch, not hidden behind a helper) before converting to the same
 *  typed 409 `debateVersionConflict` throws. */
function isWriteConflict(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === 'WRITE_CONFLICT';
}

// t/4331 condition 3: per-user, once-per-process WARN when a full-PUT save
// arrives with no expectedVersion, so adoption of the renderer change is
// visible in logs before expectedVersion is made mandatory (follow-up ticket).
const warnedMissingExpectedVersion = new Set<string>();
function warnOnceIfNoExpectedVersion(kind: string, userId: string, hasExpectedVersion: boolean): void {
  if (hasExpectedVersion || warnedMissingExpectedVersion.has(`${kind}:${userId}`)) return;
  warnedMissingExpectedVersion.add(`${kind}:${userId}`);
  log.server.warn({ kind, userId }, `${kind} save arrived with no expectedVersion — unconditional-overwrite back-compat path (t/4331)`);
}

/** t/4331: a caller that passes `opts` (`expectedVersion` or `mustNotExist`)
 *  is participating in the server-owned versioning contract — `_saveVersion`
 *  is bumped and stamped server-side regardless of what the body says. A
 *  caller that omits `opts` entirely gets today's exact back-compat
 *  behavior: whatever `_saveVersion` is already in the body is written
 *  through unchanged (the atomicity fix above still applies either way —
 *  this only controls who owns the version NUMBER, not whether the write is
 *  safe). */
function resolveSaveVersion(body: Record<string, unknown>, currentVersion: number, participatesInVersioning: boolean): number {
  if (participatesInVersioning) return currentVersion + 1;
  const bodyVersion = body._saveVersion;
  return typeof bodyVersion === 'number' ? bodyVersion : currentVersion + 1;
}

/** `StorageBackend.readFileWithVersion` is optional (test/mock backends may
 *  not implement it). When it's absent, `version` comes back `undefined` —
 *  passed straight through as `{baseSha: undefined}` on a write, which is
 *  indistinguishable from omitting `baseSha` entirely (no precondition),
 *  preserving today's unconditional-overwrite behavior rather than
 *  misreporting "must not exist" for content that's actually there. Existence
 *  itself still comes from the ordinary `readFile`, so the `baseSha: ''`
 *  (must-not-exist) case is unaffected either way. */
async function readWithVersionOrFallback(
  backend: StorageBackend, filePath: string,
): Promise<{ content: string; version: string | undefined } | null> {
  if (backend.readFileWithVersion) return backend.readFileWithVersion(filePath);
  const content = await backend.readFile(filePath);
  return content === null ? null : { content, version: undefined };
}

/**
 * t/4331 (+ TL p/799#1 cross-coordination with t/4338): shared prelude for
 * every versioned save — one `readFileWithVersion` read backing both the
 * domain check and the storage precondition (`existing.version` as `baseSha`)
 * the caller writes under. Throws the domain conflict itself; callers only
 * need the storage-level WRITE_CONFLICT mapping around their own `writeFile`.
 *
 * `opts.mustNotExist` is a genuine *create*: t/4338's inquiry persistence is
 * creating a new entity, not holding a possibly-stale version of an existing
 * one, so it must never trip the "no expectedVersion" WARN (that WARN tracks
 * un-migrated UPDATE callers, not legitimate creates) — and it conflicts if
 * the id is already taken, rather than silently overwriting it.
 */
async function resolveVersionedWrite(
  backend: StorageBackend, filePath: string, entityId: string, kind: string,
  opts?: { expectedVersion?: number; mustNotExist?: boolean },
): Promise<{ existing: { content: string; version: string | undefined } | null; currentVersion: number }> {
  const existing = await readWithVersionOrFallback(backend, filePath);
  const currentVersion = existing ? ((JSON.parse(existing.content) as { _saveVersion?: number })._saveVersion ?? 0) : 0;
  if (opts?.mustNotExist) {
    if (existing !== null) throw debateVersionConflict(entityId, currentVersion);
    return { existing, currentVersion };
  }
  warnOnceIfNoExpectedVersion(kind, getStorageUserId(), opts?.expectedVersion !== undefined);
  if (opts?.expectedVersion !== undefined && opts.expectedVersion !== currentVersion) {
    throw debateVersionConflict(entityId, existing ? currentVersion : null);
  }
  return { existing, currentVersion };
}

/**
 * Version-aware read-merge-write for an incremental debate save (t/1635).
 *
 * Reads the stored session, checks its `_saveVersion` (absent ⇒ 0) against
 * `delta.baseVersion`, and on an exact match applies the shared pure merge
 * (`applyDebateDelta`, t/1634), writes the full merged blob, and returns the
 * bumped `{ newVersion }`. On any mismatch — or when no stored session exists —
 * throws a typed 409 carrying `currentVersion` so the client falls back to a
 * full PUT. Azure Blob has no partial write: the whole merged blob is still
 * written; the win is the client→server *upload* size only.
 *
 * The current user (real, anonymous, or `_local`) is resolved from
 * AsyncLocalStorage context exactly as `saveDebateSession` does — no userId
 * param. Anonymous sessions merge-and-mirror through the same anon store, so
 * anonymous callers pay the same uplink saving (the entire point of the delta).
 */
async function applyDeltaAnon(delta: DebateDelta): Promise<{ newVersion: number }> {
  const a = getAnonStore();
  const loaded = a ? await a.store.loadDebate(a.sessionId, delta.debateId) : null;
  if (loaded === null || a === null) throw debateVersionConflict(delta.debateId, null);
  const existing = loaded as DebateSession;
  const currentVersion = existing._saveVersion ?? 0;
  if (delta.baseVersion !== currentVersion) throw debateVersionConflict(delta.debateId, currentVersion);
  const merged = applyDebateDelta(existing, delta);
  await a.store.saveDebate(a.sessionId, merged);
  return { newVersion: merged._saveVersion ?? 0 };
}

function buildDebateIndexEntry(id: string, merged: DebateSession, campsOf: (transcript: unknown) => DebateCamp[]): DebateIndexEntry {
  // t/4680: delegates to summaryFromRaw (same projection the full scan and the
  // inquiry back-fill use) so upsert-written rows also carry origin_mode/inquiry_id —
  // else "Ask a Question" debates saved through this path would lose the "Question"
  // badge (t/2892's same mirroring concern, extended to the new fields).
  return summaryFromRaw(id, merged as unknown as Record<string, unknown>, campsOf);
}

export async function applyDebateDeltaToStorage(delta: DebateDelta): Promise<{ newVersion: number }> {
  assertSafeId(delta.debateId, 'debate id');

  if (isAnonymousUser()) return applyDeltaAnon(delta);

  const { backend } = debatesScope();
  const campsOf = await requestTopicCamps();
  const debatePath = inDir(getDebatesDir(), `debate-${delta.debateId}.json`);
  // t/4331 condition 2: readFileWithVersion (not readFile) so the baseSha
  // passed to writeFile below comes from the SAME read the _saveVersion
  // business check uses — two concurrent deltas at the same baseVersion both
  // pass this compare, but only one write's baseSha can still match at write
  // time; the backend's own atomic precondition (t/4191) catches the other.
  const existingWithVersion = await readWithVersionOrFallback(backend, debatePath);
  if (existingWithVersion === null) throw debateVersionConflict(delta.debateId, null);
  const existing = JSON.parse(existingWithVersion.content) as DebateSession;
  const currentVersion = existing._saveVersion ?? 0;
  if (delta.baseVersion !== currentVersion) throw debateVersionConflict(delta.debateId, currentVersion);

  const merged = applyDebateDelta(existing, delta);
  const { json, hadError, errorMessage } = safeSerialize(merged, 2);
  if (hadError) {
    log.server.warn({ debateId: delta.debateId, errorMessage }, 'Delta-merged debate session serialized with sanitizing replacer — non-serializable fields stripped');
  }
  await writeVersionedOrThrowConflict(backend, debatePath, json, existingWithVersion.version, delta.debateId, currentVersion);
  void upsertDebateIndex(buildDebateIndexEntry(delta.debateId, merged, campsOf))
    .catch((err) => { log.server.warn({ err }, 'Debate index upsert failed (best-effort)'); });

  return { newVersion: merged._saveVersion ?? 0 };
}

export async function deleteDebateSession(id: string): Promise<void> {
  assertSafeId(id, 'debate id');
  if (isAnonymousUser()) { const a = getAnonStore(); if (a) await a.store.deleteDebate(a.sessionId, id); return; }
  const { backend } = debatesScope();
  await deleteCliDebateSources(backend, getDebatesDir(), id);
  const by = { intent: 'user-delete', source: 'deleteDebateSession' } as const;
  await backend.deleteFile(inDir(getDebatesDir(), `debate-${id}.json`), by);
  // t/4680: a session may have been stored under the inquiry-debate-* prefix
  // (excludeFromQuota or listedButExempt) — delete that path too; no-op if absent,
  // since deleteFile is itself a no-op for a missing file (StorageBackend contract).
  await backend.deleteFile(quotaExemptDebatePath(id), by);
  await backend.deleteFile(inDir(getDebatesDir(), `debate-${id}-glossary.json`), by); // t/1528: the admin glossary goes with its debate
  // t/2993: the comments go with the debate too. The debate is already gone, so a failure here is reported and does not fail the delete.
  await backend.deleteFile(inDir(getDebatesDir(), `debate-${id}-comments.json`), by).catch((err: unknown) => {
    log.server.warn({ err, debateId: id }, 'Debate deleted, but its comments file could not be deleted');
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-store', level: 'warn', message: `Debate deleted, but its comments file could not be deleted: ${id}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  });
  await deleteLeadImages(backend, getDebatesDir(), id, by); // t/2248: the stored lead image goes with its debate (TL p/50#407)
  // removeFromDebateIndex matches purely by id, so it works for either prefix.
  void removeFromDebateIndex(id).catch((err) => { log.server.warn({ err, debateId: id }, 'Debate index removal failed (best-effort)'); });
}

export async function loadDebateComments(debateId: string): Promise<unknown> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    return (await a?.store.loadDebateComments(a.sessionId, debateId)) ?? { _schema_version: '1', debateId, comments: [], _saveVersion: 0 };
  }
  const { backend } = debatesScope();
  const filePath = inDir(getDebatesDir(), `debate-${debateId}-comments.json`);
  const raw = await backend.readFile(filePath);
  if (raw === null) {
    return { _schema_version: '1', debateId, comments: [], _saveVersion: 0 };
  }
  return JSON.parse(raw);
}

/** t/4331/condition 5: `_saveVersion` is a new field on comments — absent
 *  means 0, same convention as debate/chat sessions. Layered concurrency
 *  check identical to `saveDebateSession` (domain check + atomic `baseSha`). */
export async function saveDebateComments(
  debateId: string, data: unknown, opts?: { expectedVersion?: number; mustNotExist?: boolean },
): Promise<{ newVersion: number }> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    if (a) await a.store.saveDebateComments(a.sessionId, debateId, data);
    return { newVersion: ((data as { _saveVersion?: number })._saveVersion ?? 0) + 1 };
  }
  const { backend } = debatesScope();
  const filePath = inDir(getDebatesDir(), `debate-${debateId}-comments.json`);
  const { existing, currentVersion } = await resolveVersionedWrite(backend, filePath, debateId, 'debate-comments', opts);
  const newVersion = resolveSaveVersion(data as Record<string, unknown>, currentVersion, opts !== undefined);
  const bodyToWrite = opts !== undefined ? { ...(data as object), _saveVersion: newVersion } : data;
  const json = JSON.stringify(bodyToWrite, null, 2);
  await writeVersionedOrThrowConflict(backend, filePath, json, existing ? existing.version : '', debateId, currentVersion);
  return { newVersion };
}

// ── Debate glossary admin layer (t/1528, t/1524 B) ──

export interface GlossaryWriteOpts {
  /** The version the caller last read (a number, like comments). A mismatch is the 409 (SO condition 8). */
  expectedVersion: number;
  /** Admin stable id, stamped on every new or changed entry and on the file; stripped from non-admin reads (condition 9). */
  actor: string;
  /** The debate's transcript length, to bound source_turns when the caller has the debate. */
  turnCount?: number;
  /** Accept organization, vocabulary and lineage links. Default false. The caller passes its per-request flag read; the store never reads config. */
  allowNonEntityLinks?: boolean;
}

/**
 * ONE helper for the glossary admin file, by (dir, id): the user-dir functions below and Community's community-dir variant
 * (t/1534, community/debates/debate-<id>-glossary.json) both call it, so the file name, the versioning, the validation and
 * the audit stamping exist once. A missing file reads as an empty glossary at version 0. A regenerated synthesis never
 * touches this file: nothing in saveDebateSession or the delta path writes it.
 */
export async function readGlossaryFile(
  backend: StorageBackend, dir: string, debateId: string, opts: { forAdmin: boolean },
): Promise<GlossaryFile> {
  assertSafeId(debateId, 'debate id');
  const raw = await backend.readFile(inDir(dir, `debate-${debateId}-glossary.json`));
  const g = raw === null ? emptyGlossary(debateId) : JSON.parse(raw) as GlossaryFile;
  return opts.forAdmin ? g : stripAdminFields(g);
}

export async function writeGlossaryFile(
  backend: StorageBackend, dir: string, debateId: string, data: unknown, opts: GlossaryWriteOpts,
): Promise<{ newVersion: number; glossary: GlossaryFile }> {
  assertSafeId(debateId, 'debate id');
  if (typeof opts.actor !== 'string' || opts.actor === '') throw invalidGlossaryError(debateId, ['an admin actor is required to write a glossary']);
  const nowIso = new Date().toISOString();
  const checked = validateForWrite(data, debateId, nowIso, { turnCount: opts.turnCount, allowNonEntityLinks: opts.allowNonEntityLinks });
  if (!checked.ok) throw invalidGlossaryError(debateId, checked.problems);
  const filePath = inDir(dir, `debate-${debateId}-glossary.json`);
  const { existing, currentVersion } = await resolveVersionedWrite(backend, filePath, debateId, 'debate-glossary', { expectedVersion: opts.expectedVersion });
  const previous = existing ? JSON.parse(existing.content) as GlossaryFile : null;
  const newVersion = currentVersion + 1;
  const stamped = { ...stampAudit(previous, checked.glossary, opts.actor, nowIso), _saveVersion: newVersion };
  await writeVersionedOrThrowConflict(backend, filePath, JSON.stringify(stamped, null, 2), existing ? existing.version : '', debateId, currentVersion);
  return { newVersion, glossary: stamped };
}

/** The signed-in, desktop and anonymous glossary read for the current user's own debate. `forAdmin` is required on purpose. */
export async function loadDebateGlossary(debateId: string, opts: { forAdmin: boolean }): Promise<GlossaryFile> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    const stored = a ? await a.store.loadDebateGlossary(a.sessionId, debateId) : null;
    const g = (stored as GlossaryFile | null) ?? emptyGlossary(debateId);
    return opts.forAdmin ? g : stripAdminFields(g);
  }
  return readGlossaryFile(debatesScope().backend, getDebatesDir(), debateId, opts);
}

/** Returns the stamped file it wrote (the same object, in both branches), so a route needs no read-back that could fail after the write landed or be a later writer's file (t/1606). */
export async function saveDebateGlossary(debateId: string, data: unknown, opts: GlossaryWriteOpts): Promise<{ newVersion: number; glossary: GlossaryFile }> {
  assertSafeId(debateId, 'debate id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    if (!a) throw invalidGlossaryError(debateId, ['no anonymous session to write the glossary to']);
    const nowIso = new Date().toISOString();
    const checked = validateForWrite(data, debateId, nowIso, { turnCount: opts.turnCount, allowNonEntityLinks: opts.allowNonEntityLinks });
    if (!checked.ok) throw invalidGlossaryError(debateId, checked.problems);
    const stored = await a.store.loadDebateGlossary(a.sessionId, debateId) as GlossaryFile | null;
    const currentVersion = stored?._saveVersion ?? 0;
    if (opts.expectedVersion !== currentVersion) throw debateVersionConflict(debateId, stored ? currentVersion : null);
    const newVersion = currentVersion + 1;
    const glossary: GlossaryFile = { ...stampAudit(stored, checked.glossary, opts.actor, nowIso), _saveVersion: newVersion };
    await a.store.saveDebateGlossary(a.sessionId, debateId, glossary);
    return { newVersion, glossary };
  }
  return writeGlossaryFile(debatesScope().backend, getDebatesDir(), debateId, data, opts);
}

// ── Chat sessions ──

function chatsScope(): UserStoreScope {
  return userStoreScope(getStorageUserId(), 'chats', getUserContentBackend);
}

export async function listChatSessions(): Promise<unknown[]> {
  if (isAnonymousUser()) { const a = getAnonStore(); return a ? await a.store.listChats(a.sessionId) : []; }
  const { store, dir } = listingScope(chatsScope());
  const files = (await store.listDirectory(dir)).filter(f => f.startsWith('chat-') && f.endsWith('.json'));
  const summaries: ({ id: string; title: string; created_at: string; updated_at: string; mode: string; pover: string } & ChatTitleFields)[] = [];
  for (const f of files) {
    try {
      const raw = await store.readFile(inDir(dir, f));
      if (raw === null) continue;
      const parsed = JSON.parse(raw);
      summaries.push({
        id: parsed.id,
        title: parsed.title || 'Untitled',
        created_at: parsed.created_at || '',
        updated_at: parsed.updated_at || parsed.created_at || '',
        mode: parsed.mode || '',
        pover: parsed.pover || '',
        ...chatTitleFields(parsed),
      });
    } catch { /* telemetry — silent by design;  skip */ }
  }
  return summaries.sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
}

export async function loadChatSession(id: string): Promise<unknown> {
  assertSafeId(id, 'chat id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    const data = a ? await a.store.loadChat(a.sessionId, id) : null;
    if (data === null) throw new ActionableError({ goal: 'Load chat session', problem: `Chat session not found: ${id}`, location: 'server/fileIO.ts → loadChatSession (anonymous)', nextSteps: ['Verify the chat ID exists'] });
    return data;
  }
  const { backend, dir } = chatsScope();
  const raw = await backend.readFile(inDir(dir, `chat-${id}.json`));
  if (raw === null) throw new ActionableError({
    goal: 'Load chat session',
    problem: `Chat session not found: ${id}`,
    location: 'server/fileIO.ts → loadChatSession',
    nextSteps: ['Verify the chat ID exists via listChatSessions()'],
  });
  return JSON.parse(raw);
}

/** t/4331: same layered concurrency check as `saveDebateSession`. */
export async function saveChatSession(session: unknown, opts?: { expectedVersion?: number; mustNotExist?: boolean }): Promise<{ newVersion: number }> {
  const s = session as { id: string; _saveVersion?: number };
  assertSafeId(s.id, 'chat id');
  if (isAnonymousUser()) {
    const a = getAnonStore();
    if (a) await a.store.saveChat(a.sessionId, session);
    return { newVersion: (s._saveVersion ?? 0) + 1 };
  }
  const { backend, dir } = chatsScope();
  const chatPath = inDir(dir, `chat-${s.id}.json`);
  const { existing, currentVersion } = await resolveVersionedWrite(backend, chatPath, s.id, 'chat', opts);
  if (existing === null) {
    const q = checkQuota('chats', await countAllTopics('chats', f => f.startsWith('chat-') && f.endsWith('.json')));
    if (!q.allowed) {
      throw Object.assign(new ActionableError({ goal: 'Save chat session', problem: `Chat quota exceeded (${q.current}/${q.limit})`, location: 'server/fileIO.ts → saveChatSession', nextSteps: ['Delete existing chats to free space'] }), { statusCode: 429, quotaInfo: q });
    }
  }
  const newVersion = resolveSaveVersion(session as Record<string, unknown>, currentVersion, opts !== undefined);
  const bodyToWrite = opts !== undefined ? { ...(session as object), _saveVersion: newVersion } : session;
  const json = JSON.stringify(bodyToWrite, null, 2);
  await writeVersionedOrThrowConflict(backend, chatPath, json, existing ? existing.version : '', s.id, currentVersion);
  return { newVersion };
}

export async function deleteChatSession(id: string): Promise<void> {
  assertSafeId(id, 'chat id');
  if (isAnonymousUser()) { const a = getAnonStore(); if (a) await a.store.deleteChat(a.sessionId, id); return; }
  const { backend, dir } = chatsScope();
  await backend.deleteFile(inDir(dir, `chat-${id}.json`), { intent: 'user-delete', source: 'deleteChatSession' });
}
