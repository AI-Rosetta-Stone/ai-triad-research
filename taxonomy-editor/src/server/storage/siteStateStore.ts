// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2426 (D-195 c; design `docs/design/site-state-to-blob.md`): the ONE module every site-state store calls to move from a file on the prod state
 * share to a versioned blob. No store writes blob code of its own. NOT WIRED to any store yet.
 *
 * A store hands the module its own file access (`FileSide`: read and write one file, whatever its format, atomicity and path) and the module decides, by the store's PHASE,
 * which copy is read and written and counts what happened:
 *
 *   phase 0 file        W file                  R file
 *   phase 1 seed        W file                  R file                       (an operator copy: `seed`)
 *   phase 2 dual write  W file, then blob       R file, blob read in shadow: a mismatch is COUNTED and the blob repaired from the file. The answer waits at most SHADOW_COMPARE_LIMIT_MS
 *   phase 3 blob first  W blob, then file       R blob; the file only as a READ fallback, with a WARN and a count (never for a no-fallback store); a failed blob write FAILS the write
 *   phase 4 authoritative W blob, then file     R blob; a failure is an error, never a fallback
 *   phase 5 file retired  W blob                R blob
 *
 * The phase of each store is an ENVIRONMENT setting of the revision (`SITE_STATE_PHASES=feature-flags=2,runtime-config=0`), never a runtime-config value (runtime config is one of
 * the stores being moved). An unknown store name, a duplicate or a phase outside 0..5 fails the start. Absent means phase 0. With no blob storage configured the module is a
 * pass-through to the file and logs nothing; naming a phase above 0 with no blob storage is refused (a silent fallback to the file is what this move must never do).
 *
 * Blob names are `site-state/<store>/<key>`; nothing derives a name from a file path. Writes are conditional on the version that was read (`StateRead.tag`): the native ETag, `null`
 * for "the blob did not exist". A refused write is `StateConflictError`; the caller re-reads and retries. A store that must never read the file in phase 3 (authorized users, the admin
 * allowlist, role records: Security, t/2425) is `noFallback`: an unreadable blob (or an absent one while the file has data) throws `STATE_UNREADABLE`, the store's own "unreadable" case. In phases 3 and 4 a
 * readable blob is always served; a difference from the file is counted and WARNed as a mismatch, never thrown.
 *
 * Counters per store (mismatches, repairs, fallbacks, blob errors, conflicts, file write errors) are kept in memory and exported with `counters()`; one WARN per event class at a
 * call site that names the store, on the 1st, 2nd, 4th, 8th ... occurrence, with the count.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { StateConflictError, SITE_STATE_PREFIX, type StateBlobPort } from './siteStatePort.js';

export type Phase = 0 | 1 | 2 | 3 | 4 | 5;
export const PHASES: readonly Phase[] = Object.freeze([0, 1, 2, 3, 4, 5] as Phase[]);

export const STATE_UNREADABLE = 'STATE_UNREADABLE';
export const STATE_PHASE_INVALID = 'STATE_PHASE_INVALID';
export const STATE_BLOB_WRITE_FAILED = 'STATE_BLOB_WRITE_FAILED';
export const STATE_OPERATOR_WRITTEN = 'STATE_OPERATOR_WRITTEN';

/** t/3633: the longest a phase 2 read waits for its shadow compare. The file's answer does not depend on the blob, so slow storage must not hold up a sign-in or a request. */
export const SHADOW_COMPARE_LIMIT_MS = 1_000;

/**
 * `server`: the running server writes the store (the file is the source through phase 2, so a mismatch is repaired from it). `operator`: an operator's script is the ONLY writer
 * (authorized users, role records, proxy tiers; Security t/2428#3: a revocation is written to the blob BEFORE the file). For an operator store the module only COUNTS a mismatch
 * and refuses every write and seed, so it can never overwrite the stricter blob with an older file.
 */
export interface StoreSpec { readonly name: string; readonly writer: 'server' | 'operator'; readonly noFallback?: boolean }

