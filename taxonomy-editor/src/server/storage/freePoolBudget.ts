// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { randomUUID } from 'crypto';
import { BlobServiceClient, type ContainerClient, type BlockBlobClient } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { userContentContainer, isUserContentContainerConfigured } from './userContentContainer.js';
// t/744: the two race/absence checks live with the generic JSON document store; one copy for both.
import { isBlobNotFound as isNotFound, isBlobPreconditionFailed as isPreconditionFailed } from './jsonDocStore.js';

/**
 * FreePoolBudget — the free Gemini pool's global daily spending cap (t/4410
 * item 3), shared across every user and every replica, persisted across
 * restarts. In t/3230, one anonymous debate drained the pool mid-run with no
 * global accounting to stop it.
 *
 * `BlobFreePoolBudget` below is the blob-backed implementation (t/4484
 * AC2-6), built against this contract so ServerAPI's t/4485 could build
 * its consumer in parallel against the interface alone.
 *
 * Lifecycle: `reserve()` before a call is made (an estimate), `commit()`
 * once the real usage is known (reconciling the estimate to actual),
 * `release()` if the call never happens (e.g. the debate ends early and
 * returns its unused budget). An uncommitted reservation that is never
 * committed, released, or renewed expires on its own TTL, so a crashed
 * holder never leaks budget forever (AC4).
 *
 * **Long-running holders (TL p/538#197 point 1):** t/4485 reserves a whole
 * debate's budget up front, and prod debates run p50 3.4 min, p90 187 min,
 * max 516 min (t/4410#6). A TTL short enough to recover a crashed holder
 * quickly would expire a live debate's reservation long before it's done,
 * leaving its remaining calls unaccounted. `renew()` is the heartbeat a
 * long-running holder calls periodically (well under the TTL) to keep its
 * reservation alive — implementations must document their TTL and the
 * renewal cadence that stays safely under it.
 *
 * **Debate admission control (TL p/538#199, decision on t/4485#5):**
 * `reserveForKey`/`drawDown`/`openCountForPrefix` are a second lifecycle, key
 * rather than id driven, for admitting a whole debate once and tracking its
 * usage across every round without a client-round-tripped reservation id.
 * `reserveForKey`-created reservations follow the same TTL-expiry contract as
 * `reserve()`'s — except that on expiry, the store releases only the *unused
 * remainder* (the gap between the held estimate and whatever `drawDown`
 * actually recorded), WARN-logged, never the already-happened usage itself.
 */
export interface FreePoolBudget {
  /** Reserve estimated usage before making a call. Refuses (does not throw)
   *  when the cap would be exceeded or the store can't be reached — the
   *  pool fails CLOSED, never open (t/3230). */
  reserve(req: FreePoolBudgetRequest): Promise<FreePoolBudgetReserveResult>;

  /** Extend a reservation's TTL — the heartbeat a long-running holder (a
   *  multi-hour debate) calls periodically to keep its reservation from
   *  expiring mid-run. Returns `false` if the reservation is already gone
   *  (expired, committed, or released) — the caller must then stop or
   *  re-reserve, since its budget is no longer held. Never throws for a
   *  missing reservation; only a genuine store failure throws. */
  renew(reservationId: string): Promise<boolean>;

  /** Reconcile a reservation's estimate to its actual usage once the call
   *  has completed. A reservation unknown to the store (already expired, or
   *  an invalid id) is a no-op, not an error — the caller has nothing left
   *  to reconcile either way.
   *
   *  **Actual usage is always recorded, even past the cap (TL p/538#197
   *  point 4):** the call already happened, so usage is never under-counted
   *  to make the books look clean — `commit` records the real numbers
   *  unconditionally, and the *next* `reserve` is what refuses once that
   *  pushes the day over its cap. */
  commit(reservationId: string, actual: FreePoolBudgetUsage): Promise<void>;

  /** Return a reservation's budget unused (the call never happened). Same
   *  no-op-on-unknown-id contract as `commit`. */
  release(reservationId: string): Promise<void>;

  /** t/863: end a reservation now, with the outcome the TTL sweep would give it later. A keyed reservation
   *  (`reserveForKey`) that has drawn calls or tokens is committed at the drawn amount (the spend stays counted, the
   *  unused remainder of the hold is freed); one that drew nothing, and any legacy `reserve()` entry, is deleted.
   *  Use this, not `release`, at the end of a run that drew down: `release` deletes the record and so erases drawn
   *  spend. Idempotent, a no-op for an unknown or already-committed id, and never throws (a failure is recorded and
   *  the reservation expires on its own TTL, as before). */
  settleKey(reservationId: string): Promise<void>;

  /** Current usage against today's caps.
   *
   *  **When the store is unreachable, this throws** (an `ActionableError`),
   *  never a zeroed or sentinel result — t/4485's gauge and its 80% alert
   *  read off this value, and a silent zero would display as "plenty left"
   *  when the truth is "unknown." A caller that wants to degrade gracefully
   *  (e.g. hide the gauge) catches the throw explicitly; nothing here can be
   *  mistaken for real headroom. */
  headroom(): Promise<FreePoolBudgetHeadroom>;

