// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2431: the three lists only an operator writes (authorized users, role records, proxy tiers), read through the site-state module. Their readers are synchronous and stay so.
 *
 *   phase 0/1   the caller's own file load, unchanged. No module call, no blob call, no timer.
 *   phase 2     the file load, then a blob compare that nobody waits for (at most once per refresh interval). Counted and logged by the module; the server never writes these lists.
 *   phase 3+    a copy of the blob held in memory, loaded before the server listens and refreshed on a timer.
 *
 * Security's ruling (t/2431#9) for phase 3+:
 *   - A read that fails or times out keeps the last good copy until it is `OPERATOR_MAX_AGE_MS` old, counted from the start of the read that produced it.
 *   - A read that succeeds and finds the blob missing or malformed makes the list unreadable at once.
 *   - A list that keeps its last good copy (`keepLastGood`, proxy tiers only) serves it with no age limit, also over a missing or malformed blob; it reads the file only if this
 *     process never had a good blob copy.
 *   - A read that has passed its timeout is never applied.
 *
 * Nothing here logs any part of a list: a parser's message can quote the text, so a failure is logged with fixed words and the error's name.
 */

import fs from 'fs/promises';
import path from 'path';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getStateRoot } from '../config.js';
import { log } from '../logger.js';
import type { FileSide, Phase, SiteStateStore, StateRead } from './siteStateStore.js';

export const OPERATOR_REFRESH_MS = 30_000;
export const OPERATOR_MAX_AGE_MS = 90_000;
export const OPERATOR_READ_TIMEOUT_MS = 5_000;
/** How often the refresh is a full read rather than a conditional one, so that the two copies are compared again (and the module's daily line written). */
export const OPERATOR_FULL_READ_MS = 12 * 60 * 60_000;

export interface OperatorListSpec<T> {
  /** The site-state store name. */
  readonly store: string;
  /** The file under the state root. */
  readonly file: string;
  /** The loader's own decoder. Throws on text the loader would refuse. */
  readonly decode: (text: string) => T;
  readonly keepLastGood?: boolean;
}

interface GoodCopy<T> { readonly value: T; readonly startedAt: number; readonly read: StateRead }

type Outcome<T> = { kind: 'good'; value: T; read: StateRead } | { kind: 'gone' } | { kind: 'failed' };

export class OperatorList<T> {
  private store: SiteStateStore | null = null;
  private good: GoodCopy<T> | null = null;
  private inFlight: Promise<void> | null = null;
  private lastCompareAt: number | null = null;
  private lastFullReadAt: number | null = null;
  private failures = 0;
  private absentLogged = false;
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(private readonly spec: OperatorListSpec<T>) {}

  get name(): string { return this.spec.store; }
  /** Not configured (desktop, tests, a tool): phase 0, the file. */
  get phase(): Phase { return this.store?.phase ?? 0; }

  /** Called once by the wiring. Also forgets everything read before, so a test can configure again. */
  configure(store: SiteStateStore | null): void {
    this.stop();
    this.store = store;
    this.good = null;
    this.inFlight = null;
    this.lastCompareAt = null;
    this.lastFullReadAt = null;
    this.failures = 0;
    this.absentLogged = false;
  }

  /**
   * The answer for this moment. `fromFile` is the caller's load as it was before this module; `fromBlob` turns the held copy into the same answer; `unreadable` is what the
   * list means when no copy may be served (never called for a `keepLastGood` list, which goes back to `fromFile` when it never had a copy).
   */
  current<R>(fromFile: () => R, fromBlob: (value: T) => R, unreadable: () => R): R {
    if (this.phase <= 1) return fromFile();
    if (this.phase === 2) {
      const answer = fromFile();
      this.compareSometimes();
      return answer;
    }
    const good = this.servable();
    if (good) return fromBlob(good.value);
    return this.spec.keepLastGood ? fromFile() : unreadable();
  }

  /** Phase 3+: true while there is a copy that may be served. */
  hasCurrent(): boolean { return this.servable() !== null; }

  private servable(): GoodCopy<T> | null {
    if (!this.good) return null;
    return this.spec.keepLastGood || Date.now() - this.good.startedAt <= OPERATOR_MAX_AGE_MS ? this.good : null;
  }

