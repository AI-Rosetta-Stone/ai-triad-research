// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Community glossary backfill, the apply loop (t/1607; SO and Security rules on t/1607#7, Community p/340#16-17). The write itself is
 * Community's setCommunityDebateGlossary (taxonomy-editor/src/server/community/communityGlossaryWrite.ts); lib/debate must not import
 * server code, so the loop takes it, and the storage reads it needs, as injected functions. The server-side entry point supplies them.
 *
 * Rules enforced here, per environment:
 *  - expectedVersion is ALWAYS the one in a FRESH plan, overwrite is false; a debate whose transcript hash, version or glossary state
 *    differs from the apply file is skipped, never written.
 *  - the exact prior bytes (priorRaw) of every written item are saved to a durable directory (never temp) BEFORE the next write;
 *    if that save fails the item is restored at once and the run stops.
 *  - the run STOPS at the first result with verified:false (a failed read-back also reports it). The item is RE-READ first: it is
 *    restored from priorRaw only if it is still at the version this write produced, otherwise it is left alone and reported.
 *  - every item is recorded {id, outcome, priorVersion, newVersion, verified, ...} for `rollbackApplied`.
 * Nothing here holds credentials, and no record carries an original_id.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface ApplyEntry {
  /** Community id. */
  id: string;
  /** transcriptSha of the transcript the glossary was built against (matcher output). */
  transcriptSha: string;
  glossary: unknown;
  source: string;
}

/** One row of a FRESH read-only plan (communityGlossaryWrite.planCommunityGlossary). */
export interface FreshPlanRow {
  id: string;
  version: string;
  transcriptSha: string;
  hasGlossary: boolean;
  roundTrips: boolean;
}

export type SetResult =
  | { outcome: 'written'; priorVersion: string; newVersion: string; priorRaw: string; verified: boolean }
  | { outcome: 'skipped'; reason: string; issues?: string[] };

/** The part of the public GET body the loop reads: every written entry id must appear in `generated` (the admin layer may add more). */
export interface PublicGlossaryBody {
  found?: boolean;
  /** The admin file's _saveVersion is numeric; an item version is a string. */
  version?: number | string;
  generated?: { id?: string }[];
  admin?: { id?: string }[];
}

export interface ApplyDeps {
  /** setCommunityDebateGlossary bound to a backend. */
  set: (id: string, glossary: unknown, opts: { expectedVersion: string; overwrite: false }) => Promise<SetResult>;
  /** Current raw bytes and version of an item, or null when it no longer exists. */
  read: (id: string) => Promise<{ raw: string; version: string } | null>;
  /** Compare-and-swap put of exact bytes (the restore). Throws on a version mismatch. */
  restore: (id: string, raw: string, expectedVersion: string) => Promise<{ version: string }>;
  /** Optional public read-back: the public glossary GET's body for the id (found, version, generated[], admin[]). */
  publicGlossary?: (id: string) => Promise<PublicGlossaryBody>;
}

export type ApplyOutcome =
  | 'written' | 'dry_run'
  | 'skipped_not_in_plan' | 'skipped_transcript_changed' | 'skipped_has_glossary' | 'skipped_not_round_trip' | 'skipped_by_helper'
  | 'stopped_unverified_restored' | 'stopped_unverified_changed_by_other' | 'stopped_prior_save_failed' | 'stopped_restore_failed' | 'stopped_set_threw'
  | 'stopped_preread_failed' | 'stopped_preread_save_failed' | 'stopped_preread_mismatch' | 'skipped_missing_before_write' | 'skipped_changed_before_write';

export interface ApplyRecord {
  id: string;
  outcome: ApplyOutcome;
  priorVersion?: string;
  newVersion?: string;
  verified?: boolean;
  publicVerified?: boolean;
  reason?: string;
}

export interface ApplyOptions {
  /** Durable directory for priorRaw files. Refused when it is inside the OS temp directory or C:/tmp. */
  priorDir: string;
  dryRun?: boolean;
  /** Test seam only: allow a temp priorDir. */
  allowTempPriorDir?: boolean;
}

export interface ApplyReport {
  records: ApplyRecord[];
  stopped: boolean;
  counts: Record<string, number>;
}

export function assertDurableDir(dir: string): void {
  const resolved = path.resolve(dir).toLowerCase().replace(/\\/g, '/');
  const tmp = os.tmpdir().toLowerCase().replace(/\\/g, '/');
  if (resolved.startsWith(tmp) || resolved.startsWith('c:/tmp')) {
    throw new Error(`${dir} is a temp location; the prior-bytes directory must be durable (a rollback depends on it)`);
  }
}

const priorFile = (dir: string, id: string): string => path.join(dir, `${id}.prior.json`);
const prereadFile = (dir: string, id: string): string => path.join(dir, `${id}.preread.json`);