  /** Idempotent-per-live-key reservation (t/4485 phase 2 debate admission).
   *  If a live (unexpired, uncommitted) reservation already exists for
   *  `req.key`, returns it unchanged — same `reservationId`, same TTL,
   *  `existing: true`. This call does NOT renew it (call `drawDown` or
   *  `renew` for that) — `reserveForKey` only decides "is there already one
   *  of these", not "keep this one alive". Otherwise reserves the full
   *  estimate as a new reservation (`existing: false`), same fail-closed
   *  refusal contract as `reserve`. **Must be safe across replicas:** two
   *  replicas calling this for the same key at the same moment must agree
   *  on one reservation, never create two.
   *
   *  **`req.maxOpenForPrefix` (TL p/538#201 point 2), when supplied, is
   *  enforced in the SAME atomic write as the reservation itself** — not a
   *  separate `openCountForPrefix` check beforehand, which would be a
   *  check-then-act race across replicas (the exact denial-of-service gap
   *  this guard exists to close: two simultaneous new debates from the
   *  same requester both seeing a stale "under the limit" count and both
   *  getting admitted). Refuses with `{ok:false, reason:'debate_limit'}`
   *  when admitting this key would push the live count under that prefix
   *  past `max`. An existing live reservation for `req.key` itself is
   *  returned as usual (idempotent hit) without being counted twice
   *  against its own limit. */
  reserveForKey(req: FreePoolBudgetKeyRequest): Promise<FreePoolBudgetReserveForKeyResult>;

  /** Record actual usage against an open reservation and renew its TTL in
   *  the same call — the per-round heartbeat for a running debate.
   *
   *  **Usage accumulates additively across calls** (unlike `commit`, which
   *  replaces the estimate once with a final total) — a real call's usage
   *  is never dropped by a later `drawDown`. **Never refuses, even past the
   *  reservation's original estimate** — overdraft is recorded in full; the
   *  *next admission* (`reserveForKey`) is what refuses once the day is
   *  over its cap, same principle as `commit` recording actual usage past
   *  the cap.
   *
   *  **Returns the running totals (TL p/538#201 point 1)** so the caller
   *  can enforce its own overdraft policy (t/4485#5: fall back to per-call
   *  `reserve` past 2× the estimate) — the store stays policy-free, and a
   *  caller can't keep this count itself since it would be wrong across
   *  replicas. **Returns `null`** if the reservation is unknown to the store
   *  (already expired) — a no-op, same contract as `commit`, not an error. */
  drawDown(reservationId: string, actual: FreePoolBudgetUsage): Promise<FreePoolBudgetDrawDownResult | null>;

  /** Count currently-open (unexpired, uncommitted) reservations whose key
   *  starts with `prefix` — **diagnostics and the headroom gauge only**
   *  (TL p/538#201 point 2). **Not the enforcement point for the
   *  per-requester open-debate limit** — this count, read separately and
   *  followed by a `reserveForKey` call, is a check-then-act race across
   *  replicas (two simultaneous new debates from the same requester can
   *  both see count 1 and both get admitted). The real limit is
   *  `reserveForKey`'s `maxOpenForPrefix`, enforced inside its own atomic
   *  write. */
  openCountForPrefix(prefix: string): Promise<number>;
}

/** `drawDown`'s running totals — what the caller needs to enforce its own
 *  overdraft policy (the store itself never refuses a draw-down). */
export interface FreePoolBudgetDrawDownResult {
  drawnCalls: number;
  drawnTokens: number;
  estimateCalls: number;
  estimateTokens: number;
}

export interface FreePoolBudgetRequest {
  /** Estimated call count this reservation will consume (usually 1). */
  calls: number;
  /** Estimated token count (prompt + completion) this reservation will consume. */
  tokens: number;
  /** Caller-supplied correlation id (e.g. a debate id) — logged on refusal
   *  or TTL expiry for diagnosis. Never parsed or validated by the store. */
  key: string;
}

export interface FreePoolBudgetUsage {
  calls: number;
  tokens: number;
}

/**
 * A discriminated union (TL p/538#197 point 2) — `resetsAt` only has meaning
 * for `'daily_cap'`, so it only exists on that variant. A caller showing
 * "try again at 00:00 UTC" for a `'storage_unavailable'` refusal would be
 * showing a made-up time for an outage that has no reset schedule at all.
 *
 * `'daily_cap'` — the request would push usage past today's cap; routine,
 * expected to happen under load, try again after `resetsAt`.
 * `'storage_unavailable'` — the budget store couldn't be reached, so the
 * pool fails closed (t/3230: never fail open) rather than let an
 * unaccountable call through. Distinct from `'daily_cap'` because the two
 * mean different things to a human reading logs or an alert: the pool being
 * out of budget is routine, but not being able to tell whether it is is an
 * infrastructure problem worth paging on.
 */
