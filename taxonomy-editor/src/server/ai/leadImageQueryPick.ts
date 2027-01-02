// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2364 (PI D-188; Debate Engine p/245#84, Second Opinion p/355#35 condition 1): the SERVER side of the lead image phrase path. Debate Engine's
 * `pickLeadImageWithPhrases` (lib/debate/leadImagePickWithPhrases.ts) runs the no-cost title cascade first and, only when it finds nothing, makes ONE capped
 * model call for search phrases (usage `debate.lead-image-query`: flash-lite, no fallback, 256 tokens). This file puts the spend gate in front of that call:
 *
 *  - the budget ADMITS AND RESERVES before the call can run: `phrasing` is built only when the admission passes, and otherwise passed as `undefined`, so a
 *    refused, unreachable or erroring budget leaves `generate` unreachable and the pick falls back to the title cascade alone (never an error, never a spend);
 *  - a model that cannot be priced (no usage, no price, an estimate that is null, NaN, negative, zero or infinite) is NOT admitted, so nothing is reserved and
 *    nothing is called (the fail-closed rule of #7644, TL p/32#789);
 *  - after the pick, the reservation is settled: with the tokens the call reported when it ran, kept at the estimate when it ran without a report, released when
 *    the phrase path was not reached or the call was refused before it ran;
 *  - the per-debate cap (0.1 cent) is enforced inside Debate Engine's function; this file never raises it.
 * The collaborators are arguments, so the whole gate is tested without a model; ai/leadImageQueryPhrasing.ts supplies the real ones.
 */

import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { estimateCost, type ModelRegistry } from '../../../../lib/ai-client/registry.js';
import type { CountedTokens } from './tokenUsage.js';
import type { PickDeps } from '../../../../lib/debate/leadImagePick.js';
import type { PhraseCallDeps, PickWithPhrasesOutcome } from '../../../../lib/debate/leadImagePickWithPhrases.js';
import type { DailyBudgetAdmission, DailyBudgetLimits, DailyBudgetReservation } from './dailyAiBudget.js';

export interface PhraseQueryPlan {
  /** Set with `pricing`; prices stored and re-read input (t/4018). */
  registry?: ModelRegistry;
  model: string | undefined;
  pricing: { inputPer1M: number; outputPer1M: number } | undefined;
  maxTokens: number;
  timeoutMs?: number | undefined;
  temperature?: number | undefined;
  /** The cost assumed BEFORE the call, in micro-dollars; null when it cannot be priced. */
  estimateMicroUsd: number | null;
}
export type PhraseTokens = CountedTokens;

export interface PhraseBudgetDeps {
  userId: () => string;
  limits: () => { perUserPerDay: number; dailyUsdCap: number };
  plan: (title: string) => PhraseQueryPlan;
  admit: (callerId: string, limits: DailyBudgetLimits, now?: Date) => Promise<DailyBudgetAdmission>;
  settle: (reservation: DailyBudgetReservation, actualMicroUsd: number, failed?: boolean) => Promise<void>;
  /** The phrase call's own deps (model, prices, generate). `tokens` is filled by `generate` as the call reports usage. */
  buildPhrasing: (plan: PhraseQueryPlan, tokens: PhraseTokens) => PhraseCallDeps;
  pickWith: (deps: PickDeps, input: { debateId: string; title: string; nodeLabels?: readonly string[] }, phrasing?: PhraseCallDeps) => Promise<PickWithPhrasesOutcome>;
  now?: () => Date;
  warn: (message: string) => void;
}

/** A usable estimate to reserve: a finite number above zero. */
const usableEstimate = (n: number | null): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** What the call really cost, in micro-dollars (USD per 1M tokens times tokens), or null when the prices or the counts are missing. */
export function actualPhraseMicroUsd(plan: PhraseQueryPlan, tokens: PhraseTokens): number | null {
  if (!plan.pricing || (tokens.inputTokens === 0 && tokens.outputTokens === 0)) return null;
  // t/4018: stored and re-read input have their own rates
  const split = tokens.priced && plan.model && plan.registry ? estimateCost(plan.registry, plan.model, tokens.priced) : undefined;
  const v = Math.round(split !== undefined ? split * 1_000_000 : tokens.inputTokens * plan.pricing.inputPer1M + tokens.outputTokens * plan.pricing.outputPer1M);
  return Number.isFinite(v) ? Math.max(1, v) : null;
}

/** Admit and reserve; the reservation, or null (nothing reserved, and the reason has been warned). Never throws. */
async function admitPhrases(d: PhraseBudgetDeps, plan: PhraseQueryPlan): Promise<DailyBudgetReservation | null> {
  if (!plan.model || !plan.pricing) return null; // no usage or no price: the lib records disabled or skipped itself, and there is nothing to reserve
  if (!usableEstimate(plan.estimateMicroUsd)) { d.warn('Lead image phrases skipped: the cost estimate is not usable (fail closed)'); return null; }
  try {
    const cfg = d.limits();
    const a = await d.admit(d.userId(), { perCallerPerDay: cfg.perUserPerDay, dailyCapMicroUsd: Math.round(cfg.dailyUsdCap * 1_000_000), estimateMicroUsd: plan.estimateMicroUsd }, d.now?.());
    if (a.admitted) return a.reservation;
    d.warn(`Lead image phrases skipped: a daily limit was reached (${a.reason}); the title cascade alone is used`);
    return null;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'lead-image', level: 'warn', message: 'Lead image phrase budget could not be checked (fail closed)', error: { name: err instanceof Error ? err.name : 'Error', message: 'budget check failed', stack: undefined } });
    d.warn('Lead image phrases skipped: the budget could not be checked (fail closed); the title cascade alone is used');
    return null;
  }
}

/** Settle after the pick: never throws (the budget's own settle does not either; a throw here would lose a stored pick). */
async function settleAfter(d: PhraseBudgetDeps, reservation: DailyBudgetReservation, plan: PhraseQueryPlan, tokens: PhraseTokens, outcome: PickWithPhrasesOutcome | null): Promise<void> {
  try {
    const call = outcome?.phraseCall;
    if (!call || call.outcome === 'disabled' || call.outcome === 'skipped') { await d.settle(reservation, 0, true); return; } // no call was made: release
    const actual = actualPhraseMicroUsd(plan, tokens);
    await d.settle(reservation, actual ?? reservation.estimateMicroUsd, false); // a call ran: the real cost, or the estimate when it reported none
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'lead-image', level: 'warn', message: 'Lead image phrase reservation could not be settled', error: { name: err instanceof Error ? err.name : 'Error', message: 'settle failed', stack: undefined } });
    d.warn('Lead image phrases: the reservation could not be settled; it holds until the day ends');
  }
}

/** The pick the hosted trigger runs: Debate Engine's, with the phrase call behind the budget. Never throws. */
export async function pickWithPhraseBudget(d: PhraseBudgetDeps, pickDeps: PickDeps, input: { debateId: string; title: string; nodeLabels?: readonly string[] }): Promise<PickWithPhrasesOutcome> {
  const plan = d.plan(input.title);
  const reservation = await admitPhrases(d, plan);
  const tokens: PhraseTokens = { inputTokens: 0, outputTokens: 0 };
  const phrasing = reservation ? d.buildPhrasing(plan, tokens) : undefined; // built ONLY after the admission: otherwise generate is unreachable
  let outcome: PickWithPhrasesOutcome | null = null;
  try {
    outcome = await d.pickWith(pickDeps, input, phrasing);
    return outcome;
  } finally {
    if (reservation) await settleAfter(d, reservation, plan, tokens, outcome);
  }
}