function skipFor(e: ApplyEntry, row: FreshPlanRow | undefined): ApplyOutcome | undefined {
  if (!row) return 'skipped_not_in_plan';
  if (row.transcriptSha !== e.transcriptSha) return 'skipped_transcript_changed';
  if (row.hasGlossary) return 'skipped_has_glossary';
  if (!row.roundTrips) return 'skipped_not_round_trip';
  return undefined;
}

async function checkPublic(deps: ApplyDeps, id: string, glossary: unknown): Promise<boolean | undefined> {
  if (!deps.publicGlossary) return undefined;
  try {
    const got = await deps.publicGlossary(id);
    const want = (glossary as { entries?: { id?: string }[] }).entries?.map(x => x.id) ?? [];
    const have = new Set((got.generated ?? []).map(x => x.id));
    return got.found !== false && want.length > 0 && want.every(w => have.has(w));
  } catch { return false; }
}

/** After verified:false: re-read, restore only if the item is still the one this write produced. */
async function restoreAfterUnverified(
  deps: ApplyDeps, id: string, written: Extract<SetResult, { outcome: 'written' }>,
): Promise<ApplyOutcome> {
  let now: { raw: string; version: string } | null;
  try { now = await deps.read(id); } catch { return 'stopped_restore_failed'; }
  if (now === null || now.version !== written.newVersion) return 'stopped_unverified_changed_by_other';
  try {
    const back = await deps.restore(id, written.priorRaw, written.newVersion);
    const check = await deps.read(id);
    return check !== null && check.raw === written.priorRaw && back.version === check.version ? 'stopped_unverified_restored' : 'stopped_restore_failed';
  } catch { return 'stopped_restore_failed'; }
}

const RECORDS_FILE = 'apply-records.json';

/** The records of an apply, as persisted after every item (so a crash or a throw never loses the written items). */
export function loadApplyRecords(priorDir: string): ApplyRecord[] {
  return (JSON.parse(fs.readFileSync(path.join(priorDir, RECORDS_FILE), 'utf8')) as { records: ApplyRecord[] }).records;
}

/** One item's result and whether the run must stop after it. */
interface Step { rec: ApplyRecord; stop: boolean }

const cont = (rec: ApplyRecord): Step => ({ rec, stop: false });
const halt = (rec: ApplyRecord): Step => ({ rec, stop: true });

/**
 * The bytes are read and saved BEFORE the set (TL/PI precondition, t/1607#23): the item is read, its exact bytes go to a durable file
 * and are read back, and only then is the write attempted. Returns the saved read, or a Step to record (nothing has been written).
 */
async function preRead(e: ApplyEntry, row: FreshPlanRow, deps: ApplyDeps, priorDir: string): Promise<{ pre: { raw: string; version: string } } | { step: Step }> {
  let pre: { raw: string; version: string } | null;
  try { pre = await deps.read(e.id); } catch (err) { return { step: halt({ id: e.id, outcome: 'stopped_preread_failed', reason: String(err) }) }; }
  if (pre === null) return { step: cont({ id: e.id, outcome: 'skipped_missing_before_write' }) };
  if (pre.version !== row.version) return { step: cont({ id: e.id, outcome: 'skipped_changed_before_write', priorVersion: pre.version }) };
  try {
    fs.writeFileSync(prereadFile(priorDir, e.id), pre.raw);
    if (fs.readFileSync(prereadFile(priorDir, e.id), 'utf8') !== pre.raw) throw new Error('read-back differs');
  } catch (err) {
    return { step: halt({ id: e.id, outcome: 'stopped_preread_save_failed', priorVersion: pre.version, reason: String(err) }) }; // nothing written yet
  }
  return { pre };
}

/** A write that landed: check the helper's prior bytes against ours, save them durably, and honour verified:false. */
async function afterWrite(e: ApplyEntry, r: Extract<SetResult, { outcome: 'written' }>, pre: { raw: string }, deps: ApplyDeps, priorDir: string): Promise<Step> {
  const base = { id: e.id, priorVersion: r.priorVersion, newVersion: r.newVersion };
  if (r.priorRaw !== pre.raw) {
    // The helper's idea of the prior bytes is not what we read and saved: restore from OUR saved bytes, never from the helper's.
    const outcome = await restoreAfterUnverified(deps, e.id, { ...r, priorRaw: pre.raw });
    return halt({ ...base, outcome: outcome === 'stopped_unverified_restored' ? 'stopped_preread_mismatch' : outcome, verified: r.verified });
  }
  try {
    fs.writeFileSync(priorFile(priorDir, e.id), r.priorRaw);
    if (fs.readFileSync(priorFile(priorDir, e.id), 'utf8') !== r.priorRaw) throw new Error('read-back differs');
  } catch (err) {
    const outcome = await restoreAfterUnverified(deps, e.id, r);
    return halt({ ...base, outcome: outcome === 'stopped_unverified_restored' ? 'stopped_prior_save_failed' : outcome, verified: r.verified, reason: String(err) });
  }
  if (!r.verified) return halt({ ...base, outcome: await restoreAfterUnverified(deps, e.id, r), verified: false });
  return cont({ ...base, outcome: 'written', verified: true, publicVerified: await checkPublic(deps, e.id, e.glossary) });
}