export type FreePoolBudgetReserveResult =
  | { ok: true; reservationId: string }
  | { ok: false; reason: 'daily_cap'; resetsAt: string }
  | { ok: false; reason: 'storage_unavailable' };

export interface FreePoolBudgetKeyRequest {
  /** Caller-scoped correlation key, e.g. `"debate:<principal-or-ip>:<debateId>"`.
   *  Never parsed or validated by the store — the caller owns its structure
   *  and uses it for `maxOpenForPrefix`'s / `openCountForPrefix`'s prefix
   *  matching. */
  key: string;
  /** Estimated call count the FULL reservation will consume (the whole
   *  debate's estimate, not one round). */
  calls: number;
  /** Estimated token count the full reservation will consume. */
  tokens: number;
  /** Optional, atomic per-requester open-reservation limit (TL p/538#201
   *  point 2) — e.g. `{ prefix: "debate:<principal-or-ip>:", max: 2 }`.
   *  Enforced inside this call's own CAS write; see the method doc comment
   *  for why this can't be a separate `openCountForPrefix` check. */
  maxOpenForPrefix?: { prefix: string; max: number };
}

/** Same shape as `FreePoolBudgetReserveResult`, plus `existing` on the `ok`
 *  branch — `reserveForKey` is idempotent per live key, so a caller needs to
 *  know whether this is the reservation it just created or one that was
 *  already there (e.g. so it knows whether to run first-round admission
 *  logic again) — and a `'debate_limit'` refusal for `maxOpenForPrefix`. */
export type FreePoolBudgetReserveForKeyResult =
  | { ok: true; reservationId: string; existing: boolean }
  | { ok: false; reason: 'daily_cap'; resetsAt: string }
  | { ok: false; reason: 'storage_unavailable' }
  | { ok: false; reason: 'debate_limit' };

export interface FreePoolBudgetHeadroom {
  callsUsed: number;
  callsCap: number;
  /** Tokens counted against the cap: `tokensHeld + tokensDrawn`. */
  tokensUsed: number;
  /** t/863: tokens promised to open reservations and not yet drawn (a worst-case hold nobody has released or committed). */
  tokensHeld: number;
  /** t/863: tokens actually spent: committed reservations plus what open keyed reservations have drawn so far. */
  tokensDrawn: number;
  /** `null` when no token cap is configured — the call cap binds first. */
  tokensCap: number | null;
  /** The UTC calendar day this headroom covers, `YYYY-MM-DD`. */
  day: string;
}

// ── Blob-backed implementation (t/4484 AC2-6) ───────────────────────────────

/** One reservation's bookkeeping inside a day's budget document.
 *
 *  `calls`/`tokens`: for a legacy `reserve()` entry, the estimate until
 *  `commit()` replaces it with the actual. For a `reserveForKey` entry, the
 *  running total `drawDown` accumulates into (starts at 0).
 *
 *  `reservedCalls`/`reservedTokens` (t/4491 AC2-5): the fixed original
 *  estimate from `reserveForKey`, read but never mutated by `drawDown`.
 *  Undefined on every legacy `reserve()` entry. */
interface ReservationRecord {
  calls: number;
  tokens: number;
  reservedCalls?: number;
  reservedTokens?: number;
  key: string;
  createdAt: string;
  /** Absent once `committed` — a committed reservation is final accounting
   *  for the day and never expires. */
  expiresAt: string | null;
  committed: boolean;
}

/** One UTC day's budget ledger — the entire contents of one blob. */
interface BudgetDoc {
  day: string;
  callsCap: number;
  tokensCap: number | null;
  reservations: Record<string, ReservationRecord>;
}

export interface BlobFreePoolBudgetOptions {
  /** e.g. https://<account>.blob.core.windows.net — from AZURE_STORAGE_ACCOUNT_URL. */
  accountUrl: string;
  /** Default: `userContentContainer()` — the same env-resolved container every other
   *  user-content store uses, so staging stays isolated (t/4733), under a path no user
   *  content ever uses. */
  container?: string;
  /** Default `'_system/free-pool-budget'`. */
  blobPrefix?: string;
  /** The day's call cap. TL p/538#195: starts at 1,500/day — the caller
   *  resolves this from config/env; this class takes a plain number. */
  callsCap: number;
  /** Unset (`null`/`undefined`) when the call cap binds first. */
  tokensCap?: number | null;
  /** How long an uncommitted reservation survives without a `renew()`.
   *  Default 2 minutes. This is a field in a document we control, not an
   *  Azure Blob lease, so it is NOT bound by Blob's 15-60s lease-duration
   *  limit — callers of long operations (a multi-hour debate) must call
   *  `renew()` well under this, not at the lease-duration ceiling. */
  reservationTtlMs?: number;
  /** Bounded retries on an ETag CAS conflict (412) before giving up as
   *  `'storage_unavailable'`. Default 5. */
  maxCasRetries?: number;
  /** Test seam: inject a pre-built client (e.g. an Azurite shared-key client). */
  serviceClient?: BlobServiceClient;
  /** Test seam (t/4549): the clock used for every TTL/expiry decision
   *  (reservation `expiresAt`, sweep comparisons, the day key). Default
   *  `() => new Date()`. A real wall-clock `setTimeout` wait for TTL
   *  expiry in a test is exactly the t/4502 class of flake (tight margins
   *  under CI load) — tests inject a fake clock here and advance it
   *  explicitly instead, making expiry deterministic rather than
   *  timing-sensitive. */
  now?: () => Date;
}

