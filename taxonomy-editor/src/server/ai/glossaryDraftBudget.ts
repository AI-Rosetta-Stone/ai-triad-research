// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1529 (t/1524 C, HLD §4a cond. 5): the two limits on the admin "Draft with AI" call, which spends the server's key.
//   1. A per-admin daily count (default 20): one CAS record per (hash of the admin stable id, UTC day).
//   2. A server-wide daily DOLLAR cap (default $1), counted in micro-dollars at the model registry's price AT CALL TIME (TL p/16#833:
//      the price is read at run time, so the cap tightens by itself when a price changes): one CAS record per UTC day, reserved
//      before the call and settled after it.
// Both are JsonDocStore records in the default user-content container, under their own top-level prefixes:
//   glossary-draft-counter/<YYYY-MM-DD>/<sha256 hex of the lower-cased admin id>.json   { count }
//   glossary-draft-spend/<YYYY-MM-DD>.json                                              { microUsd }
// A record is only ever read or written for its own UTC day (a settle that lands after midnight goes to the record of the
// day it RESERVED on), so a 2-day delete-after-modification lifecycle rule is safe (DeployAzure t/1538). The admin id is
// only ever a hash in a name; the records hold counts, never text.
// Fail closed: any storage failure, corrupt record or bad input THROWS, and the route answers 503. A refusal never writes,
// and a refused-after-count admission rolls the count back, so a refusal does not charge the admin.

import { createHash } from 'crypto';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { createJsonDocStore, type JsonDocStore } from '../storage/jsonDocStore.js';
import { log } from '../logger.js';

export const GLOSSARY_COUNTER_PREFIX = 'glossary-draft-counter';
export const GLOSSARY_SPEND_PREFIX = 'glossary-draft-spend';
export const GLOSSARY_BUDGET_INVALID_INPUT = 'GLOSSARY_BUDGET_INVALID_INPUT';
export const GLOSSARY_BUDGET_RECORD_INVALID = 'GLOSSARY_BUDGET_RECORD_INVALID';

const MAX_CAS_RETRIES = 25;

interface CountRecord { count: number }
interface SpendRecord { microUsd: number }

export interface GlossaryDraftLimits { perAdminPerDay: number; dailyCapMicroUsd: number; estimateMicroUsd: number }
export interface GlossaryDraftReservation { day: string; adminKey: string; estimateMicroUsd: number }
export type GlossaryDraftAdmission =
  | { admitted: true; reservation: GlossaryDraftReservation; draftsToday: number }
  | { admitted: false; reason: 'admin_daily' | 'server_budget'; limit: number; resetsAt: string };

let counterStore: JsonDocStore | null = null;
let spendStore: JsonDocStore | null = null;
const counters = (): JsonDocStore => (counterStore ??= createJsonDocStore({ prefix: GLOSSARY_COUNTER_PREFIX, maxCasRetries: MAX_CAS_RETRIES }).store);
const spends = (): JsonDocStore => (spendStore ??= createJsonDocStore({ prefix: GLOSSARY_SPEND_PREFIX, maxCasRetries: MAX_CAS_RETRIES }).store);

/** Inject the two stores (boot wiring or tests). `null` forgets them. */
export function setGlossaryDraftStores(next: { counter: JsonDocStore | null; spend: JsonDocStore | null }): void {
  counterStore = next.counter;
  spendStore = next.spend;
}

function invalid(problem: string, code: string): ActionableError {
  return new ActionableError({
    goal: 'Count one glossary AI draft',
    problem,
    location: 'glossaryDraftBudget',
    nextSteps: ['The caller must refuse the draft (fail closed); do not retry with different input'],
    code,
  });
}

const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const dayOf = (now: Date): string => now.toISOString().slice(0, 10);
const adminKeyOf = (adminId: string): string => createHash('sha256').update(adminId.toLowerCase()).digest('hex');
const counterName = (day: string, adminKey: string): string => `${GLOSSARY_COUNTER_PREFIX}/${day}/${adminKey}.json`;
const spendName = (day: string): string => `${GLOSSARY_SPEND_PREFIX}/${day}.json`;