  private fileSide(): FileSide {
    const file = path.join(getStateRoot(), this.spec.file);
    return {
      read: async () => {
        try { return await fs.readFile(file, 'utf-8'); } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; // the module counts and WARNs it
          if (!this.absentLogged) { this.absentLogged = true; log.server.warn({ component: 'site-state', store: this.spec.store }, 'site-state: there is no file to compare the blob with'); }
          return null;
        }
      },
      write: () => Promise.reject(new Error('this list is written only by an operator')),
    };
  }

  private note(message: string, err?: unknown): void {
    const n = ++this.failures;
    if ((n & (n - 1)) !== 0) return;
    const name = (err as Error | undefined)?.name;
    log.server.warn({ component: 'site-state', store: this.spec.store, phase: this.phase, count: n, ...(name ? { error: name } : {}) }, `site-state '${this.spec.store}': ${message} (count ${n})`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'site-state', level: 'warn', message: `site-state '${this.spec.store}': ${message}`, data: { count: n, ...(name ? { error: name } : {}) } });
  }

  /** Phase 2: starts the module's shadow compare, at most once per interval. The caller's answer never waits for it. */
  private compareSometimes(): void {
    const now = Date.now();
    if (this.lastCompareAt !== null && now - this.lastCompareAt < OPERATOR_REFRESH_MS) return;
    this.compare();
  }

  private compare(): void {
    this.lastCompareAt = Date.now();
    this.store!.read(this.fileSide()).then(undefined, (err: unknown) => this.note('the file could not be read for the compare', err));
  }

  /** Phase 3+: one read, applied only if it answers within the timeout. Never rejects. Reads that overlap share one. */
  refresh(): Promise<void> {
    if (this.phase < 3) return Promise.resolve();
    this.inFlight ??= this.readOnce().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private async readOnce(): Promise<void> {
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<Outcome<T>>((resolve) => { timer = setTimeout(() => resolve({ kind: 'failed' }), OPERATOR_READ_TIMEOUT_MS); });
    let outcome: Outcome<T>;
    try { outcome = await Promise.race([this.fetch(startedAt), limit]); } finally { clearTimeout(timer); }
    this.apply(outcome, startedAt);
  }

  private async fetch(startedAt: number): Promise<Outcome<T>> {
    const full = !this.good || this.lastFullReadAt === null || startedAt - this.lastFullReadAt >= OPERATOR_FULL_READ_MS;
    let read: StateRead;
    try {
      read = full ? await this.store!.read(this.fileSide()) : await this.store!.refresh(this.good!.read, this.fileSide());
    } catch (err) {
      /* telemetry — silent by design: the module has counted and WARNed it; apply() records what it means for this list */
      return (err as { blobAbsent?: boolean }).blobAbsent ? { kind: 'gone' } : { kind: 'failed' };
    }
    if (full) this.lastFullReadAt = startedAt;
    if (read.text === null) return { kind: 'gone' };
    if (read.source !== 'blob') return { kind: 'failed' }; // the module's file fallback is not a blob copy
    try {
      return { kind: 'good', value: this.spec.decode(read.text), read };
    } catch (err) {
      // The error's name only: a parser's message can quote the list.
      log.server.warn({ component: 'site-state', store: this.spec.store, error: (err as Error).name }, 'site-state: the blob does not parse');
      return { kind: 'gone' };
    }
  }

  private apply(outcome: Outcome<T>, startedAt: number): void {
    if (outcome.kind === 'good') { this.good = { value: outcome.value, startedAt, read: outcome.read }; return; }
    if (outcome.kind === 'gone' && !this.spec.keepLastGood) this.good = null;
    const what = outcome.kind === 'gone' ? 'the blob is missing or malformed' : 'the blob was not read';
    this.note(`${what}; ${this.servable() ? 'the last good copy is served' : this.spec.keepLastGood ? 'no good copy yet, the file is read' : 'the list is unreadable'}`);
  }

  /** The server's timers (unref'd: they never keep a process waiting). Phase 2: a compare shortly after start and then twice a day. Phase 3+: the refresh. */
  start(): void {
    this.stop();
    if (this.phase === 2) {
      this.timers = [setTimeout(() => this.compare(), OPERATOR_REFRESH_MS), setInterval(() => this.compare(), OPERATOR_FULL_READ_MS)];
    } else if (this.phase >= 3) {
      this.timers = [setInterval(() => { void this.refresh(); }, OPERATOR_REFRESH_MS)];
    }
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
}