const DEFAULT_BLOB_PREFIX = '_system/free-pool-budget';
const DEFAULT_RESERVATION_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MAX_CAS_RETRIES = 5;

function todayUtc(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

function nextUtcMidnightIso(now: Date = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0));
  return next.toISOString();
}

function freshDoc(day: string, callsCap: number, tokensCap: number | null): BudgetDoc {
  return { day, callsCap, tokensCap, reservations: {} };
}

function wrapBudgetError(err: unknown, op: string, blobName: string): ActionableError {
  return new ActionableError({
    goal: `Free pool budget ${op}`,
    problem: `Budget operation "${op}" failed for "${blobName}": ${(err as Error)?.message ?? String(err)}`,
    location: `BlobFreePoolBudget.${op}`,
    nextSteps: [
      'Verify the storage account is reachable and the managed identity has data-plane access',
      'Check Azure Blob service health and retry',
    ],
    innerError: err,
  });
}

/**
 * `BlobFreePoolBudget` — the blob-backed `FreePoolBudget`. One JSON blob per
 * UTC day (`{blobPrefix}/{day}.json`), ETag-conditional read-modify-write for
 * cross-replica atomicity (AC2) — optimistic CAS, not `BlobLease`'s exclusive
 * lease: each call here is one atomic RMW, not a held critical section, so
 * concurrent reservations for *different* amounts don't serialize against
 * each other the way an exclusive lease would.
 *
 * Day-keying makes the 00:00 UTC rollover free (AC6) — a new day is simply a
 * blob that doesn't exist yet, seeded on first use via `ifNoneMatch: '*'`.
 *
 * `reservationId` is `"{day}:{uuid}"` — the interface treats it as opaque, so
 * `renew`/`commit`/`release` can find the right day's blob without a
 * cross-day search or a second index.
 */
export class BlobFreePoolBudget implements FreePoolBudget {
  private readonly containerClient: ContainerClient;
  private readonly blobPrefix: string;
  private readonly callsCap: number;
  private readonly tokensCap: number | null;
  private readonly reservationTtlMs: number;
  private readonly maxCasRetries: number;
  private readonly now: () => Date;

  constructor(opts: BlobFreePoolBudgetOptions) {
    const service = opts.serviceClient
      ?? new BlobServiceClient(opts.accountUrl, new DefaultAzureCredential());
    this.containerClient = service.getContainerClient(opts.container ?? userContentContainer());
    this.blobPrefix = opts.blobPrefix ?? DEFAULT_BLOB_PREFIX;
    this.callsCap = opts.callsCap;
    this.tokensCap = opts.tokensCap ?? null;
    this.reservationTtlMs = opts.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS;
    this.maxCasRetries = opts.maxCasRetries ?? DEFAULT_MAX_CAS_RETRIES;
    this.now = opts.now ?? (() => new Date());
  }

  /** t/4733: admission and headroom compare against THIS process's configured caps, never
   *  `doc.callsCap`/`doc.tokensCap`. The doc's caps are written once by whichever process
   *  creates the day's blob (kept for forensics only) — trusting them let staging's cap of 5
   *  limit prod for a whole day when both shared one blob. */
  private overCap(doc: BudgetDoc, req: { calls: number; tokens: number }): boolean {
    const used = this.usage(doc);
    if (used.calls + req.calls > this.callsCap) return true;
    return this.tokensCap !== null && used.tokens + req.tokens > this.tokensCap;
  }

  private blobClientFor(day: string): BlockBlobClient {
    return this.containerClient.getBlockBlobClient(`${this.blobPrefix}/${day}.json`);
  }

  private dayOf(reservationId: string): string {
    const i = reservationId.indexOf(':');
    return i < 0 ? reservationId : reservationId.slice(0, i);
  }