/** The next 00:00 UTC after `now`, as ISO text (what a refused admin is told). */
export function nextUtcMidnight(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

function checkCount(doc: unknown): CountRecord {
  const count = (doc as { count?: unknown } | null)?.count;
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc) || !Number.isSafeInteger(count) || (count as number) < 0) {
    throw invalid('The stored counter record is not { count: <non-negative integer> }; it was left as it is.', GLOSSARY_BUDGET_RECORD_INVALID);
  }
  return doc as CountRecord;
}

function checkSpend(doc: unknown): SpendRecord {
  const microUsd = (doc as { microUsd?: unknown } | null)?.microUsd;
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc) || !Number.isSafeInteger(microUsd) || (microUsd as number) < 0) {
    throw invalid('The stored spend record is not { microUsd: <non-negative integer> }; it was left as it is.', GLOSSARY_BUDGET_RECORD_INVALID);
  }
  return doc as SpendRecord;
}

async function bumpCount(day: string, adminKey: string, delta: 1 | -1, limit: number): Promise<{ ok: boolean; count: number }> {
  return counters().rmw<CountRecord, { ok: boolean; count: number }>(
    counterName(day, adminKey), () => ({ count: 0 }),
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

function checkAdmitInput(adminId: unknown, limits: GlossaryDraftLimits, now: unknown): void {
  if (typeof adminId !== 'string' || adminId.length === 0 || adminId.length > 256) throw invalid('The admin id is empty or too long.', GLOSSARY_BUDGET_INVALID_INPUT);
  if (!positiveInt(limits?.perAdminPerDay) || !positiveInt(limits?.dailyCapMicroUsd) || !positiveInt(limits?.estimateMicroUsd)) {
    throw invalid('The limits must all be positive integers.', GLOSSARY_BUDGET_INVALID_INPUT);
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw invalid('The clock value is not a valid date.', GLOSSARY_BUDGET_INVALID_INPUT);
}

/** Admit one draft, or refuse it. A refusal by the server budget gives the admin's count back. Throws on any storage problem. */
export async function admitGlossaryDraft(adminId: string, limits: GlossaryDraftLimits, now: Date = new Date()): Promise<GlossaryDraftAdmission> {
  checkAdmitInput(adminId, limits, now);
  const day = dayOf(now);
  const adminKey = adminKeyOf(adminId);
  const resetsAt = nextUtcMidnight(now);
  const counted = await bumpCount(day, adminKey, 1, limits.perAdminPerDay);
  if (!counted.ok) return { admitted: false, reason: 'admin_daily', limit: limits.perAdminPerDay, resetsAt };
  let reserved: boolean;
  try {
    reserved = await reserveMicroUsd(day, limits.estimateMicroUsd, limits.dailyCapMicroUsd);
  } catch (err) {
    log.api.warn({ component: 'glossary-draft-budget', reason: 'reserve_failed', err: String(err).slice(0, 200) }, 'Glossary draft: the spend reservation failed; giving the admin count back');
    await giveBack(day, adminKey);
    throw err;
  }
  if (!reserved) {
    await giveBack(day, adminKey);
    return { admitted: false, reason: 'server_budget', limit: limits.dailyCapMicroUsd, resetsAt };
  }
  return { admitted: true, reservation: { day, adminKey, estimateMicroUsd: limits.estimateMicroUsd }, draftsToday: counted.count };
}

async function giveBack(day: string, adminKey: string): Promise<void> {
  try { await bumpCount(day, adminKey, -1, Number.MAX_SAFE_INTEGER); } catch (err) {
    log.api.warn({ component: 'glossary-draft-budget', reason: 'count_rollback_failed', err: String(err) }, 'Glossary draft: could not give an admin\'s count back after a refusal (the admin is charged one draft)');
  }
}

/** Replace the reserved estimate with what the call really cost, in the record of the day it reserved on. A failed call
 *  releases the whole reservation and the admin's count. Never throws: it logs, because the call is done. */
export async function settleGlossaryDraft(reservation: GlossaryDraftReservation, actualMicroUsd: number, failed = false): Promise<void> {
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
    log.api.warn({ component: 'glossary-draft-budget', reason: 'settle_failed', err: String(err) }, 'Glossary draft: could not settle the spend reservation (the estimate stays counted until the day ends)');
  }
}