/** The stores that may be named in `SITE_STATE_PHASES`. A store is added here by the PR that wires it (an unknown name fails the start). Group 1 of the design. */
export const SITE_STATE_STORES: readonly StoreSpec[] = Object.freeze([
  { name: 'authorized-users', writer: 'operator', noFallback: true },
  { name: 'admin-allowlist', writer: 'server', noFallback: true },
  { name: 'role-records', writer: 'operator', noFallback: true },
  { name: 'feature-flags', writer: 'server' },
  { name: 'runtime-config', writer: 'server' },
  { name: 'provider-bindings', writer: 'server' },
  { name: 'proxy-tiers', writer: 'operator' },
]);

/** The store's own file, in its own format: the module never knows a path. `read` is null when the file does not exist. */
export interface FileSide { read(): Promise<string | null>; write(text: string): Promise<void> }

/** What a read found: the text (null when nothing exists), where it came from, and the version tag for a conditional write (the blob's ETag; null = the blob did not exist; undefined = unknown, e.g. a file fallback). */
export interface StateRead { readonly text: string | null; readonly source: 'file' | 'blob'; readonly tag: string | null | undefined }

export interface StoreCounters {
  readonly store: string; readonly phase: Phase; readonly noFallback: boolean;
  mismatches: number; repairs: number; fallbacks: number; blobErrors: number; conflicts: number; fileWriteErrors: number;
  /** Routine tallies, never WARNed: `writes` = write() calls that reached the blob step; `compares` = blob/file comparisons made; `dualWrites` = phase 2 writes whose blob copy was written or already equal. `repairs` = a READ found drift and rewrote the blob. */
  writes: number; compares: number; dualWrites: number;
}
type CounterKey = 'mismatches' | 'repairs' | 'fallbacks' | 'blobErrors' | 'conflicts' | 'fileWriteErrors';
type TallyKey = 'writes' | 'compares' | 'dualWrites';

function phaseError(problem: string): ActionableError {
  return new ActionableError({
    goal: 'Start the site-state store', problem, location: 'server/storage/siteStateStore.ts',
    nextSteps: ['Set SITE_STATE_PHASES to comma-separated <store>=<0..5> entries naming known stores, and configure AZURE_STORAGE_ACCOUNT_URL when any phase is above 0.'], code: STATE_PHASE_INVALID,
  });
}
function unreadable(store: string, why: string): ActionableError {
  return new ActionableError({
    goal: `Read the '${store}' site state`, problem: `the blob is unreadable or disagrees with the file: ${why}`, location: 'server/storage/siteStateStore.ts',
    nextSteps: ['Treat the store as unreadable (its own refusal); check blob storage health and the store\'s phase before changing anything.'], code: STATE_UNREADABLE,
  });
}

/** `feature-flags=2,runtime-config=0` -> a map. Anything unknown, duplicated or out of range throws before the first read. */
export function parsePhases(raw: string | undefined, stores: readonly StoreSpec[]): Map<string, Phase> {
  const out = new Map<string, Phase>();
  for (const entry of (raw ?? '').split(',').map(s => s.trim()).filter(s => s !== '')) {
    const m = /^([a-z][a-z0-9-]*)=([0-9])$/.exec(entry);
    if (!m) throw phaseError(`SITE_STATE_PHASES entry "${entry.slice(0, 40)}" is not <store>=<phase 0..5>`);
    const name = m[1]!; const phase = Number(m[2]);
    if (!stores.some(s => s.name === name)) throw phaseError(`SITE_STATE_PHASES names an unknown store "${name}"`);
    if (phase > 5) throw phaseError(`SITE_STATE_PHASES gives "${name}" the phase ${phase}; phases are 0 to 5`);
    if (out.has(name)) throw phaseError(`SITE_STATE_PHASES names "${name}" twice`);
    out.set(name, phase as Phase);
  }
  return out;
}

const KEY = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

export interface SiteStateOptions {
  /** Null/undefined: no blob storage (local, desktop): a pass-through to the file at phase 0. */
  readonly port?: StateBlobPort | null;
  /** The `SITE_STATE_PHASES` text. */
  readonly phases?: string;
  readonly stores?: readonly StoreSpec[];
}

