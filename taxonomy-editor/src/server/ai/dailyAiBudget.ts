// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293 (TL ruling on t/2293, p/16#1147): the two daily limits on an AI call that spends the SERVER's key, as a factory, so the glossary
// draft (glossaryDraftBudget.ts, t/1529) and the round titles each have their OWN counters and their OWN dollar cap and neither drains the other.
// The logic is the glossary's, moved here unchanged and parametrized by its names:
//   1. A per-caller daily count: one CAS record per (hash of the caller's id, UTC day).
//   2. A site-wide daily DOLLAR cap, in micro-dollars at the registry's price AT CALL TIME, reserved before the call and settled after it.
// Both are JsonDocStore records in the default user-content container under the budget's own top-level prefixes:
//   <counterPrefix>/<YYYY-MM-DD>/<sha256 hex of the lower-cased caller id>.json   { count }
//   <spendPrefix>/<YYYY-MM-DD>.json                                               { microUsd }
// A record is only ever read or written for its own UTC day (a settle that lands after midnight goes to the record of the day it RESERVED on),
// so a 2-day delete-after-modification lifecycle rule is safe. The caller id is only ever a hash in a name; the records hold counts, never text.
// Fail closed: any storage failure, corrupt record or bad input THROWS. A refusal never writes, and a refused-after-count admission rolls the count
// back, so a refusal does not charge the caller. What the caller does on a throw is its own (the glossary route answers 503; round titles skip).

import { scrubReason } from '../reasonScrub.js'; // the error text of a store can hold a credentialed URL or a path: never raw in a log line (TL p/16#1201)
import { createHash } from 'crypto';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { createJsonDocStore, type JsonDocStore } from '../storage/jsonDocStore.js';
import { log } from '../logger.js';

const MAX_CAS_RETRIES = 25;

interface CountRecord { count: number }
interface SpendRecord { microUsd: number }

export interface DailyBudgetNames {
  counterPrefix: string;
  spendPrefix: string;
  /** The `component` of this budget's log lines. */
  logComponent: string;
  /** What is counted, for messages: 'glossary AI draft', 'round titles run'. */
  what: string;
  /** The `location` of an ActionableError this budget throws; default: `logComponent`. The glossary keeps its original 'glossaryDraftBudget' (t/2339, TL review of #7644). */
  errorLocation?: string;
  /** Exact texts of the three log lines; each defaults to a generated one. The glossary keeps its ORIGINAL texts so a log query on them still matches (t/2339). */
  logTexts?: { rollbackFailed?: string; reserveFailed?: string; settleFailed?: string };
  /** Error codes (the glossary keeps its own). */
  invalidInputCode: string;
  recordInvalidCode: string;
}
export interface DailyBudgetLimits { perCallerPerDay: number; dailyCapMicroUsd: number; estimateMicroUsd: number }
/** `adminKey` is the hash of the caller's id: the name is the glossary's, kept so that its reservations keep their shape. */
export interface DailyBudgetReservation { day: string; adminKey: string; estimateMicroUsd: number }
export type DailyBudgetAdmission =
  | { admitted: true; reservation: DailyBudgetReservation; countToday: number }
  | { admitted: false; reason: 'caller_daily' | 'server_budget'; limit: number; resetsAt: string };

export interface DailyAiBudget {
  /** Admit one call, or refuse it. A refusal by the site budget gives the caller's count back. Throws on any storage problem. */
  admit(callerId: string, limits: DailyBudgetLimits, now?: Date): Promise<DailyBudgetAdmission>;
  /** Replace the reserved estimate with the real cost, in the record of the day it reserved on; a failed call releases the reservation and the count. Never throws. */
  settle(reservation: DailyBudgetReservation, actualMicroUsd: number, failed?: boolean): Promise<void>;
  /** Inject the two stores (boot wiring or tests). `null` forgets them. */
  setStores(next: { counter: JsonDocStore | null; spend: JsonDocStore | null }): void;
}

const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const dayOf = (now: Date): string => now.toISOString().slice(0, 10);
const callerKeyOf = (callerId: string): string => createHash('sha256').update(callerId.toLowerCase()).digest('hex');

