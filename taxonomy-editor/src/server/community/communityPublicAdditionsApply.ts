// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1838 step 2 (PI D-121; the final go on the frozen list is the Tech Lead's): the WRITE of the public additions onto the already
 * published community debates, bound to a frozen list.
 *
 *   freezePublicAdditions   READ-ONLY. Builds the frozen record: per debate the sha256 of its stored bytes, the sha256 of the additions it
 *                           would get, and their keys; plus the sha256 of the published taxonomy ids used. The record's own sha256 is the
 *                           "go hash" the operator must pass to apply.
 *   applyPublicAdditions    For each frozen debate: re-derive, and write ONLY if the stored bytes still hash to the frozen value, the
 *                           additions still hash to the frozen value, and the blob round-trips (JSON.stringify(parse(raw), null, 2) === raw).
 *                           Adds the keys the debate lacks; nothing else changes (updated_at, community_metadata untouched). Compare-and-swap
 *                           write; the prior bytes are saved to the prior dir BEFORE the write; the item is re-read and checked (equal to
 *                           before except the added keys, which equal the additions, and shown by the public projection). One failed
 *                           check stops the run and puts that item back.
 *   rollbackPublicAdditions Puts each written item back from its saved prior bytes, only if it is still at the version the apply wrote.
 *   recountPublicAdditions  READ-ONLY. Re-derives the frozen ids: after an apply every one is already_complete.
 *
 * Output is ids, outcomes and counts only. Degraded debates (public_additions_degraded) are not handled here: the freeze refuses them.
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { isDeepStrictEqual } from 'util';
import type { StorageBackend } from '../storage/storageBackend.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { assertSafeId } from '../storage/fileIO.js';
import { projectStoredForRead, readCommunityFileWithVersion } from './community.js';
import { restoreCommunityDebateRaw } from './communityGlossaryWrite.js';
import type { PublishedIds } from './debatePublicAdditions.js';
import { classifyWithAdditions, loadSources } from './communityPublicAdditionsPlan.js';
import { communityDebateIdFromFile } from './debateItemFile.js';

type Rec = Record<string, unknown>;
const LOCATION = 'communityPublicAdditionsApply';
const DEBATES_DIR = 'community/debates';
const SUBMISSIONS_DIR = 'community/_submissions';
export const RECORDS_FILE = 'public-additions-records.json';

export const sha256 = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
/** Order-independent digest of the published taxonomy ids the projection was run with. */
export const idsSha256 = (ids: ReadonlySet<string>): string => sha256(JSON.stringify([...ids].sort()));

export interface FrozenItem { id: string; priorSha256: string; additionsSha256: string; keys: string[] }
/** `publishedIdsSource`: where the published-ids file came from (a label the operator gives; the go names it). */
export interface FrozenRecord { version: 1; generatedAt: string; publishedIdsSha256: string; publishedIdsSource?: string; items: FrozenItem[] }

function refuse(problem: string): ActionableError {
  return new ActionableError({ goal: 'Backfill the public additions of published community debates', problem, location: LOCATION, nextSteps: ['Re-run the freeze and get a new go for the new frozen record'] });
}

interface Loaded { id: string; raw: string; version: string; stored: Rec; additions: Rec; status: string; wouldAdd: string[]; roundTrips: boolean }

/** Reads one debate and derives its additions. Null when the blob is gone or unreadable. */
async function loadOne(backend: StorageBackend, id: string, byOriginal: Map<string, Rec[]>, published: PublishedIds): Promise<Loaded | null> {
  const read = await readCommunityFileWithVersion(backend, path.join(DEBATES_DIR, `debate-${id}.json`));
  if (read === null) return null;
  let stored: Rec;
  try {
    const v = JSON.parse(read.content) as unknown;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    stored = v as Rec;
  } catch (err) {
    log.server.warn({ id, err: (err as Error)?.name }, 'Public additions apply: a debate is not valid JSON; left alone (t/1838)');
    return null;
  }
  const { item, additions } = classifyWithAdditions(id, stored, byOriginal, published);
  const roundTrips = JSON.stringify(stored, null, 2) === read.content;
  return { id, raw: read.content, version: read.version, stored, additions, status: item.status, wouldAdd: item.wouldAdd, roundTrips };
}