  /** Download + parse a day's doc and its ETag. `null` if the blob doesn't
   *  exist yet (a fresh day). Throws `ActionableError` on a genuine failure. */
  private async download(day: string): Promise<{ doc: BudgetDoc; etag: string } | null> {
    const client = this.blobClientFor(day);
    try {
      const resp = await client.download();
      const chunks: Buffer[] = [];
      for await (const chunk of resp.readableStreamBody ?? []) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array | string));
      }
      const doc = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as BudgetDoc;
      if (!resp.etag) {
        throw wrapBudgetError(new Error('download succeeded but returned no ETag'), 'download', client.name);
      }
      return { doc, etag: resp.etag };
    } catch (err) {
      if (isNotFound(err)) return null;
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'error',
        message: `download failed: ${client.name}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw err instanceof ActionableError ? err : wrapBudgetError(err, 'download', client.name);
    }
  }

  /** Sweep expired, uncommitted reservations out of `doc` in place.
   *
   *  t/4491 AC5: a key-based entry (`reservedCalls !== undefined`) that has
   *  drawn any real usage (`calls > 0 || tokens > 0`) is auto-committed in
   *  place instead of deleted — the usage that already happened must never
   *  be erased from today's accounting; only the unused gap between the
   *  held estimate and the drawn total disappears (that gap simply stops
   *  being counted once `committed: true` drops it out of `usage()`'s
   *  `reservedCalls` max). A zero-draw key-based entry, and every legacy
   *  `reserve()` entry (which never carries `reservedCalls`), deletes
   *  exactly as before. Returns the swept ids split by what happened, so the
   *  caller can WARN with a message that names which case it was. */
  private sweepExpired(doc: BudgetDoc, now: Date): { deleted: string[]; autoCommitted: string[] } {
    const deleted: string[] = [];
    const autoCommitted: string[] = [];
    const nowMs = now.getTime();
    for (const [id, r] of Object.entries(doc.reservations)) {
      if (r.committed || r.expiresAt === null || new Date(r.expiresAt).getTime() > nowMs) continue;
      const isKeyBased = r.reservedCalls !== undefined;
      const hasDrawn = r.calls > 0 || r.tokens > 0;
      if (isKeyBased && hasDrawn) {
        r.committed = true;
        r.expiresAt = null;
        delete r.reservedCalls;
        delete r.reservedTokens;
        autoCommitted.push(id);
      } else {
        delete doc.reservations[id];
        deleted.push(id);
      }
    }
    return { deleted, autoCommitted };
  }

  /** `reservedCalls`/`reservedTokens` (t/4491): the fixed estimate a
   *  `reserveForKey` reservation holds, counted instead of the running drawn
   *  total whenever the drawn total hasn't yet overdrafted past it — so
   *  other callers' cap checks see the full held promise, not a
   *  momentarily-smaller "nothing drawn down yet" number. Once `drawDown`
   *  pushes the running total past the estimate (AC3 allows this, never
   *  refuses), the larger real total counts instead, keeping the cap honest
   *  against actual spend. Legacy `reserve()` entries are unaffected
   *  (`reservedCalls` undefined → `max(r.calls, r.calls)` is just `r.calls`). */
  private usage(doc: BudgetDoc): { calls: number; tokens: number; tokensDrawn: number } {
    let calls = 0, tokens = 0, tokensDrawn = 0;
    for (const r of Object.values(doc.reservations)) {
      calls += Math.max(r.calls, r.reservedCalls ?? r.calls);
      tokens += Math.max(r.tokens, r.reservedTokens ?? r.tokens);
      // Drawn = real spend: a committed record's tokens, or a keyed record's running total. A legacy open
      // reserve() entry's tokens are only an estimate, so it is all held.
      if (r.committed || r.reservedTokens !== undefined) tokensDrawn += r.tokens;
    }
    return { calls, tokens, tokensDrawn };
  }

  /**
   * Read-modify-write a day's doc with a bounded CAS retry on 412. `mutate`
   * returns the result to hand back to the caller, or `undefined` to signal
   * "don't write, nothing changed" (an RMW the caller decided to skip after
   * seeing the current state, e.g. `commit`/`release` on an unknown id).
   *
   * `skipWrite` (t/4491): set on the returned outcome to return `result`
   * WITHOUT uploading, even though `mutate` ran — needed for
   * `reserveForKey`'s idempotent-hit path and its `daily_cap`/`debate_limit`
   * refusals, none of which change the doc. Distinct from returning
   * `undefined` (which also skips the write) only in that `skipWrite` still
   * carries a `result` to return — existing callers (`reserve`/`renew`/
   * `commit`/`release`) never set it, so their behavior is unchanged.
   *
   * Throws on a genuine failure or CAS-retry exhaustion — callers translate
   * that into their own fail-closed contract (reserve/renew vs. commit/
   * release vs. headroom all differ, per the interface doc comments).
   */
  /** Extracted from rmw() to keep its own complexity under budget. */
  private warnSweptReservations(deleted: string[], autoCommitted: string[]): void {
    for (const id of deleted) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'warn',
        message: `Reservation expired without commit/release: ${id}`,
        data: { reservationId: id },
      });
    }
    for (const id of autoCommitted) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'warn',
        message: `reserveForKey reservation expired with drawn usage — auto-committed the drawn amount, released the unused remainder: ${id}`,
        data: { reservationId: id },
      });
    }
  }

  private async rmw<T>(
    day: string, mutate: (doc: BudgetDoc) => { result: T; skipWrite?: boolean } | undefined,
  ): Promise<T> {
    const client = this.blobClientFor(day);
    let lastErr: unknown;
    for (let attempt = 0; attempt < this.maxCasRetries; attempt++) {
      const current = await this.download(day);
      const doc = current?.doc ?? freshDoc(day, this.callsCap, this.tokensCap);
      const now = this.now();
      const { deleted, autoCommitted } = this.sweepExpired(doc, now);
      this.warnSweptReservations(deleted, autoCommitted);
      const outcome = mutate(doc);
      if (outcome === undefined) return undefined as unknown as T; // nothing to write
      if (outcome.skipWrite) return outcome.result; // mutate inspected state but made no change
      const body = JSON.stringify(doc);
      try {
        await client.upload(body, Buffer.byteLength(body), {
          conditions: current ? { ifMatch: current.etag } : { ifNoneMatch: '*' },
        });
        return outcome.result;
      } catch (err) {
        if (isPreconditionFailed(err)) { lastErr = err; continue; } // lost the race — re-download and retry
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'free-pool-budget', level: 'error',
          message: `upload failed: ${client.name}`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        throw wrapBudgetError(err, 'upload', client.name);
      }
    }
    throw wrapBudgetError(lastErr ?? new Error('CAS retries exhausted'), 'rmw', client.name);
  }

  async reserve(req: FreePoolBudgetRequest): Promise<FreePoolBudgetReserveResult> {
    const day = todayUtc(this.now());
    try {
      return await this.rmw<FreePoolBudgetReserveResult>(day, (doc) => {
        if (this.overCap(doc, req)) {
          return { result: { ok: false, reason: 'daily_cap', resetsAt: nextUtcMidnightIso(this.now()) } };
        }
        const reservationId = `${day}:${randomUUID()}`;
        const now = this.now();
        doc.reservations[reservationId] = {
          calls: req.calls, tokens: req.tokens, key: req.key,
          createdAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + this.reservationTtlMs).toISOString(),
          committed: false,
        };
        return { result: { ok: true, reservationId } };
      });
    } catch (err) {
      // reserve() never throws (interface contract) — a genuine store
      // failure or CAS-retry exhaustion both fail CLOSED (t/3230).
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'error',
        message: 'reserve failed; refusing (fail closed)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { ok: false, reason: 'storage_unavailable' };
    }
  }

  async renew(reservationId: string): Promise<boolean> {
    const day = this.dayOf(reservationId);
    try {
      return await this.rmw<boolean>(day, (doc) => {
        const r = doc.reservations[reservationId];
        if (!r || r.committed) return { result: false };
        r.expiresAt = new Date(this.now().getTime() + this.reservationTtlMs).toISOString();
        return { result: true };
      });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'error',
        message: `renew failed: ${reservationId}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw err; // renew() throws on a genuine store failure (interface contract)
    }
  }

  async commit(reservationId: string, actual: FreePoolBudgetUsage): Promise<void> {
    const day = this.dayOf(reservationId);
    try {
      await this.rmw<void>(day, (doc) => {
        const r = doc.reservations[reservationId];
        if (!r || r.committed) return undefined; // unknown/already-resolved id — no-op
        r.calls = actual.calls; r.tokens = actual.tokens; r.committed = true; r.expiresAt = null;
        return { result: undefined };
      });
    } catch (err) {
      // commit() never throws — the call already happened; a storage
      // failure here can't undo it, so it's best-effort, WARN-logged.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'warn',
        message: `commit failed — usage not recorded for this reservation: ${reservationId}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  }

  async release(reservationId: string): Promise<void> {
    const day = this.dayOf(reservationId);
    try {
      await this.rmw<void>(day, (doc) => {
        const r = doc.reservations[reservationId];
        if (!r || r.committed) return undefined; // unknown/already-resolved id — no-op
        delete doc.reservations[reservationId];
        return { result: undefined };
      });
    } catch (err) {
      // Same best-effort contract as commit(): never throws.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'warn',
        message: `release failed — reservation left staged, will expire on its own TTL: ${reservationId}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  }

  async settleKey(reservationId: string): Promise<void> {
    const day = this.dayOf(reservationId);
    try {
      await this.rmw<void>(day, (doc) => {
        const r = doc.reservations[reservationId];
        if (!r || r.committed) return undefined; // unknown or already settled: no-op
        if (r.reservedCalls !== undefined && (r.calls > 0 || r.tokens > 0)) {
          // Same as sweepExpired's early outcome: keep what was drawn, drop the unused hold.
          r.committed = true;
          r.expiresAt = null;
          delete r.reservedCalls;
          delete r.reservedTokens;
        } else {
          delete doc.reservations[reservationId];
        }
        return { result: undefined };
      });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'warn',
        message: `settleKey failed — reservation left staged, will expire on its own TTL: ${reservationId}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    }
  }

  async headroom(): Promise<FreePoolBudgetHeadroom> {
    const day = todayUtc(this.now());
    try {
      const current = await this.download(day);
      const doc = current?.doc ?? freshDoc(day, this.callsCap, this.tokensCap);
      this.sweepExpired(doc, this.now());
      const used = this.usage(doc);
      return { callsUsed: used.calls, callsCap: this.callsCap, tokensUsed: used.tokens, tokensHeld: used.tokens - used.tokensDrawn, tokensDrawn: used.tokensDrawn, tokensCap: this.tokensCap, day };
    } catch (err) {
      // headroom() throws on a genuine failure (interface contract) —
      // never a zeroed result that could misread as "plenty left".
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'error',
        message: 'headroom failed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw err instanceof ActionableError ? err : wrapBudgetError(err, 'headroom', day);
    }
  }

  // t/4491 AC2-5: the implementation follow-up to the AC1 types-only stubs.
  async reserveForKey(req: FreePoolBudgetKeyRequest): Promise<FreePoolBudgetReserveForKeyResult> {
    const day = todayUtc(this.now());
    try {
      return await this.rmw<FreePoolBudgetReserveForKeyResult>(day, (doc) => {
        // AC2: a live reservation for this exact key already exists — return
        // it unchanged, inside the same CAS pass as everything else below, so
        // a concurrent replica racing this call either sees the pre-write
        // state (creates it) or the post-write state (finds it) — never both.
        const existingEntry = Object.entries(doc.reservations)
          .find(([, r]) => !r.committed && r.key === req.key);
        if (existingEntry) {
          return { result: { ok: true, reservationId: existingEntry[0], existing: true }, skipWrite: true };
        }

        // TL p/538#201 point 2: enforced in this SAME atomic write, not a
        // separate openCountForPrefix check beforehand (a check-then-act
        // race across replicas).
        if (req.maxOpenForPrefix) {
          const { prefix, max } = req.maxOpenForPrefix;
          const openCount = Object.values(doc.reservations).filter(r => !r.committed && r.key.startsWith(prefix)).length;
          if (openCount >= max) {
            return { result: { ok: false, reason: 'debate_limit' }, skipWrite: true };
          }
        }

        if (this.overCap(doc, req)) {
          return { result: { ok: false, reason: 'daily_cap', resetsAt: nextUtcMidnightIso(this.now()) }, skipWrite: true };
        }

        const reservationId = `${day}:${randomUUID()}`;
        const now = this.now();
        doc.reservations[reservationId] = {
          calls: 0, tokens: 0, reservedCalls: req.calls, reservedTokens: req.tokens, key: req.key,
          createdAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + this.reservationTtlMs).toISOString(),
          committed: false,
        };
        return { result: { ok: true, reservationId, existing: false } };
      });
    } catch (err) {
      // Same fail-closed contract as reserve() — never throws.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'error',
        message: 'reserveForKey failed; refusing (fail closed)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { ok: false, reason: 'storage_unavailable' };
    }
  }

  async drawDown(reservationId: string, actual: FreePoolBudgetUsage): Promise<FreePoolBudgetDrawDownResult | null> {
    const day = this.dayOf(reservationId);
    try {
      return await this.rmw<FreePoolBudgetDrawDownResult | null>(day, (doc) => {
        const r = doc.reservations[reservationId];
        if (!r || r.committed) return { result: null, skipWrite: true }; // unknown/already-resolved id — no-op, not an error
        // AC3: additive, never replaces; never refuses, even past the
        // reservation's own estimate (overdraft is recorded in full — the
        // NEXT admission is what refuses, per the interface doc comment).
        r.calls += actual.calls;
        r.tokens += actual.tokens;
        r.expiresAt = new Date(this.now().getTime() + this.reservationTtlMs).toISOString(); // the heartbeat
        return {
          result: {
            drawnCalls: r.calls, drawnTokens: r.tokens,
            estimateCalls: r.reservedCalls ?? r.calls, estimateTokens: r.reservedTokens ?? r.tokens,
          },
        };
      });
    } catch (err) {
      // Same best-effort contract as commit(): the usage already happened;
      // a storage failure here can't undo it. Caller sees null either way
      // (unknown id vs. genuine failure are indistinguishable to drawDown's
      // own no-throw contract) but gets a WARN trail for diagnosis.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'warn',
        message: `drawDown failed — usage recorded in-memory only for this round, will be retried next round: ${reservationId}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    }
  }

  async openCountForPrefix(prefix: string): Promise<number> {
    // AC4: diagnostics/gauge only — download-only, no rmw, no write. A
    // thrown error here must not be mistaken for "zero open" (same contract
    // as headroom()).
    const day = todayUtc(this.now());
    try {
      const current = await this.download(day);
      const doc = current?.doc ?? freshDoc(day, this.callsCap, this.tokensCap);
      this.sweepExpired(doc, this.now());
      return Object.values(doc.reservations).filter(r => !r.committed && r.key.startsWith(prefix)).length;
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'free-pool-budget', level: 'error',
        message: `openCountForPrefix failed: ${prefix}`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw err instanceof ActionableError ? err : wrapBudgetError(err, 'openCountForPrefix', day);
    }
  }
}