/** The next 00:00 UTC after `now`, as ISO text (what a refused caller is told). */
export function nextUtcMidnight(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

export function createDailyAiBudget(names: DailyBudgetNames): DailyAiBudget {
  let counterStore: JsonDocStore | null = null;
  let spendStore: JsonDocStore | null = null;
  const counters = (): JsonDocStore => (counterStore ??= createJsonDocStore({ prefix: names.counterPrefix, maxCasRetries: MAX_CAS_RETRIES }).store);
  const spends = (): JsonDocStore => (spendStore ??= createJsonDocStore({ prefix: names.spendPrefix, maxCasRetries: MAX_CAS_RETRIES }).store);
  const counterName = (day: string, callerKey: string): string => `${names.counterPrefix}/${day}/${callerKey}.json`;
  const spendName = (day: string): string => `${names.spendPrefix}/${day}.json`;

  const invalid = (problem: string, code: string): ActionableError => new ActionableError({
    goal: `Count one ${names.what}`,
    problem,
    location: names.errorLocation ?? names.logComponent,
    nextSteps: [`The caller must refuse the ${names.what.split(' ').slice(-1)[0]} (fail closed); do not retry with different input`],
    code,
  });

  function checkCount(doc: unknown): CountRecord {
    const count = (doc as { count?: unknown } | null)?.count;
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc) || !Number.isSafeInteger(count) || (count as number) < 0) {
      throw invalid('The stored counter record is not { count: <non-negative integer> }; it was left as it is.', names.recordInvalidCode);
    }
    return doc as CountRecord;
  }

  function checkSpend(doc: unknown): SpendRecord {
    const microUsd = (doc as { microUsd?: unknown } | null)?.microUsd;
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc) || !Number.isSafeInteger(microUsd) || (microUsd as number) < 0) {
      throw invalid('The stored spend record is not { microUsd: <non-negative integer> }; it was left as it is.', names.recordInvalidCode);
    }
    return doc as SpendRecord;
  }

  async function bumpCount(day: string, callerKey: string, delta: 1 | -1, limit: number): Promise<{ ok: boolean; count: number }> {
    return counters().rmw<CountRecord, { ok: boolean; count: number }>(
      counterName(day, callerKey), () => ({ count: 0 }),
      (raw) => {
        const doc = checkCount(raw);
        if (delta === 1 && doc.count >= limit) return { result: { ok: false, count: doc.count }, skipWrite: true };
        if (delta === -1 && doc.count === 0) return { result: { ok: true, count: 0 }, skipWrite: true };
        doc.count += delta;
        return { result: { ok: true, count: doc.count } };
      },
    );
  }

  async function reserveMicroUsd(day: string, estimate: number, cap: number): Promise<boolean> {
    return spends().rmw<SpendRecord, boolean>(
      spendName(day), () => ({ microUsd: 0 }),
      (raw) => {
        const doc = checkSpend(raw);
        if (doc.microUsd + estimate > cap) return { result: false, skipWrite: true };
        doc.microUsd += estimate;
        return { result: true };
      },
    );
  }

  function checkAdmitInput(callerId: unknown, limits: DailyBudgetLimits, now: unknown): void {
    if (typeof callerId !== 'string' || callerId.length === 0 || callerId.length > 256) throw invalid('The caller id is empty or too long.', names.invalidInputCode);
    if (!positiveInt(limits?.perCallerPerDay) || !positiveInt(limits?.dailyCapMicroUsd) || !positiveInt(limits?.estimateMicroUsd)) {
      throw invalid('The limits must all be positive integers.', names.invalidInputCode);
    }
    if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw invalid('The clock value is not a valid date.', names.invalidInputCode);
  }

  async function giveBack(day: string, callerKey: string): Promise<void> {
    try { await bumpCount(day, callerKey, -1, Number.MAX_SAFE_INTEGER); } catch (err) {
      log.api.warn({ component: names.logComponent, reason: 'count_rollback_failed', err: scrubReason(String(err)) }, names.logTexts?.rollbackFailed ?? `${names.what}: could not give a caller's count back after a refusal (the count stays until the day ends)`);
    }
  }

  return {
    setStores(next) { counterStore = next.counter; spendStore = next.spend; },

    async admit(callerId, limits, now = new Date()) {
      checkAdmitInput(callerId, limits, now);
      const day = dayOf(now);
      const callerKey = callerKeyOf(callerId);
      const resetsAt = nextUtcMidnight(now);
      const counted = await bumpCount(day, callerKey, 1, limits.perCallerPerDay);
      if (!counted.ok) return { admitted: false, reason: 'caller_daily', limit: limits.perCallerPerDay, resetsAt };
      let reserved: boolean;
      try {
        reserved = await reserveMicroUsd(day, limits.estimateMicroUsd, limits.dailyCapMicroUsd);
      } catch (err) {
        log.api.warn({ component: names.logComponent, reason: 'reserve_failed', err: scrubReason(String(err)) }, names.logTexts?.reserveFailed ?? `${names.what}: the spend reservation failed; giving the caller's count back`);
        await giveBack(day, callerKey);
        throw err;
      }
      if (!reserved) {
        await giveBack(day, callerKey);
        return { admitted: false, reason: 'server_budget', limit: limits.dailyCapMicroUsd, resetsAt };
      }
      return { admitted: true, reservation: { day, adminKey: callerKey, estimateMicroUsd: limits.estimateMicroUsd }, countToday: counted.count };
    },

    async settle(reservation, actualMicroUsd, failed = false) {
      try {
        const actual = failed ? 0 : Math.max(0, Math.floor(Number.isFinite(actualMicroUsd) ? actualMicroUsd : reservation.estimateMicroUsd));
        await spends().rmw<SpendRecord, true>(
          spendName(reservation.day), () => ({ microUsd: 0 }),
          (raw) => {
            const doc = checkSpend(raw);
            doc.microUsd = Math.max(0, doc.microUsd - reservation.estimateMicroUsd + actual);
            return { result: true };
          },
        );
        if (failed) await giveBack(reservation.day, reservation.adminKey);
      } catch (err) {
        log.api.warn({ component: names.logComponent, reason: 'settle_failed', err: scrubReason(String(err)) }, names.logTexts?.settleFailed ?? `${names.what}: could not settle the spend reservation (the estimate stays counted until the day ends)`);
      }
    },
  };
}