const addedPart = (l: Loaded): Rec => Object.fromEntries(l.wouldAdd.map(k => [k, l.additions[k]]));

async function listIds(backend: StorageBackend): Promise<string[]> {
  return (await backend.listDirectory(DEBATES_DIR)).map(n => communityDebateIdFromFile(n)).filter((x): x is string => !!x).sort();
}

/** READ-ONLY. The frozen record of every debate that is `recoverable` and round-trips; others are listed as `excluded` with a reason. */
/** Which debates a freeze may include: `only` (a canary) and/or `except` (the rest after a canary). Both absent = every recoverable debate. */
export interface FreezeFilter { only?: ReadonlySet<string>; except?: ReadonlySet<string> }

export async function freezePublicAdditions(backend: StorageBackend, published: ReadonlySet<string>, publishedIdsSource?: string, filter: FreezeFilter = {}): Promise<{ record: FrozenRecord; excluded: { id: string; reason: string }[] }> {
  const { byOriginal } = await loadSources(backend, SUBMISSIONS_DIR);
  const items: FrozenItem[] = [];
  const excluded: { id: string; reason: string }[] = [];
  for (const id of await listIds(backend)) {
    assertSafeId(id, 'community id');
    if ((filter.only && !filter.only.has(id)) || filter.except?.has(id)) { excluded.push({ id, reason: 'not_in_this_record' }); continue; }
    const l = await loadOne(backend, id, byOriginal, published);
    if (l === null) { excluded.push({ id, reason: 'unreadable' }); continue; }
    if (l.status !== 'recoverable') { excluded.push({ id, reason: l.status }); continue; }
    if (!l.roundTrips) { excluded.push({ id, reason: 'not_round_trip' }); continue; }
    items.push({ id, priorSha256: sha256(l.raw), additionsSha256: sha256(JSON.stringify(addedPart(l))), keys: [...l.wouldAdd] });
  }
  const missing = [...(filter.only ?? [])].filter(id => !items.some(i => i.id === id));
  if (missing.length > 0) throw refuse(`--only-ids names ${missing.length} debate(s) that are not recoverable or not found: ${missing.join(', ').slice(0, 200)}`);
  return { record: { version: 1, generatedAt: new Date().toISOString(), publishedIdsSha256: idsSha256(published), ...(publishedIdsSource ? { publishedIdsSource } : {}), items }, excluded };
}

export interface ApplyRecord { id: string; outcome: string; priorVersion?: string; newVersion?: string; priorSha256?: string }
export interface ApplySummary { counts: Record<string, number>; ids: Record<string, string[]>; stopped: boolean; records: ApplyRecord[] }

/** Refuses a frozen record that is not the one the go was given for, or was frozen against other taxonomy ids. */
export function assertGo(frozenText: string, goHash: string, published: ReadonlySet<string>): FrozenRecord {
  if (sha256(frozenText) !== goHash.trim().toLowerCase()) throw refuse('The frozen record does not hash to the go hash');
  const rec = JSON.parse(frozenText) as FrozenRecord;
  if (rec.version !== 1 || !Array.isArray(rec.items)) throw refuse('The frozen record is not a version 1 record');
  if (rec.publishedIdsSha256 !== idsSha256(published)) throw refuse('The published taxonomy ids differ from the ones the record was frozen with');
  return rec;
}

/** Why this debate must not be written now, or null when it still matches the frozen item exactly. */
function drift(l: Loaded | null, f: FrozenItem): string | null {
  if (l === null) return 'not_found';
  if (sha256(l.raw) !== f.priorSha256) return 'changed_since_freeze';
  if (l.status !== 'recoverable' || !l.roundTrips) return 'status_changed';
  if (sha256(JSON.stringify(addedPart(l))) !== f.additionsSha256 || !isDeepStrictEqual(l.wouldAdd, f.keys)) return 'additions_changed';
  return null;
}

