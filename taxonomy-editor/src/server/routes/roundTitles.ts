// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2293 (parent t/2252; TL p/16#1145, ruling p/16#1147): POST /api/debates/:id/round-titles. The HOSTED run of the round titles pass for a
 * debate the signed-in caller owns. The caller sends only the debate id (an optional own key in the body); the server loads the STORED debate,
 * asks Debate Engine's `roundTitlesInput` whether a run is due (a synthesis exists and neither `round_titles` nor `round_titles_attempt` is stored),
 * resolves the usage, the model's prices and the cost guard itself, runs the ONE pass, WRITES `round_titles` / `round_titles_attempt` into the
 * stored debate (the server's own trusted write of ONLY those fields, at the version read; a client save can never set them,
 * lib/debate/serverOwnedFields.ts) and returns exactly what it wrote. The real collaborators are in roundTitlesHosted.ts (the trusted write is not
 * referenced from any route file: debateStoreServerOwned.test.ts pins that).
 *
 * Gates (the glossary route's, as its own instance: ai/roundTitlesBudget.ts):
 *  - nothing for an anonymous session (403, like the glossary routes);
 *  - on the SERVER's key only: 20 runs per user per UTC day and $1.00 per UTC day site-wide, priced from the registry at call time. A run with the
 *    caller's own key is not counted. When a limit is reached the answer is a normal 200 with `round_titles_attempt.outcome = 'skipped'` and a WARN,
 *    never an error; that attempt is NOT stored (a limit is a passing condition), so the debate stays DUE. Nothing re-asks by itself: the renderer calls
 *    this route once after the first synthesis save (t/2294), so a skipped debate is asked again only when a later trigger or a later open does it (t/2339);
 *  - ONE run in flight per user and debate (a second request gets 409 `round_titles_in_progress`);
 * The pass never throws and never reaches the debate's synthesis; a failed run is `round_titles_attempt.outcome = 'failed'` and is stored, so a debate
 * is asked once. This route is the whole server side; the renderer calls it once after the first synthesis save (t/2294).
 */

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { roundTitlesInput, type RoundTitlesAttempt, type RoundTitlesResult, type RoundTitleEntry } from '../../../../lib/debate/roundTitles.js';
import { log } from '../logger.js';
import { createProductionRoundTitlesDeps, type RoundTitlesDeps, type Stored } from '../roundTitlesHosted.js';
import type { DailyBudgetReservation } from '../ai/dailyAiBudget.js';
import { actualMicroUsd, type RoundTitlesPlan, type RoundTitlesPassOutput } from '../ai/roundTitlesPass.js';

const DEBATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export type { RoundTitlesDeps };

const codeOf = (err: unknown): string => {
  const e = err as { code?: unknown; name?: unknown } | null;
  return typeof e?.code === 'string' ? e.code : typeof e?.name === 'string' ? e.name : 'error';
};
const isConflict = (err: unknown): boolean => {
  const e = err as { code?: unknown; httpStatus?: unknown; statusCode?: unknown } | null;
  return e?.httpStatus === 409 || e?.statusCode === 409 || e?.code === 'version_conflict' || e?.code === 'WRITE_CONFLICT' || e?.code === 'VERSION_CONFLICT';
};

function readOwnKey(body: unknown): string | undefined {
  const k = (body as { apiKey?: unknown } | null)?.apiKey;
  return typeof k === 'string' && k.length > 0 && k.length <= 512 ? k : undefined; // BYOK: not the server's key, not counted
}

/** The fields a result adds to a stored debate. */
function fieldsOf(result: RoundTitlesResult): { round_titles?: unknown; round_titles_attempt: RoundTitlesAttempt } {
  return { ...(result.round_titles ? { round_titles: result.round_titles } : {}), round_titles_attempt: result.round_titles_attempt };
}

/** What the response says: the fields of a stored debate, for a run that was not due. */
function storedFields(stored: Stored): Record<string, unknown> {
  return { ...(stored.round_titles ? { round_titles: stored.round_titles } : {}), ...(stored.round_titles_attempt ? { round_titles_attempt: stored.round_titles_attempt } : {}) };
}

export function registerRoundTitlesRoutes(r: Router, _ctx: ServerCtx, deps: RoundTitlesDeps = createProductionRoundTitlesDeps()): void {
  /** One run in flight per user and debate. PER PROCESS: a second replica has its own set, so two replicas can both run (bounded by the daily budget and the versioned write). */
  const running = new Set<string>();

  /** The result onto the stored debate at its version; one retry on a lost race. Returns what the debate holds after (written or already there). */
  async function write(debateId: string, result: RoundTitlesResult): Promise<{ written: boolean; fields: Record<string, unknown> }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const stored = await deps.loadStored(debateId);
      if (stored === null) return { written: false, fields: fieldsOf(result) }; // deleted meanwhile: nothing to write onto
      if (stored.round_titles !== undefined || stored.round_titles_attempt !== undefined) return { written: false, fields: storedFields(stored) }; // somebody else recorded it
      try { await deps.saveFields(debateId, fieldsOf(result), stored._saveVersion ?? 0); return { written: true, fields: fieldsOf(result) }; } catch (err) {
        if (!isConflict(err)) { log.api.warn({ component: 'round-titles', code: codeOf(err) }, 'Round titles: the result could not be saved'); return { written: false, fields: fieldsOf(result) }; }
      }
    }
    log.api.warn({ component: 'round-titles' }, 'Round titles: the debate changed twice while the pass ran; the result was dropped');
    return { written: false, fields: fieldsOf(result) };
  }

  /** The budget admission for a run on the server's key: the reservation, or the skipped attempt (never an error) after the WARN. */
  async function admit(userId: string, plan: RoundTitlesPlan): Promise<{ reservation: DailyBudgetReservation | null; skipped?: RoundTitlesAttempt }> {
    const cfg = deps.limits();
    const now = deps.now();
    // A priced run must have a usable estimate to reserve (TL p/32#789): a null, NaN, negative or infinite one is NOT a reason to spend unmetered. Skip and call nothing.
    // Only a model with no price at all (pricing undefined) goes on: the pass itself records 'skipped' and makes no call.
    if (plan.pricing !== undefined && !(typeof plan.estimateMicroUsd === 'number' && Number.isFinite(plan.estimateMicroUsd) && plan.estimateMicroUsd > 0)) {
      log.api.warn({ component: 'round-titles', reason: 'bad_estimate' }, 'Round titles skipped: the cost estimate is not usable (fail closed)');
      return { reservation: null, skipped: { at: now.toISOString(), outcome: 'skipped', reason: 'budget-unavailable' } };
    }
    if (plan.estimateMicroUsd === null) return { reservation: null };
    try {
      const a = await deps.admit(userId, { perCallerPerDay: cfg.perUserPerDay, dailyCapMicroUsd: Math.round(cfg.dailyUsdCap * 1_000_000), estimateMicroUsd: plan.estimateMicroUsd }, now);
      if (a.admitted) return { reservation: a.reservation };
      log.api.warn({ component: 'round-titles', reason: a.reason, limit: a.limit }, 'Round titles skipped: a daily limit was reached');
      getGlobalRecorder()?.record({ type: 'system.error', component: 'round-titles', level: 'warn', message: `Round titles skipped: ${a.reason}`, data: { limit: a.limit, resetsAt: a.resetsAt } });
      return { reservation: null, skipped: { at: now.toISOString(), outcome: 'skipped', reason: a.reason === 'caller_daily' ? 'user-daily-limit' : 'site-daily-budget' } };
    } catch (err) {
      log.api.warn({ component: 'round-titles', code: codeOf(err) }, 'Round titles skipped: the budget could not be checked (fail closed)');
      return { reservation: null, skipped: { at: now.toISOString(), outcome: 'skipped', reason: 'budget-unavailable' } };
    }
  }

  /** Settle without ever throwing: a failing settle must not lose a result that was paid for, nor hide the write's own error. The reservation then stays until the day rolls over. */
  async function settleSafely(settle: () => Promise<void>): Promise<void> {
    try { await settle(); } catch (err) {
      log.api.warn({ component: 'round-titles', code: codeOf(err) }, 'Round titles: the budget could not be settled; the reservation holds until midnight');
      getGlobalRecorder()?.record({ type: 'system.error', component: 'round-titles', level: 'warn', message: 'Round titles budget settle failed', error: { name: String((err as Error)?.name ?? 'Error'), message: codeOf(err), stack: undefined } });
    }
  }

  /** Replace the reserved estimate with what the run cost; a run that made no call (disabled, skipped, no rounds) releases it. */
  async function settleRun(reservation: DailyBudgetReservation, plan: RoundTitlesPlan, out: RoundTitlesPassOutput): Promise<void> {
    const reported = actualMicroUsd(plan, out.usage);
    if (reported !== null) { await deps.settle(reservation, reported, false); return; }
    const outcome = out.result.round_titles_attempt.outcome;
    // No tokens reported: a stored result or a failed call did spend something (keep the estimate); anything else made no call.
    await deps.settle(reservation, reservation.estimateMicroUsd, outcome !== 'stored' && outcome !== 'failed');
  }

  type Input = NonNullable<ReturnType<typeof roundTitlesInput>>;

  /** The run itself on the gates: the skipped attempt (a limit; nothing ran) or the pass output, with its reservation settled. */
  async function execute(input: Input, userId: string, ownKey: string | undefined): Promise<{ skipped: RoundTitlesAttempt } | { out: RoundTitlesPassOutput; settle: () => Promise<void> }> {
    const plan = deps.plan(input);
    let reservation: DailyBudgetReservation | null = null;
    if (!ownKey) {
      const admission = await admit(userId, plan);
      if (admission.skipped) return { skipped: admission.skipped };
      reservation = admission.reservation;
    }
    let out: RoundTitlesPassOutput;
    try { out = await deps.run(input, plan, ownKey); } catch (err) {
      if (reservation) await settleSafely(() => deps.settle(reservation, 0, true)); // the pass never throws; if it does, nothing was spent that we know of: release
      getGlobalRecorder()?.record({ type: 'system.error', component: 'round-titles', level: 'warn', message: 'Round titles pass threw', error: { name: String((err as Error)?.name ?? 'Error'), message: codeOf(err), stack: undefined } });
      throw err;
    }
    const held = reservation;
    return { out, settle: held ? () => settleSafely(() => settleRun(held, plan, out)) : async () => undefined }; // the caller writes FIRST, then settles in a finally
  }

  /** One request for a debate id that passed the checks: answers on `res`. Throws only for the route's own 500. */
  async function answer(res: ServerResponse, id: string, userId: string, body: unknown): Promise<void> {
    const stored = await deps.loadStored(id);
    if (stored === null) { error(res, 'Debate not found', 404); return; }
    res.setHeader('Cache-Control', 'no-store');
    const input = roundTitlesInput(stored as never);
    if (input === null) { json(res, { due: false, ...storedFields(stored) }); return; }
    const ran = await execute(input, userId, readOwnKey(body));
    if ('skipped' in ran) { json(res, { due: true, stored: false, round_titles_attempt: ran.skipped }); return; }
    let written: Awaited<ReturnType<typeof write>>;
    try { written = await write(id, ran.out.result); } finally { await ran.settle(); } // write first: a failing settle never loses the paid result
    json(res, { due: true, stored: written.written, ...written.fields });
  }

  /** The debate id of the request, or null after the 400 has been answered. */
  function readId(req: IncomingMessage, res: ServerResponse): string | null {
    let id = '';
    try { id = param(req, 'id', '/api/debates/:id/round-titles'); } catch (err) {
      log.api.warn({ component: 'round-titles', reason: 'bad_escape', code: codeOf(err) }, 'Round titles: malformed percent escape in the debate id; 400');
      error(res, 'Invalid debate id', 400);
      return null;
    }
    if (!DEBATE_ID_RE.test(id) || id === '__proto__') { error(res, 'Invalid debate id', 400); return null; }
    return id;
  }

  const { post } = r;
  post('/api/debates/:id/round-titles', async (req: IncomingMessage, res: ServerResponse, body: unknown) => {
    if (deps.isAnonymous()) {
      res.writeHead(403, { 'Content-Type': 'application/json', 'X-Auth-Reason': 'anon_route_blocked' });
      res.end(JSON.stringify({ error: 'Sign in required', reason: 'anon_route_blocked' }));
      return;
    }
    const id = readId(req, res);
    if (id === null) return;
    const userId = deps.userId();
    const key = `${userId}\u0000${id}`;
    if (running.has(key)) { error(res, 'Round titles for this debate are already being made', 409, undefined, { code: 'round_titles_in_progress' }); return; }
    running.add(key);
    try { await answer(res, id, userId, body); } catch (err) {
      log.api.warn({ component: 'round-titles', code: codeOf(err) }, 'Round titles: the route failed');
      getGlobalRecorder()?.record({ type: 'system.error', component: 'round-titles', level: 'warn', message: 'Round titles route failed', error: { name: String((err as Error)?.name ?? 'Error'), message: codeOf(err), stack: undefined } });
      error(res, 'Round titles could not be made', 500);
    } finally {
      running.delete(key);
    }
  });
}
