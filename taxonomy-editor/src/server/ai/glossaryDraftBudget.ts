// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293: the counting itself now lives in ai/dailyAiBudget.ts (a factory; the round titles have their own budget); this file is the glossary's
// instance of it, with the names, prefixes and types it always had. t/1529 (t/1524 C, HLD §4a cond. 5): the two limits on the admin "Draft with AI" call, which spends the server's key.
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

import { createDailyAiBudget, nextUtcMidnight as nextMidnight } from './dailyAiBudget.js';
import type { JsonDocStore } from '../storage/jsonDocStore.js';

export const GLOSSARY_COUNTER_PREFIX = 'glossary-draft-counter';
export const GLOSSARY_SPEND_PREFIX = 'glossary-draft-spend';
export const GLOSSARY_BUDGET_INVALID_INPUT = 'GLOSSARY_BUDGET_INVALID_INPUT';
export const GLOSSARY_BUDGET_RECORD_INVALID = 'GLOSSARY_BUDGET_RECORD_INVALID';

export interface GlossaryDraftLimits { perAdminPerDay: number; dailyCapMicroUsd: number; estimateMicroUsd: number }
export interface GlossaryDraftReservation { day: string; adminKey: string; estimateMicroUsd: number }
export type GlossaryDraftAdmission =
  | { admitted: true; reservation: GlossaryDraftReservation; draftsToday: number }
  | { admitted: false; reason: 'admin_daily' | 'server_budget'; limit: number; resetsAt: string };

const budget = createDailyAiBudget({
  counterPrefix: GLOSSARY_COUNTER_PREFIX,
  spendPrefix: GLOSSARY_SPEND_PREFIX,
  logComponent: 'glossary-draft-budget',
  what: 'glossary AI draft',
  errorLocation: 'glossaryDraftBudget', // the strings below are the pre-t/2293 ones, restored (t/2339)
  logTexts: {
    rollbackFailed: "Glossary draft: could not give an admin's count back after a refusal (the admin's count stays until the day ends)",
    reserveFailed: 'Glossary draft: the spend reservation failed; giving the admin count back',
    settleFailed: 'Glossary draft: could not settle the spend reservation (the estimate stays counted until the day ends)',
  },
  invalidInputCode: GLOSSARY_BUDGET_INVALID_INPUT,
  recordInvalidCode: GLOSSARY_BUDGET_RECORD_INVALID,
});

/** Inject the two stores (boot wiring or tests). `null` forgets them. */
export function setGlossaryDraftStores(next: { counter: JsonDocStore | null; spend: JsonDocStore | null }): void {
  budget.setStores(next);
}

/** The next 00:00 UTC after `now`, as ISO text (what a refused admin is told). */
export const nextUtcMidnight = nextMidnight;

/** Admit one draft, or refuse it. A refusal by the server budget gives the admin's count back. Throws on any storage problem. */
export async function admitGlossaryDraft(adminId: string, limits: GlossaryDraftLimits, now: Date = new Date()): Promise<GlossaryDraftAdmission> {
  const a = await budget.admit(adminId, { perCallerPerDay: limits?.perAdminPerDay, dailyCapMicroUsd: limits?.dailyCapMicroUsd, estimateMicroUsd: limits?.estimateMicroUsd }, now);
  if (a.admitted) return { admitted: true, reservation: a.reservation, draftsToday: a.countToday };
  return { admitted: false, reason: a.reason === 'caller_daily' ? 'admin_daily' : 'server_budget', limit: a.limit, resetsAt: a.resetsAt };
}

/** Replace the reserved estimate with what the call really cost, in the record of the day it reserved on. A failed call
 *  releases the whole reservation and the admin's count. Never throws: it logs, because the call is done. */
export async function settleGlossaryDraft(reservation: GlossaryDraftReservation, actualMicroUsd: number, failed = false): Promise<void> {
  await budget.settle(reservation, actualMicroUsd, failed);
}
