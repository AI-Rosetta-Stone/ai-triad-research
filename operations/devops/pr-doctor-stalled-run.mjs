// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251), part C: the stalled list's own stage of the PR doctor run. It starts only after every other ping and action has been
// carried out and saved, so it can neither delay nor starve them. It only reads GitHub and sends chat pings.
//
// BOUNDS. Everything here ends within the sweep's run budget (RUN_BUDGET_MIN from the sweep's start; the task is killed at 20 min):
//   reads and owner lookups stop STALL_SEND_RESERVE_MS before that end, or STALL_READ_MS after the stage starts, whichever is first;
//   every gh call and every page is checked against that time and against STALL_MAX_CALLS, and its timeout is the time left;
//   the API budget probe is one of those bounded calls;
//   no send, list or failure notice, starts unless STALL_CALL_MS still fits. A PR not read in time is kept in `unread` and read by the
//   next run. A failure notice is kept in `owed`, per cause, until a send of it is confirmed; one notice reports all that is owed.
// PRIORITY. Every send here, an owed notice included, comes after the run's other actions and only in the room they left: `room` is what is
// left of the per-run and daily caps. Each attempt takes one place in this run; a confirmed one is also counted in the day.
// PROGRESS. The ledger is saved before the first send and around each one, so a killed run loses no entry.

import { checkBudget, refusalError } from './gh-budget.mjs';
import { classifyPr, listOpenPrs, stalledExtras } from './pr-facts.mjs';
import { GH_CALL_TIMEOUT_S, RUN_BUDGET_MIN, runDeadlineMs } from './pr-doctor-limits.mjs';
import { MAX_DIGEST_TRIES, addOwed, afterSend, beforeSend, digestDue, digestParts, digestProblem, easternDayHour, entryOf, isStalled, owedText, planDigest } from './pr-doctor-stalled.mjs';

export const STALL_CALL_MS = 30_000;          // one chat or ticket call
export const STALL_READ_MS = 5 * 60_000;      // all of the stage's reads
export const STALL_SEND_RESERVE_MS = 3 * 60_000;
export const STALL_MAX_CALLS = 300;           // gh calls, one per page
export const STALL_MAX_PAGES = 10;
const MIN_CALL_MS = 5_000;

/** A `gh` that refuses a call or a further page past the deadline, the call cap or a rate limit. `stopped` then says why. */
export function boundedGh(gh, { clock, deadline, maxCalls = STALL_MAX_CALLS }) {
  const stop = { why: null };
  let calls = 0;
  const one = (args) => {
    const left = deadline - clock();
    if (!stop.why && left < MIN_CALL_MS) stop.why = 'the time for the list is spent';
    if (!stop.why && calls >= maxCalls) stop.why = `the ${maxCalls}-call limit of the list is reached`;
    if (stop.why) throw new Error(stop.why);
    calls += 1;
    try { return gh(args, { timeoutMs: Math.min(GH_CALL_TIMEOUT_S * 1000, left) }); }
    catch (e) {
      if (/rate limit|HTTP 429/i.test(`${e?.message} ${e?.stderr ?? ''}`)) stop.why = 'GitHub rate limit';
      throw e;
    }
  };
  const bounded = (args) => {
    if (!args.includes('--paginate')) return one(args);
    const path = args[args.length - 1];
    const pages = [];
    for (let page = 1; page <= STALL_MAX_PAGES; page += 1) {
      const rows = JSON.parse(one(['api', `${path}${path.includes('?') ? '&' : '?'}page=${page}`]));
      pages.push(rows);
      if (!Array.isArray(rows) || rows.length < 100) return JSON.stringify(pages);
    }
    throw new Error(`more than ${STALL_MAX_PAGES} pages`);
  };
  return Object.assign(bounded, { stop, calls: () => calls });
}