async function applyOne(e: ApplyEntry, row: FreshPlanRow | undefined, deps: ApplyDeps, opts: ApplyOptions): Promise<Step> {
  const skipped = skipFor(e, row);
  if (skipped) return cont({ id: e.id, outcome: skipped });
  if (opts.dryRun) return cont({ id: e.id, outcome: 'dry_run', priorVersion: row!.version });
  const got = await preRead(e, row!, deps, opts.priorDir);
  if ('step' in got) return got.step;
  let r: SetResult;
  try {
    r = await deps.set(e.id, e.glossary, { expectedVersion: row!.version, overwrite: false });
  } catch (err) {
    // The write may or may not have landed: the item's state is unknown. Stop, record it, and let the operator re-plan.
    return halt({ id: e.id, outcome: 'stopped_set_threw', reason: String(err) });
  }
  if (r.outcome === 'skipped') return cont({ id: e.id, outcome: 'skipped_by_helper', reason: r.reason });
  return afterWrite(e, r, got.pre, deps, opts.priorDir);
}

export async function applyGlossaries(entries: readonly ApplyEntry[], plan: readonly FreshPlanRow[], deps: ApplyDeps, opts: ApplyOptions): Promise<ApplyReport> {
  if (!opts.allowTempPriorDir) assertDurableDir(opts.priorDir);
  const byId = new Map(plan.map(r => [r.id, r]));
  const records: ApplyRecord[] = [];
  let stopped = false;
  if (!opts.dryRun) fs.mkdirSync(opts.priorDir, { recursive: true });
  for (const e of entries) {
    const step = await applyOne(e, byId.get(e.id), deps, opts);
    records.push(step.rec);
    // Persisted after every item, before the next write: if anything later throws, rollbackApplied still has the written items.
    if (!opts.dryRun) fs.writeFileSync(path.join(opts.priorDir, RECORDS_FILE), JSON.stringify({ records }, null, 2));
    if (step.stop) { stopped = true; break; }
  }
  const counts: Record<string, number> = {};
  for (const r of records) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
  return { records, stopped, counts };
}

export interface RollbackRecord { id: string; outcome: 'restored' | 'skipped_changed_since' | 'skipped_missing' | 'no_prior_file' | 'restore_failed' | 'not_attempted' | 'would_restore' | 'read_failed' }

/**
 * Per-item rollback of a finished (or stopped) apply: for each record with outcome 'written', re-read the item and restore the saved
 * prior bytes only if it is still at the version the apply produced. An item someone has edited since is left alone and listed.
 * Only bytes read back from the saved prior file are passed to restore, with that item's OWN recorded newVersion. After each restore the
 * item is re-read and byte-compared. A restore that throws or does not compare equal STOPS the rollback with no retry; the items not yet
 * reached are listed as not_attempted.
 */
export interface RollbackOptions {
  /**
   * Report what a rollback would do, per item, with no writes: 'would_restore' (still at its recorded newVersion, prior file present),
   * 'skipped_changed_since', 'skipped_missing', 'no_prior_file', or 'read_failed' (the read threw). Reads only; restore is never called.
   */
  dryRun?: boolean;
}

export async function rollbackApplied(records: readonly ApplyRecord[], deps: ApplyDeps, priorDir: string, opts: RollbackOptions = {}): Promise<RollbackRecord[]> {
  const out: RollbackRecord[] = [];
  let halted = false;
  for (const r of records.filter(x => x.outcome === 'written' && x.newVersion)) {
    if (halted) { out.push({ id: r.id, outcome: 'not_attempted' }); continue; }
    const file = priorFile(priorDir, r.id);
    if (!fs.existsSync(file)) { out.push({ id: r.id, outcome: 'no_prior_file' }); continue; }
    const prior = fs.readFileSync(file, 'utf8');
    let now: { raw: string; version: string } | null;
    try { now = await deps.read(r.id); } catch {
      if (opts.dryRun) { out.push({ id: r.id, outcome: 'read_failed' }); continue; }
      out.push({ id: r.id, outcome: 'restore_failed' }); halted = true; continue;
    }
    if (now === null) { out.push({ id: r.id, outcome: 'skipped_missing' }); continue; }
    if (now.version !== r.newVersion) { out.push({ id: r.id, outcome: 'skipped_changed_since' }); continue; }
    if (opts.dryRun) { out.push({ id: r.id, outcome: 'would_restore' }); continue; }
    try {
      await deps.restore(r.id, prior, r.newVersion!);
      const check = await deps.read(r.id);
      const ok = check !== null && check.raw === prior;
      out.push({ id: r.id, outcome: ok ? 'restored' : 'restore_failed' });
      if (!ok) halted = true;
    } catch { out.push({ id: r.id, outcome: 'restore_failed' }); halted = true; }
  }
  return out;
}