export class SiteStateStore {
  private readonly counts: StoreCounters;
  readonly phase: Phase;
  constructor(private readonly spec: StoreSpec, phase: Phase, private readonly port: StateBlobPort | null) {
    if (!port && phase > 0) throw phaseError(`the store '${spec.name}' is set to phase ${phase} but no blob storage is configured`);
    this.phase = phase;
    this.counts = { store: spec.name, phase: this.phase, noFallback: spec.noFallback === true, mismatches: 0, repairs: 0, fallbacks: 0, blobErrors: 0, conflicts: 0, fileWriteErrors: 0, writes: 0, compares: 0, dualWrites: 0 };
  }

  /** The UTC day of this process's last "compare equal" line, so a quiet week still shows that reads compared. */
  private compareEqualLoggedDay = '';

  get counters(): Readonly<StoreCounters> { return { ...this.counts }; }
  private blobName(key: string): string {
    if (!KEY.test(key)) throw phaseError(`the key "${key.slice(0, 40)}" is not a plain name`);
    return `${SITE_STATE_PREFIX}${this.spec.name}/${key}`;
  }

  /** A routine count: no WARN. */
  private tally(kind: TallyKey): void { this.counts[kind]++; }

  /** Counts an event; one WARN (and a flight-recorder entry) on the 1st, 2nd, 4th, 8th ... occurrence, naming the store and carrying the count. */
  private event(kind: CounterKey, detail: string, err?: unknown): void {
    const n = ++this.counts[kind];
    if ((n & (n - 1)) !== 0) return;
    log.server.warn({ component: 'site-state', store: this.spec.name, phase: this.phase, event: kind, count: n }, `site-state '${this.spec.name}' ${kind}: ${detail} (count ${n})`);
    if (err !== undefined) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'site-state', level: 'warn', message: `site-state '${this.spec.name}' ${kind}: ${detail}`, error: { name: (err as Error).name ?? 'Error', message: String((err as Error).message ?? err), stack: (err as Error).stack } });
    }
  }

  /** Reads one copy of the state. See the phase table at the top of the file. */
  async read(file: FileSide, key = 'current.json'): Promise<StateRead> {
    const name = this.blobName(key);
    if (this.phase <= 1) return { text: await file.read(), source: 'file', tag: undefined };
    if (this.phase === 2) {
      const text = await file.read();
      await this.shadowWithin(name, text);
      return { text, source: 'file', tag: undefined };
    }
    return this.readBlobPhase(name, file);
  }

  /** A cheap refresh of an earlier read: from phase 3 on, a conditional GET downloads nothing while the blob is unchanged. Any other case is a full `read`. */
  async refresh(previous: StateRead, file: FileSide, key = 'current.json'): Promise<StateRead> {
    if (this.phase < 3 || previous.source !== 'blob' || typeof previous.tag !== 'string') return this.read(file, key);
    try {
      const r = await this.port!.readIfChanged(this.blobName(key), previous.tag);
      if (r !== null && r.notModified) return previous;
    } catch { /* telemetry — silent by design: the full read below meets the same failure, counts it and applies this store's rule */ }
    return this.read(file, key);
  }

  /** t/3633: runs the shadow compare, but gives up waiting after the limit (counted as a blob error). What arrives late is dropped: the file may have been written since it
   *  was read, so a late compare would be wrong and a late repair would put the old text back. A write already sent is conditional, so it is refused if the blob moved. */
  private async shadowWithin(name: string, fileText: string | null): Promise<void> {
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => { expired = true; this.event('blobErrors', `the shadow compare took over ${SHADOW_COMPARE_LIMIT_MS} ms; the file was served without it`); resolve(); }, SHADOW_COMPARE_LIMIT_MS);
    });
    try { await Promise.race([this.shadow(name, fileText, () => expired), limit]); } finally { clearTimeout(timer); }
  }

  private async shadow(name: string, fileText: string | null, expired: () => boolean): Promise<void> {
    let blob: { text: string; etag: string } | null;
    try { blob = await this.port!.read(name); } catch (err) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003); a late failure was already counted by the limit */ if (!expired()) this.event('blobErrors', 'the shadow read of the blob failed', err); return; }
    if (expired()) return;
    this.tally('compares');
    if ((blob?.text ?? null) === fileText) { this.noteCompareEqual(); return; }
    this.event('mismatches', 'the blob does not equal the file');
    if (this.spec.writer === 'operator') return; // an operator-written store is only reported: the blob may be the stricter copy (revocation order), never overwritten
    if (fileText === null) return; // a file that does not exist is never copied over a blob
    if (await this.repair(name, fileText, blob?.etag ?? null, expired)) this.event('repairs', 'a read found the blob out of step and rewrote it from the file');
  }

  /** t/2429#50: zero mismatches proves nothing unless something compared. One INFO line naming the store, on the first equal compare of this process and then once per UTC day
   *  (a process that lives for a week would otherwise show only one day). Both copies absent counts as equal. */
  private noteCompareEqual(): void {
    const day = new Date().toISOString().slice(0, 10);
    if (day === this.compareEqualLoggedDay) return;
    this.compareEqualLoggedDay = day;
    log.server.info({ component: 'site-state', store: this.spec.name, phase: this.phase, event: 'compareEqual' }, `site-state '${this.spec.name}' compare: the blob equals the file`);
  }

  /** Makes the blob equal `text` against the version just read; one retry from a fresh read when another writer got there first. True when the blob ends up equal to `text` (written, or already equal), false when it could not be (counted). */
  private async repair(name: string, text: string, expected: string | null, expired: () => boolean = () => false): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (expired()) return false; // t/3633: nothing new is sent for a read that has already answered
      try { await this.port!.write(name, text, expected); return true; } catch (err) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003) */
        if (!(err instanceof StateConflictError)) { this.event('blobErrors', 'the blob write of a sync failed', err); return false; }
        this.event('conflicts', 'the sync write was refused (another writer)');
        try {
          const fresh = await this.port!.read(name);
          if (fresh?.text === text) return true;
          expected = fresh?.etag ?? null;
        } catch (e2) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003) */ this.event('blobErrors', 'the re-read before a sync retry failed', e2); return false; }
      }
    }
    return false;
  }

  private async readBlobPhase(name: string, file: FileSide): Promise<StateRead> {
    let blob: { text: string; etag: string } | null;
    try { blob = await this.port!.read(name); } catch (err) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003) */
      this.event('blobErrors', 'the blob could not be read', err);
      return this.blobFailed(file, 'the blob read failed');
    }
    if ((this.phase === 3 || this.phase === 4) && blob !== null) { // the blob is served whatever the file holds (a revocation writes blob first; a file write can fail): the file is only an advisory comparison (TL t/2426#7, Platform Architect t/2426#8)
      await this.advisoryWithin(blob.text, file);
      return { text: blob.text, source: 'blob', tag: blob.etag };
    }
    if (blob === null) {
      file = this.boundedBehindAbsentBlob(file);
      if (this.phase === 5) return { text: null, source: 'blob', tag: null };
      // t/2431: a file that cannot be read does not change what is known about the blob.
      const fileText = await file.read().catch((err: unknown) => { throw Object.assign(err as Error, { blobAbsent: true }); });
      if (fileText === null) { this.noteCompareEqual(); return { text: null, source: 'blob', tag: null }; } // nothing anywhere yet: the two copies agree (t/2429#53)
      this.event('mismatches', 'the blob is absent but the file has data');
      // t/2431: the operator lists treat a blob that is known to be missing differently from one that could not be read, so the error says which.
      return this.blobFailed(file, 'the blob is absent but the file has data', fileText).catch((err: unknown) => { throw Object.assign(err as Error, { blobAbsent: true }); });
    }
    return { text: blob.text, source: 'blob', tag: blob.etag };
  }

  /** t/3852, t/3943: with the blob absent, a no-fallback store, and every store from phase 4, asks the file only whether it has data, so a hung share must not hold the read: no answer within the limit is unreadable. */
  private boundedBehindAbsentBlob(file: FileSide): FileSide {
    if (this.phase === 3 && !this.spec.noFallback) return file; // only these are served from the file here, so they wait for it
    const read = async (): Promise<string | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          this.event('fileWriteErrors', `the blob is absent and the file did not answer within ${SHADOW_COMPARE_LIMIT_MS} ms`);
          reject(Object.assign(unreadable(this.spec.name, 'the blob is absent and the file did not answer'), { blobAbsent: true }));
        }, SHADOW_COMPARE_LIMIT_MS);
      });
      try { return await Promise.race([file.read(), limit]); } finally { clearTimeout(timer); }
    };
    return { read, write: (text) => file.write(text) };
  }

  /** t/2429: the answer is the blob, so a hung file share must not hold it up. Gives up waiting on the advisory comparison after the same limit as phase 2's and drops what arrives late. */
  private async advisoryWithin(blobText: string, file: FileSide): Promise<void> {
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => { expired = true; this.event('fileWriteErrors', `the advisory comparison took over ${SHADOW_COMPARE_LIMIT_MS} ms; the blob was served without it`); resolve(); }, SHADOW_COMPARE_LIMIT_MS);
    });
    try { await Promise.race([this.compareAdvisory(blobText, file, () => expired), limit]); } finally { clearTimeout(timer); }
  }

  /** A no-fallback store in phase 3 serves the blob whatever the file holds (a revocation writes blob first; a file write can fail). A difference is counted and WARNed, an unreadable file is a count, never an error. */
  private async compareAdvisory(blobText: string, file: FileSide, expired: () => boolean): Promise<void> {
    let fileText: string | null;
    try { fileText = await file.read(); } catch (err) { /* telemetry — silent by design: the comparison is advisory, counted and WARNed by this.event (ADR-003); a late failure was already counted by the limit */ if (!expired()) this.event('fileWriteErrors', 'the file could not be read for the advisory comparison', err); return; }
    if (expired()) return;
    this.tally('compares');
    if (fileText !== blobText) this.event('mismatches', 'the blob differs from the file (the blob was served)');
    else this.noteCompareEqual(); // t/2429#125: without the line, a matching week in phase 3 looks like a week nothing was read
  }

  /** The blob could not give an answer. Phase 3 of a store that may fall back reads the file (counted, WARNed); everything else is the store's "unreadable". */
  private async blobFailed(file: FileSide, why: string, fileText?: string): Promise<StateRead> {
    if (this.phase === 3 && !this.spec.noFallback) {
      this.event('fallbacks', `${why}; the file was read instead`);
      return { text: fileText ?? await file.read(), source: 'file', tag: undefined };
    }
    throw unreadable(this.spec.name, why);
  }

  /**
   * Writes `text`. Phase 0/1: the file. Phase 2: the file, then the blob repaired (a blob failure never fails the write). Phase 3/4: the blob against `from.tag`, then the file
   * (a failed file write is counted: the blob already has the data). Phase 5: the blob only. A refused precondition is `StateConflictError`: re-read and retry.
   * A failed blob write throws in every phase from 3 on (nothing is written to the file alone: it would be lost at the next blob read).
   */
  async write(text: string, from: StateRead, file: FileSide, key = 'current.json'): Promise<void> {
    this.assertServerWritten('write');
    const name = this.blobName(key);
    if (this.phase <= 1) { await file.write(text); return; }
    if (this.phase === 2) { await file.write(text); await this.dualWrite(name, text); return; }
    this.tally('writes');
    try {
      await this.blobWrite(name, text, from.tag);
    } catch (err) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003) */
      if (err instanceof StateConflictError) { this.event('conflicts', 'a write was refused: the blob changed since it was read'); throw err; }
      this.event('blobErrors', 'the blob write failed', err);
      throw new ActionableError({ goal: `Write the '${this.spec.name}' site state`, problem: 'the blob write failed', innerError: err, location: 'server/storage/siteStateStore.ts', nextSteps: ['Check blob storage health; nothing was written.'], code: STATE_BLOB_WRITE_FAILED });
    }
    if (this.phase === 5) return;
    try { await file.write(text); } catch (err) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003) */ this.event('fileWriteErrors', 'the file write after the blob write failed (the blob has the data)', err); }
  }

  /** The module never writes, repairs or seeds a store the server does not write (Security t/2428#3). */
  private assertServerWritten(what: string): void {
    if (this.spec.writer === 'server') return;
    throw new ActionableError({
      goal: `${what} the '${this.spec.name}' site state`, problem: 'this store is written only by an operator\'s script; the server never writes it', location: 'server/storage/siteStateStore.ts',
      nextSteps: ['Change it through the operator provisioning step (blob first for a revocation, then the file).'], code: STATE_OPERATOR_WRITTEN,
    });
  }

  private async blobWrite(name: string, text: string, tag: string | null | undefined): Promise<void> {
    let expected = tag;
    if (expected === undefined) expected = (await this.port!.read(name))?.etag ?? null; // the earlier read came from the file: the version is learned now
    await this.port!.write(name, text, expected);
  }

  /** Phase 2: after the file write, the blob copy is brought equal. A routine sync, never a repair and never a WARN: counted as `writes` and `dualWrites`, one INFO line naming the store (the counters reset at a restart; these writes are rare). */
  private async dualWrite(name: string, text: string): Promise<void> {
    this.tally('writes');
    let current: { text: string; etag: string } | null;
    try { current = await this.port!.read(name); } catch (err) { /* telemetry — silent by design: counted and WARNed by this.event (ADR-003) */ this.event('blobErrors', 'the dual write could not read the blob', err); return; }
    if (current?.text !== text && !(await this.repair(name, text, current?.etag ?? null))) return;
    this.tally('dualWrites');
    log.server.info({ component: 'site-state', store: this.spec.name, phase: this.phase, event: 'dualWrites', count: this.counts.dualWrites }, `site-state '${this.spec.name}' dual write: the blob copy is in step (count ${this.counts.dualWrites})`);
  }

  /**
   * Phase 1 (an operator copy, not a store call): copies the file to the blob if the blob is absent and reads it back. `already` when they are equal, `differs` when the blob exists
   * with other content (never overwritten), `missing-file` when there is nothing to copy, `copied` after a verified copy. Throws when the read-back does not match.
   */
  async seed(file: FileSide, key = 'current.json'): Promise<'copied' | 'already' | 'differs' | 'missing-file'> {
    this.assertServerWritten('seed');
    if (!this.port) throw phaseError('seed needs blob storage (AZURE_STORAGE_ACCOUNT_URL)');
    const name = this.blobName(key);
    const text = await file.read();
    if (text === null) return 'missing-file';
    const existing = await this.port.read(name);
    if (existing !== null) return existing.text === text ? 'already' : 'differs';
    await this.port.write(name, text, null);
    const back = await this.port.read(name);
    if (back?.text !== text) throw unreadable(this.spec.name, 'the read-back after the seed does not match the file');
    return 'copied';
  }
}

/** The module: one `SiteStateStore` per named store, all from the same blob port and the one environment setting. */
export class SiteState {
  private readonly byName = new Map<string, SiteStateStore>();
  constructor(opts: SiteStateOptions = {}) {
    const stores = opts.stores ?? SITE_STATE_STORES;
    const phases = parsePhases(opts.phases, stores);
    const port = opts.port ?? null;
    if (!port && [...phases.values()].some(p => p > 0)) throw phaseError('SITE_STATE_PHASES names a phase above 0 but no blob storage is configured');
    for (const spec of stores) this.byName.set(spec.name, new SiteStateStore(spec, phases.get(spec.name) ?? 0, port));
  }
  /** The store of that name; an unknown name throws (a typo is a bug, not phase 0). */
  store(name: string): SiteStateStore {
    const s = this.byName.get(name);
    if (!s) throw phaseError(`no site-state store named "${name}"`);
    return s;
  }
  /** Every store's phase and counters, for the admin view (t/2432). */
  counters(): StoreCounters[] { return [...this.byName.values()].map(s => s.counters); }
}