/** Reads what the list needs. `main` is the sweep's own results (non-draft PRs, not read twice). `only`: the PR numbers to read, or null for all. */
async function collect({ repo, gh, main, only, nowMs, append }) {
  const open = listOpenPrs(repo, { gh, includeDrafts: true }).prs;
  const known = new Map(main.map((r) => [r.number, r]));
  const items = [];
  const unread = [];
  for (const p of open.filter((x) => !only || only.includes(x.number))) {
    let r = known.get(p.number) ?? await classifyPr(repo, p.number, { gh, now: () => nowMs });
    if (r.ok) r = { ...r, facts: { ...r.facts, ...await stalledExtras(repo, p, r.facts, { gh }) } };
    if (gh.stop.why) { unread.push(p.number); continue; }   // a limit, not a fact about this PR
    for (const w of r.ok ? r.facts.stallWarnings : [String(r.reason).slice(0, 300)]) append(`WARN: #${p.number} stalled list: ${w}`);
    items.push({ ...r, number: p.number, draft: p.draft });
  }
  return { items, unread, open: new Set(open.map((p) => p.number)) };
}

/**
 * The stage. `ledger` is the ledger as already saved by this run; `record(ledger, { done, digest })` returns the next one and `save` writes
 * it (throwing on failure). `send(body)` returns true only for a confirmed delivery. Returns { errors }.
 */