let globalFreePoolBudget: FreePoolBudget | null = null;

/** t/4733: what the wired store was configured with — surfaced on `/health` so a staging/prod
 *  container share or a wrong cap is visible by curl, not inferred. Null while unwired. */
export interface FreePoolBudgetConfig { container: string; callsCap: number; tokensCap: number | null }
let globalFreePoolBudgetConfig: FreePoolBudgetConfig | null = null;

export function initFreePoolBudget(opts: BlobFreePoolBudgetOptions): FreePoolBudget {
  globalFreePoolBudget = new BlobFreePoolBudget(opts);
  globalFreePoolBudgetConfig = { container: opts.container ?? userContentContainer(), callsCap: opts.callsCap, tokensCap: opts.tokensCap ?? null };
  return globalFreePoolBudget;
}

export function getFreePoolBudgetConfig(): FreePoolBudgetConfig | null {
  return globalFreePoolBudget ? globalFreePoolBudgetConfig : null;
}

// t/4677: Boot-time initialization guard. Extract env vars, validate cap, and call initFreePoolBudget.
// Logs WARN if unset (local/Electron mode); validates cap and falls back to 1500 if NaN or ≤0.
// init parameter is injectable for testing (allows injecting a throwing init).
// t/812: admission (overCap) compares against THIS process's configured caps, never the caps stored in the day's
// document (t/4733; those are forensics only). So a changed FREE_POOL_DAILY_CALLS_CAP / FREE_POOL_DAILY_TOKENS_CAP
// applies as soon as the new revision serves, mid-day included, and two replicas can briefly differ during a swap.
// info is optional so existing injected loggers keep working (t/812).
type BootLogger = { server: { warn(obj: object, msg: string): void; error(obj: object, msg: string): void; info?(obj: object, msg: string): void } };