/** After the write: the item equals the old one plus exactly the added keys, and the public projection shows each key. */
async function verifyWritten(backend: StorageBackend, l: Loaded, published: ReadonlySet<string>): Promise<boolean> {
  const after = await readCommunityFileWithVersion(backend, path.join(DEBATES_DIR, `debate-${l.id}.json`));
  if (after === null) return false;
  const expected = { ...l.stored, ...addedPart(l) };
  const got = JSON.parse(after.content) as Rec;
  if (!isDeepStrictEqual(got, expected)) return false;
  const publicItem = projectStoredForRead('debates', got, published) as Rec;
  return l.wouldAdd.every(k => publicItem[k] !== undefined);
}

function savePrior(priorDir: string, id: string, raw: string): void {
  fs.mkdirSync(priorDir, { recursive: true });
  fs.writeFileSync(path.join(priorDir, `${id}.prior.json`), raw, 'utf8');
}

function saveRecords(priorDir: string, goHash: string, records: ApplyRecord[]): void {
  fs.writeFileSync(path.join(priorDir, RECORDS_FILE), JSON.stringify({ goHash, records }, null, 2), 'utf8');
}

/** One write. Returns the record; 'written' only when verified, 'restored_after_failed_verify' when it was put back. */
async function writeOne(backend: StorageBackend, l: Loaded, published: ReadonlySet<string>, priorDir: string): Promise<ApplyRecord> {
  const base = { id: l.id, priorVersion: l.version, priorSha256: sha256(l.raw) };
  // the caller saved the prior bytes and an intent record before this write
  const file = path.join(DEBATES_DIR, `debate-${l.id}.json`);
  let newVersion: string;
  try { newVersion = (await backend.writeFile(file, JSON.stringify({ ...l.stored, ...addedPart(l) }, null, 2), { baseSha: l.version })).version; } catch (err) {
    log.server.warn({ id: l.id, code: (err as { code?: string }).code }, 'Public additions apply: the write did not land (t/1838)');
    return { ...base, outcome: (err as { code?: string }).code === 'WRITE_CONFLICT' ? 'skipped_conflict' : 'write_failed' };
  }
  let ok = false;
  try { ok = await verifyWritten(backend, l, published); } catch (err) { log.server.warn({ id: l.id, err: String(err).slice(0, 120) }, 'Public additions apply: the read-back failed (t/1838)'); }
  if (ok) return { ...base, outcome: 'written', newVersion };
  try { await restoreCommunityDebateRaw(backend, l.id, l.raw, newVersion, { dir: DEBATES_DIR }); return { ...base, newVersion, outcome: 'restored_after_failed_verify' }; } catch (err) {
    log.server.warn({ id: l.id, err: String(err).slice(0, 120) }, 'Public additions apply: restore after a failed verify did not land (t/1838)');
    return { ...base, newVersion, outcome: 'verify_failed_restore_failed' };
  }
}

const STOP_OUTCOMES = new Set(['write_failed', 'restored_after_failed_verify', 'verify_failed_restore_failed']);

function summarise(records: ApplyRecord[], stopped: boolean): ApplySummary {
  const counts: Record<string, number> = {}; const ids: Record<string, string[]> = {};
  for (const r of records) { counts[r.outcome] = (counts[r.outcome] ?? 0) + 1; (ids[r.outcome] ??= []).push(r.id); }
  return { counts, ids, stopped, records };
}