export async function runStalledList({ repo, gh, ledger, record, save, send, ownerOf, listRun, names, main, room, nowMs, clock, runBudgetMin = RUN_BUDGET_MIN, dryRun, append }) {
  let cur = ledger;
  let errors = 0;
  let used = 0;
  const counted = (...args) => { used += 1; return send(...args); };
  const { day } = easternDayHour(nowMs);
  const end = runDeadlineMs(nowMs, runBudgetMin);
  const commit = (digest, done = []) => {
    if (dryRun) return true;
    const bad = digestProblem(digest);   // never write what the next run would refuse: that would stop the whole doctor
    if (bad) { errors += 1; append(`WARN: stalled list: state not written (${bad}); nothing more is sent this run.`); return false; }
    try { const next = record(cur, { done, digest }, nowMs); save(next); cur = next; return true; }
    catch (e) { errors += 1; append(`WARN: stalled list: could not write the ledger (${String(e.message).split('\n')[0]}); nothing more is sent this run.`); return false; }
  };
  const notice = () => ({ commit, send: counted, room: room - used, nowMs, clock, end, append });
  let held = false;   // an owed notice went unconfirmed: no second notice this run, a new failure is only recorded
  if (!dryRun && cur.digest?.owed) { const n = await sendOwed({ state: cur.digest, ...notice() }); errors += n; held = n > 0; }
  if (!digestDue(cur.digest, nowMs)) return { errors };
  const readEnd = Math.min(clock() + STALL_READ_MS, end - STALL_SEND_RESERVE_MS);
  const bounded = boundedGh(gh, { clock, deadline: readEnd });
  const prior = cur.digest;
  const only = prior?.day === day && prior.listed ? prior.unread : null;

  let read = { entries: [], unread: only ?? [], open: null };
  let failure = null;
  if (!only || only.length) {
    try {
      const probe = checkBudget({ need: STALL_MAX_CALLS, rateLimitJson: bounded(['api', 'rate_limit']) });
      if (!probe.ok) throw refusalError(probe);
      const got = await collect({ repo, gh: bounded, main, only, nowMs, append });
      const inTime = (...args) => { if (clock() >= readEnd) throw new Error('the time for the list is spent'); return listRun(...args); };
      const entries = [];
      let unasked = 0;
      for (const it of got.items) {
        if (!isStalled(entryOf(it, nowMs))) continue;
        let owner = null;
        if (it.ok && (it.owner || clock() < readEnd)) {
          const r = it.owner ?? await ownerOf(it, inTime);
          if (r?.to && r.why !== 'owner lookup failed') owner = r.to;   // a failed lookup is "owner unknown", never the fallback name
          else append(`WARN: #${it.number} stalled list: owner lookup failed, listed as unknown`);
        } else if (it.ok) unasked += 1;
        entries.push(entryOf(it, nowMs, owner));
      }
      if (unasked) append(`WARN: stalled list: the time was spent, ${unasked} owner(s) not looked up (listed as unknown)`);
      read = { entries, unread: got.unread, open: got.open };
      if (got.unread.length) append(`WARN: stalled list: ${got.unread.length} PR(s) NOT checked (${bounded.stop.why}): ${got.unread.map((n) => `#${n}`).join(' ')}`);
    } catch (e) {
      failure = 'stage';
      append(`WARN: stalled list: ${String(e?.message ?? e).split('\n')[0].slice(0, 300)}`);
    }
  }

  if (failure) { const n = await tellFailed({ ...notice(), held, state: cur.digest, code: failure }); return { errors: errors + 1 + n }; }

  let state = planDigest(prior, read, nowMs);
  const parts = digestParts(state, { open: read.open, names });
  append(`stalled list: ${state.pending.length} to report, ${state.unread.length} not checked, ${parts.length} message(s), ${bounded.calls()} call(s)`);
  if (!commit(state)) return { errors };
  if (!parts.length && state.unread.length) { const n = await tellFailed({ ...notice(), held, state, code: 'unchecked' }); return { errors: errors + n }; }

  let left = room - used;
  for (const p of parts) {
    if (left < 1) { append('stalled list: the action cap is reached; the rest waits'); break; }
    if (state.tries >= MAX_DIGEST_TRIES) break;
    if (clock() + STALL_CALL_MS > end) { append('stalled list: no time left to send; the rest waits'); break; }
    if (!commit(beforeSend(state))) break;
    const ok = await counted(p.body);
    state = afterSend(beforeSend(state), p.prs, ok);
    if (!commit(state, ok && !dryRun ? [{ digest: true }] : [])) break;
    if (ok) left -= 1; else { errors += 1; break; }   // one unconfirmed message a run: the rest stay pending
  }
  if (state.pending.length) append(`WARN: stalled list: ${state.pending.length} PR(s) NOT yet delivered${state.tries >= MAX_DIGEST_TRIES ? `; ${state.tries} unconfirmed sends today, carried to tomorrow` : ', the next run retries'}`);
  return { errors };
}

/** The digest as of today, keeping what is pending and owed. */
function today(state, day) {
  if (state?.day === day) return state;
  return { day, listed: false, pending: state?.pending ?? [], unread: [], sent: 0, tries: 0, ...(state?.owed ? { owed: state.owed } : {}) };
}

/** The causes already confirmed reported today. */
const toldToday = (state, day) => (state?.failedDay === day ? state.told ?? [] : []);

/**
 * Says that the list could not be made, each cause at most once a day. The failure is added to `state.owed` and stays there until a notice naming it is
 * confirmed: when it no longer fits before `end` or the caps, is held, or is not confirmed, a later run sends it. Returns the errors.
 */
export async function tellFailed({ state, code, ...rest }) {
  const { day } = easternDayHour(rest.nowMs);
  if (toldToday(state, day).includes(code)) return 0;   // only a repeat of a reported cause is dropped
  const base = today(state, day);
  return sendNotice({ ...rest, base: { ...base, owed: addOwed(base.owed, code, day) } });
}

/** Sends one notice of everything an earlier run could not, if anything. */
export async function sendOwed({ state, ...rest }) {
  if (!state?.owed) return 0;
  return sendNotice({ ...rest, base: today(state, easternDayHour(rest.nowMs).day) });
}

async function sendNotice({ base, held = false, commit, send, room, nowMs, clock, end, append }) {
  const later = held ? 'a notice already went unconfirmed this run' : base.tries >= MAX_DIGEST_TRIES ? 'the tries for today are used up'
    : room < 1 ? 'the action cap is used up' : clock() + STALL_CALL_MS > end ? 'no time is left in this run' : null;
  if (later) { append(`stalled list: could not be made, and ${later}; the notice is owed to a later run`); commit(base); return 0; }
  const trying = beforeSend(base);
  if (!commit(trying)) return 0;
  const { day } = easternDayHour(nowMs);
  const ok = await send(null, owedText(base.owed, day));
  const after = afterSend(trying, [], ok);
  if (ok) {
    const { owed, ...rest } = after;
    const told = [...new Set([...toldToday(rest, day), ...Object.keys(owed).filter((code) => owed[code].last === day)])];
    commit({ ...rest, ...(told.length ? { failedDay: day, told } : {}) }, [{ digest: true }]);
  }
  else commit(after);
  return ok ? 0 : 1;
}
