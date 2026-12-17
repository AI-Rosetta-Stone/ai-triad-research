// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The shared core of the community-debate backfills (t/2244 lead images, t/2291 round titles; PI D-183 (a): $1.00 in all, $0.40 images and $0.60 round titles).
 * It knows nothing about images or titles. A mutation supplies its own classification, its own record change and what it binds into the plan; the core
 * supplies the parts that make a data mutation safe:
 *
 *  - the AI-spend rule: a meter whose total is asserted zero (images) or kept under a cap that stops the run BEFORE a call would cross it (round titles);
 *  - the plan hash (what the TL's go names): one line per entry over the file's key hash, its text hash before and after, and the mutation's own binding
 *    hash (for an image, the sha256 of the image bytes), so a different image or a different change is a different plan;
 *  - the frozen record: the plan plus a header, written once, its sha256 printed;
 *  - the apply loop: a plan that does not match its own hash, an `--expect-sha256` that does not equal the frozen record and the plan, or a file that is no
 *    longer what the dry run saw are refused or listed, never written over; every write is conditional on the text just read (compare and swap);
 *    each file's text before the write goes to a backup directory, hash-listed, and a rollback restores a file only if it is still exactly what apply wrote.
 *
 * Nothing here talks to a store, a network or a model: the caller passes the reads and writes.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../../../../lib/debate/errors.js';

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
export const sha256Bytes = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function fail(problem: string, nextSteps: string[] = ['Nothing was written. Fix the input and run again.']): never {
  throw new ActionableError({ goal: 'Backfill community debates', problem, location: 'server/storage/dataMutationCore.ts', nextSteps });
}

// ── AI spend ──

/** What the core needs of a spend meter. `SpendMeter` (debateTitleBackfill.ts) satisfies it; a mutation that makes no call passes a meter that never records. */
export interface SpendReading { readonly spent: number; readonly callCount: number; readonly cap: number }

/** The line a dry run prints, e.g. `AI calls: 0, AI spend $0.00 of $0.40`. */
export function aiSpendLine(m: SpendReading): string {
  // Two decimals when nothing was spent (the packet's `$0.00 of $0.40`), four otherwise, so a sub-cent spend is visible.
  const d = m.spent === 0 ? 2 : 4;
  return `AI calls: ${m.callCount}, AI spend $${m.spent.toFixed(d)} of $${m.cap.toFixed(2)}`;
}

/** A mutation that makes counted model calls (D-188 phrase queries) asserts the running total stayed within its cap share; over it aborts the run. */
export function assertAiSpendWithinCap(m: SpendReading, what: string): void {
  if (!(m.spent <= m.cap)) fail(`${what}: ${aiSpendLine(m)}; the spend passed the cap`, ['Do not apply this plan. Find why the meter let a call through.']);
}

/** A mutation that must make no AI call (images) asserts this at the end of the dry run and of the apply: any call, or any spend, aborts the run. */
export function assertNoAiSpend(m: SpendReading, what: string): void {
  if (m.callCount !== 0 || m.spent !== 0) fail(`${what}: ${aiSpendLine(m)}; this mutation must make no AI call`, ['Do not apply. Find the code path that called a model.']);
}

// ── The plan ──

export interface CorePlanEntry {
  /** sha256 of the store's key (blob name or relative path), so a plan holds no user id. */
  keySha256: string;
  /** sha256 of the file's text before the write; apply refuses a file that no longer matches. */
  sha256Before: string;
  /** sha256 of the file's text after the write; apply refuses to write anything else, and rollback restores only a file that still has it. */
  sha256After: string;
  /** The mutation's own hash of what it adds beside the file (an image's sha256), so the plan hash binds it. Empty when there is nothing. */
  bindingSha256: string;
}

/** sha256 over the sorted (keySha256, sha256Before, sha256After, bindingSha256) lines: the hash the TL's go binds to. */
export function planHashOf(entries: readonly CorePlanEntry[]): string {
  const lines = entries.map(e => `${e.keySha256}\t${e.sha256Before}\t${e.sha256After}\t${e.bindingSha256}`).sort();
  return sha256(lines.join('\n'));
}

// ── The frozen record ──

export interface FrozenHeader {
  tool: string;
  ticket: string;
  store: string;
  planSha256: string;
  /** sha256 of the plan file's text, so apply can prove the plan it reads is the one frozen. */
  planFileSha256?: string;
  writes: number;
  /** Counts by outcome and source type, for the reader of the record. */
  counts: Record<string, number>;
  aiCalls: number;
  aiSpendUsd: number;
}

/** Writes the frozen record (header + plan entries) once into `outDir`. Refuses to overwrite one. Returns its file path and sha256. */
export function writeFrozenRecord(outDir: string, name: string, header: FrozenHeader, entries: readonly unknown[]): { file: string; sha256: string } {
  const file = path.join(outDir, name);
  const text = JSON.stringify({ header, entries }, null, 2);
  // One atomic create-exclusive write (no check-then-write race): an existing record is refused by the open itself.
  try { fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx', mode: 0o400 }); } catch (err) {
    if ((err as { code?: string }).code === 'EEXIST') return fail(`the frozen record ${name} already exists in the out-dir`, ['Use a fresh out-dir for a fresh dry run (never two signed plans in flight).']);
    throw err; // telemetry — silent by design: any other error is rethrown unchanged
  }
  return { file, sha256: sha256(text) };
}

// ── Backups and rollback ──

export interface BackupManifestEntry { keySha256: string; file: string; sha256Before: string; sha256After: string }

/** Where each file's text goes before apply changes it. A private directory (the CLI guards its location), one file per key hash, hash-listed in manifest.json. */
export class BackupDir {
  private readonly entries = new Map<string, BackupManifestEntry>();
  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const m = path.join(dir, 'manifest.json');
    let raw: string | null = null;
    try { raw = fs.readFileSync(m, 'utf8'); } catch (err) {
      if ((err as { code?: string }).code !== 'ENOENT') throw err; // telemetry — silent by design: no manifest yet is the normal first run; any other error is rethrown
    }
    if (raw !== null) for (const e of JSON.parse(raw) as BackupManifestEntry[]) this.entries.set(e.keySha256, e);
  }
  /** Saves the text that is about to be replaced. Idempotent: a second save for the same key keeps the first (the original). */
  save(keySha256: string, before: string, sha256After: string): void {
    if (this.entries.has(keySha256)) return;
    const file = `${keySha256}.before.json`;
    fs.writeFileSync(path.join(this.dir, file), before, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    this.entries.set(keySha256, { keySha256, file, sha256Before: sha256(before), sha256After });
    fs.writeFileSync(path.join(this.dir, 'manifest.json'), JSON.stringify([...this.entries.values()], null, 2), { encoding: 'utf8', mode: 0o600 });
  }
  list(): BackupManifestEntry[] { return [...this.entries.values()]; }
  read(keySha256: string): string | null {
    const e = this.entries.get(keySha256);
    return e ? fs.readFileSync(path.join(this.dir, e.file), 'utf8') : null;
  }
}

export interface RollbackDeps {
  backups: BackupDir;
  /** Every file of the store now. */
  files: AsyncIterable<{ key: string; raw: string }>;
  /** Writes `next` only if the file still equals `expectedRaw`; false on a conflict. */
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  /** Called after a restore (the mutation removes what it uploaded beside the file). */
  afterRestore?: (keySha256: string) => Promise<void>;
}
export interface RollbackResult { restored: number; changedSinceApply: string[]; conflicts: string[]; missing: string[]; /** keySha256 of every restored item whose `afterRestore` (the image delete) failed: the item is restored, the leftover is listed. */ restoreFailures: string[] }

/** Restores each backed-up file ONLY if it still equals what apply wrote; a file changed since is listed, never overwritten. */
export async function rollback(deps: RollbackDeps): Promise<RollbackResult> {
  const out: RollbackResult = { restored: 0, changedSinceApply: [], conflicts: [], missing: [], restoreFailures: [] };
  const byKey = new Map(deps.backups.list().map(e => [e.keySha256, e]));
  const seen = new Set<string>();
  for await (const f of deps.files) {
    const keySha = sha256(f.key);
    const b = byKey.get(keySha);
    if (!b) continue;
    seen.add(keySha);
    if (sha256(f.raw) === b.sha256Before) continue; // already original
    if (sha256(f.raw) !== b.sha256After) { out.changedSinceApply.push(keySha); continue; }
    const original = deps.backups.read(keySha);
    if (original === null || sha256(original) !== b.sha256Before) { out.conflicts.push(keySha); continue; }
    if (!(await deps.write(f.key, f.raw, original))) { out.conflicts.push(keySha); continue; }
    out.restored++;
    if (deps.afterRestore) {
      try { await deps.afterRestore(keySha); } catch { /* telemetry — silent by design: the restore itself happened; the leftover image is listed in restoreFailures */ out.restoreFailures.push(keySha); }
    }
  }
  for (const k of byKey.keys()) if (!seen.has(k)) out.missing.push(k);
  return out;
}

// ── Apply ──

/** The go's reference must be a ticket comment id (`t/2244#43`): an empty or free-text value is refused before anything is read or written (t/2244#19). */
export function assertGoRef(go: string): void {
  if (!/^t\/[0-9]+#[0-9]+$/.test(go)) fail(`--go must be the ticket comment ref of the TL's go, like t/2244#43 (got "${go.slice(0, 40)}")`, ['Use the ref of the go comment; nothing was written']);
}

export interface CoreApplyDeps<E extends CorePlanEntry> {
  entries: readonly E[];
  planSha256: string;
  /** What the TL's go names. Must equal the plan hash AND the frozen record's hash. */
  expectSha256: string;
  frozenSha256: string;
  /** The go's reference (a ticket comment id); refused when empty. */
  go: string;
  files: AsyncIterable<{ key: string; raw: string }>;
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  backups: BackupDir;
  /** Full keySha256 values to leave out of this plan; each must be in the plan. */
  exclude?: readonly string[];
  /** Apply ONLY these entries of the signed plan (a canary): each must be a full key hash the plan holds. The plan hash, the go and every other entry are unchanged; the rest stay untouched and a later run applies them. */
  only?: readonly string[];
  /**
   * The mutation's own step for one entry: given the file's current text, do whatever must happen BEFORE the record is written (an image upload) and
   * return the new text. It must return text whose sha256 equals `entry.sha256After`, or the core refuses the entry.
   */
  prepare: (entry: E, current: string, key: string) => Promise<string>;
  /** After a lost compare-and-swap or a refused entry: undo what `prepare` did (delete the uploaded image). Failure is listed as an orphan. */
  undoPrepare?: (entry: E, key: string) => Promise<void>;
}

export interface CoreApplyResult {
  written: number; alreadyDone: number; conflicts: string[]; changedSincePlan: string[]; missing: string[]; orphans: string[]; excluded: string[];
  /** Why an entry in `conflicts` was not written when it failed in `prepare`, on its hash check or on a write error (a lost compare-and-swap has no entry here). */
  failures: { keySha256: string; reason: string }[];
}

/** The keys to leave out: each must be a full 64-hex key hash the plan holds, or the apply refuses before any write. */
export function exclusionOf(entries: readonly CorePlanEntry[], exclude: readonly string[] | undefined): Set<string> {
  const excluded = new Set(exclude ?? []);
  const inPlan = new Set(entries.map(e => e.keySha256));
  for (const x of excluded) if (!/^[0-9a-f]{64}$/.test(x) || !inPlan.has(x)) fail(`--exclude-key-sha256 ${x.slice(0, 16)} is not a full key hash in this plan; refusing to write`);
  return excluded;
}

/** The keys to apply alone (a canary): each must be a full 64-hex key hash the plan holds, or the apply refuses before any write. Undefined means every entry. */
export function onlySetOf(entries: readonly CorePlanEntry[], only: readonly string[] | undefined): Set<string> | undefined {
  if (only === undefined) return undefined;
  const inPlan = new Set(entries.map(e => e.keySha256));
  if (only.length === 0) fail('--only was given with no key hash; refusing to write');
  for (const x of only) if (!/^[0-9a-f]{64}$/.test(x) || !inPlan.has(x)) fail(`--only ${x.slice(0, 16)} is not a full key hash in this plan; refusing to write`);
  return new Set(only);
}

/** Writes exactly the plan's entries, each conditionally on the text just read. No AI call is made here. Idempotent. */
export async function applyEntries<E extends CorePlanEntry>(deps: CoreApplyDeps<E>): Promise<CoreApplyResult> {
  if (planHashOf(deps.entries) !== deps.planSha256) fail('apply: the plan does not match its own hash');
  if (deps.expectSha256 !== deps.frozenSha256 || deps.expectSha256 !== deps.planSha256) {
    fail('--expect-sha256 does not equal the frozen record and the plan hash: the go was bound to a different plan', ['Use the sha256 named in the hash-bound go; nothing was written']);
  }
  assertGoRef(deps.go);
  const excluded = exclusionOf(deps.entries, deps.exclude);
  const only = onlySetOf(deps.entries, deps.only);
  const byKey = new Map(deps.entries.filter(e => !excluded.has(e.keySha256) && (only === undefined || only.has(e.keySha256))).map(e => [e.keySha256, e]));
  const seen = new Set<string>();
  const out: CoreApplyResult = { written: 0, alreadyDone: 0, conflicts: [], changedSincePlan: [], missing: [], orphans: [], excluded: [...excluded].sort(), failures: [] };
  /** A reason for the operator: the error's text on one line, at most 300 characters (no file content is ever in these errors). */
  const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 300);
  const undo = async (e: E, key: string): Promise<void> => {
    if (!deps.undoPrepare) return;
    try { await deps.undoPrepare(e, key); } catch { /* telemetry — silent by design: an undo that fails is listed as an orphan in the result */ out.orphans.push(e.keySha256); }
  };
  const fault = async (e: E, key: string, reason: string): Promise<void> => { out.failures.push({ keySha256: e.keySha256, reason }); await undo(e, key); out.conflicts.push(e.keySha256); };
  for await (const f of deps.files) {
    const keySha = sha256(f.key);
    const e = byKey.get(keySha);
    if (!e) continue;
    seen.add(keySha);
    const now = sha256(f.raw);
    if (now === e.sha256After) { out.alreadyDone++; continue; }
    if (now !== e.sha256Before) { out.changedSincePlan.push(keySha); continue; }
    let next: string;
    try { next = await deps.prepare(e, f.raw, f.key); } catch (err) { /* telemetry — silent by design: the reason goes to `failures`, which the CLI prints */ await fault(e, f.key, reasonOf(err)); continue; } // the file is as it was; the reason is listed
    if (sha256(next) !== e.sha256After) { await fault(e, f.key, 'the prepared text does not match the plan'); continue; }
    deps.backups.save(keySha, f.raw, e.sha256After);
    let wrote: boolean;
    // A write error other than a lost compare-and-swap (a removed debate, a 5xx, a timeout) undoes this entry's upload, is listed with its reason, and the run goes on.
    try { wrote = await deps.write(f.key, f.raw, next); } catch (err) { /* telemetry — silent by design: the reason goes to `failures`, which the CLI prints */ await fault(e, f.key, `the write failed: ${reasonOf(err)}`); continue; }
    if (!wrote) { await undo(e, f.key); out.conflicts.push(keySha); continue; }
    out.written++;
  }
  for (const k of byKey.keys()) if (!seen.has(k)) out.missing.push(k);
  return out;
}