/** t/812: FREE_POOL_DAILY_TOKENS_CAP. A positive integer; unset = no token cap (null). An invalid value
 *  logs an ERROR (a rollout typo must be loud) and also means no cap, never a made-up default, so an infra typo can't silently set or remove a limit. */
function parseTokensCap(log: BootLogger): number | null {
  const raw = process.env.FREE_POOL_DAILY_TOKENS_CAP;
  if (raw === undefined || raw.trim() === '') return null;
  const trimmed = raw.trim();
  const n = /^[0-9]+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) {
    log.server.error({ scope: 'free-pool-budget', givenCap: raw }, 'FREE_POOL_DAILY_TOKENS_CAP invalid (need a positive integer); no token cap applied');
    return null;
  }
  return n;
}

export function ensureFreePoolBudgetBooted(log: BootLogger, init:(opts: BlobFreePoolBudgetOptions) => FreePoolBudget = initFreePoolBudget): void {
  const accountUrl = process.env.AZURE_STORAGE_ACCOUNT_URL;
  if (!accountUrl) {
    log.server.warn({ scope: 'free-pool-budget' }, 'AZURE_STORAGE_ACCOUNT_URL not set — free-pool budget store not initialized (local dev / Electron mode expected)');
    return;
  }

  let callsCap = parseInt(process.env.FREE_POOL_DAILY_CALLS_CAP || '1500', 10);
  if (Number.isNaN(callsCap) || callsCap <= 0) {
    log.server.warn({ givenCap: process.env.FREE_POOL_DAILY_CALLS_CAP, fallback: 1500 }, 'FREE_POOL_DAILY_CALLS_CAP invalid; using default');
    callsCap = 1500;
  }

  const tokensCap = parseTokensCap(log);
  log.server.info?.({ scope: 'free-pool-budget', callsCap, tokensCap }, 'free-pool budget effective daily caps (tokensCap null = no token cap)');

  // t/4733: the same env-resolved container as every other user-content store (staging isolation).
  const containerName = userContentContainer();
  if (!isUserContentContainerConfigured()) {
    log.server.warn({ scope: 'free-pool-budget', container: containerName }, 'AZURE_USER_CONTENT_CONTAINER not set — free-pool budget using the default container (set it per app in Bicep, t/4728/t/4738)');
  }

  try {
    init({ accountUrl, container: containerName, callsCap, tokensCap });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'free-pool-budget', level: 'error',
      message: 'Failed to initialize free-pool budget store at boot',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    log.server.error({ err }, 'Free-pool budget store initialization failed — gate will be unavailable');
  }
}

export function getFreePoolBudget(): FreePoolBudget | null {
  return globalFreePoolBudget;
}

// t/4677: Test helper to reset the global store between test runs.
export function _resetFreePoolBudgetForTest(): void {
  globalFreePoolBudget = null;
  globalFreePoolBudgetConfig = null;
}