export async function applyPublicAdditions(
  backend: StorageBackend, opts: { frozenText: string; goHash: string; published: ReadonlySet<string>; priorDir: string; dryRun: boolean },
): Promise<ApplySummary> {
  const frozen = assertGo(opts.frozenText, opts.goHash, opts.published);
  if (!opts.dryRun && fs.existsSync(path.join(opts.priorDir, RECORDS_FILE))) throw refuse('The prior dir already holds a records file; use a new empty one per apply');
  const { byOriginal } = await loadSources(backend, SUBMISSIONS_DIR);
  const records: ApplyRecord[] = [];
  let stopped = false;
  for (const f of [...frozen.items].sort((a, b) => a.id.localeCompare(b.id))) {
    assertSafeId(f.id, 'community id');
    const l = await loadOne(backend, f.id, byOriginal, opts.published);
    const why = drift(l, f);
    if (why !== null || l === null) { records.push({ id: f.id, outcome: `skipped_${why}` }); continue; }
    if (opts.dryRun) { records.push({ id: f.id, outcome: 'would_write', priorVersion: l.version }); continue; }
    // Intent record BEFORE the write: a crash between the write and the next records save leaves this entry, which a rollback reports.
    savePrior(opts.priorDir, l.id, l.raw);
    saveRecords(opts.priorDir, opts.goHash, [...records, { id: l.id, outcome: 'intent', priorVersion: l.version, priorSha256: sha256(l.raw) }]);
    const rec = await writeOne(backend, l, opts.published, opts.priorDir);
    records.push(rec);
    saveRecords(opts.priorDir, opts.goHash, records);
    if (STOP_OUTCOMES.has(rec.outcome)) { stopped = true; break; }
  }
  log.server.info({ items: records.length, stopped, dryRun: opts.dryRun }, 'Public additions apply finished (t/1838)');
  return summarise(records, stopped);
}

export async function rollbackPublicAdditions(
  backend: StorageBackend, opts: { priorDir: string; dryRun: boolean },
): Promise<{ counts: Record<string, number>; ids: Record<string, string[]>; failed: boolean }> {
  const { records } = JSON.parse(fs.readFileSync(path.join(opts.priorDir, RECORDS_FILE), 'utf8')) as { records: ApplyRecord[] };
  const out: { id: string; outcome: string }[] = [];
  for (const r of records.filter(x => x.outcome === 'written')) out.push({ id: r.id, outcome: await rollbackOne(backend, r, opts) });
  for (const r of records.filter(x => x.outcome === 'intent')) out.push({ id: r.id, outcome: 'intent_unresolved' }); // a crash left it: the operator checks that item by hand
  const counts: Record<string, number> = {}; const ids: Record<string, string[]> = {};
  for (const o of out) { counts[o.outcome] = (counts[o.outcome] ?? 0) + 1; (ids[o.outcome] ??= []).push(o.id); }
  return { counts, ids, failed: out.some(o => o.outcome === 'restore_failed' || o.outcome === 'prior_missing' || o.outcome === 'intent_unresolved') };
}

async function rollbackOne(backend: StorageBackend, r: ApplyRecord, opts: { priorDir: string; dryRun: boolean }): Promise<string> {
  const file = path.join(opts.priorDir, `${r.id}.prior.json`);
  const prior = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (prior === null || sha256(prior) !== r.priorSha256) return 'prior_missing';
  const current = await readCommunityFileWithVersion(backend, path.join(DEBATES_DIR, `debate-${r.id}.json`));
  if (current === null) return 'skipped_missing';
  if (current.version !== r.newVersion) return 'skipped_changed_since';
  if (opts.dryRun) return 'would_restore';
  try { await restoreCommunityDebateRaw(backend, r.id, prior, r.newVersion as string, { dir: DEBATES_DIR }); return 'restored'; } catch (err) {
    log.server.warn({ id: r.id, err: String(err).slice(0, 120) }, 'Public additions rollback: a restore did not land (t/1838)');
    return 'restore_failed';
  }
}

/** READ-ONLY. The status of each frozen id now; after an apply all are already_complete. */
export async function recountPublicAdditions(backend: StorageBackend, frozen: FrozenRecord, published: ReadonlySet<string>): Promise<{ counts: Record<string, number>; ids: Record<string, string[]> }> {
  const { byOriginal } = await loadSources(backend, SUBMISSIONS_DIR);
  const counts: Record<string, number> = {}; const ids: Record<string, string[]> = {};
  for (const f of frozen.items) {
    const l = await loadOne(backend, f.id, byOriginal, published);
    const s = l === null ? 'not_found' : l.status;
    counts[s] = (counts[s] ?? 0) + 1; (ids[s] ??= []).push(f.id);
  }
  return { counts, ids };
}
