// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2999 (D-251): the chase stage of the PR doctor run: late reviews and change requests (pr-doctor-chase.mjs, parts A and B) and the daily
// stalled list (part C). It starts only after every other ping and action has been
// carried out and saved, so it can neither delay nor starve them. It only reads GitHub and sends chat pings.
//
// BOUNDS. Everything here ends within the sweep's run budget (RUN_BUDGET_MIN from the sweep's start; the task is killed at 20 min):
//   reads and owner lookups stop STALL_SEND_RESERVE_MS before that end, or STALL_READ_MS after the stage starts, whichever is first;
//   every gh call and every page is checked against that time and against STALL_MAX_CALLS, and its timeout is the time left;
//   the API budget probe is one of those bounded calls;
//   no send, list or failure notice, starts unless STALL_SEND_MS still fits. A PR not read in time is kept in `unread` and read by the
//   next run. A failure notice is kept in `owed`, per cause, until a send of it is confirmed; one notice reports all that is owed.
// PRIORITY. Every send here, an owed notice included, comes after the run's other actions and only in the room they left: `room` is what is
// left of the per-run and daily caps. Each attempt takes one place in this run; a confirmed one is also counted in the day.
// PROGRESS. The ledger is saved before the first send and around each one, so a killed run loses no entry. A failed save stops every
// further send of the stage: a send that could not be recorded may be repeated by a later run, at most as often as the tries allow.
// DAILY CAP. Every send of the stage takes its place in the day BEFORE it goes and never gives it back, confirmed or not: whether an
// unconfirmed or unrecorded ping arrived cannot be known. Nothing is marked delivered without confirmation, the backlog stays in the
// ledger, and the count starts again with the next UTC day. (The list's own day stays US Eastern.)
// WHAT IS HELD. One clock reading, taken after the reserving save, decides a send: every UTC day in the STALL_SEND_MS after it
// (STALL_CALL_MS of waiting for chat plus STALL_SLACK_MS) has a saved place, and STALL_SEND_MS still fits the run; the send is then
// started with nothing in between. So the day and the run's end hold IF the process starts the send within STALL_SLACK_MS of that
// reading, the clock does not jump, and chat delivers within STALL_CALL_MS of the start. NOT GUARANTEED: a longer pause of the process
// (suspend, a stalled host), a clock step, or a send the daemon completes after this run stopped waiting can put a ping into a UTC day
// that reserved no place for it, so a day can then receive more than the cap.

import { checkBudget, refusalError } from './gh-budget.mjs';
import { classifyPr, listOpenPrs, stalledExtras } from './pr-facts.mjs';
import { chaseDue, isHeld } from './pr-doctor-chase.mjs';
import { recordResults } from './pr-doctor-decide.mjs';
import { GH_CALL_TIMEOUT_S, RUN_BUDGET_MIN, runDeadlineMs } from './pr-doctor-limits.mjs';
import { MAX_DIGEST_TRIES, addOwed, afterSend, beforeSend, digestDue, digestParts, digestProblem, easternDayHour, entryOf, isStalled, owedText, planDigest, reviewState } from './pr-doctor-stalled.mjs';

export const STALL_CALL_MS = 30_000;          // one chat or ticket call
export const STALL_SLACK_MS = 30_000;        // how late after its one clock reading a send may start and still be covered
export const STALL_SEND_MS = STALL_CALL_MS + STALL_SLACK_MS;   // the window reserved in the day, and required in the run
export const STALL_READ_MS = 5 * 60_000;      // all of the stage's reads
export const STALL_SEND_RESERVE_MS = 3 * 60_000;
export const STALL_MAX_CALLS = 300;           // gh calls, one per page
export const STALL_MAX_PAGES = 10;
const MIN_CALL_MS = 5_000;

/**
 * The day's places. `take(booked, at)` gives the ledger marks for the days a send decided at `at` could land in that are not yet `booked`,
 * or null when one of those is full. `claim(write)` books them with `write(marks)`, then reads the clock again, because the save itself
 * takes time, and books a day that has come into reach. It returns that last reading, which covers `STALL_SEND_MS` from it: the caller
 * judges the run's time by the SAME reading and sends at once. Null: do not send (what was booked stays booked).
 */
export function dailySlots({ ledger, perDay, clock }) {
  const take = (booked = new Set(), at = clock()) => {
    const days = [...new Set([at, at + STALL_SEND_MS].map((t) => new Date(t).toISOString().slice(0, 10)))].filter((d) => !booked.has(d));
    return days.every((d) => Number(ledger().days?.[d] ?? 0) < perDay) ? days.map((day) => ({ digest: true, day })) : null;
  };
  const claim = (write) => {
    const booked = new Set();
    for (let i = 0; i < 3; i += 1) {
      const at = clock();
      const marks = take(booked, at);
      if (!marks) return null;
      if (i > 0 && !marks.length) return at;
      if (!write(marks)) return null;
      for (const m of marks) booked.add(m.day);
    }
    return null;
  };
  return { take, claim };
}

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

/**
 * Reads PRs once each. `main` is the sweep's own results (non-draft facts, not read twice). `read(p, extras)` resolves to the item, or null
 * when a limit stopped the read; `extras` adds what only the push time and a full history need (stalledExtras).
 */
function reader({ repo, gh, main, nowMs, append }) {
  const known = new Map(main.map((r) => [r.number, r]));
  const done = new Map();
  return async (p, extras) => {
    const had = done.get(p.number);
    if (had && (had.extras || !extras)) return had.item;
    let r = had?.item ?? known.get(p.number) ?? await classifyPr(repo, p.number, { gh, now: () => nowMs });
    const full = extras || (r.ok && ((r.facts.roleReview?.reviews?.length ?? 0) >= 100 || (r.facts.roleReview?.comments?.length ?? 0) >= 100));
    if (r.ok && full) r = { ...r, facts: { ...r.facts, ...await stalledExtras(repo, p, r.facts, { gh }) } };
    if (gh.stop.why) return null;   // a limit, not a fact about this PR
    for (const w of r.ok ? r.facts.stallWarnings ?? [] : [String(r.reason).slice(0, 300)]) append(`WARN: #${p.number} stalled list: ${w}`);
    const item = { ...r, number: p.number, draft: p.draft };
    done.set(p.number, { item, extras: full });
    return item;
  };
}

/** The pings of parts A and B, within `room`. Each is marked as a try before it is sent, and as sent only when confirmed. */
async function chase({ read, prs, ledger, commitLedger, slots, sendTo, ownerOf, inTime, planned, room, nowMs, clock, end, dryRun, append }) {
  const items = [];
  const owners = new Map();
  let unread = 0;
  for (const p of prs.filter((x) => !x.draft || isHeld(x.labels))) {
    const it = await read(p, isHeld(p.labels));
    if (!it) { unread += 1; continue; }
    items.push(it);
    if (!it.ok) continue;
    if (!reviewState(it.facts).changesAt.length) continue;
    try {
      const r = it.owner ?? await ownerOf(it, inTime);
      if (r?.to) owners.set(it.number, r);
    } catch (e) { append(`WARN: #${it.number} chase: owner lookup failed (${String(e.message).split('\n')[0].slice(0, 120)}); no owner ping this run`); }
  }
  if (unread) append(`WARN: chase: ${unread} PR(s) not read in time; the next run tries again`);
  const { pings, seen, notes } = chaseDue(items, { ledger: ledger(), nowMs, owners, alreadyPlanned: planned });
  for (const n of notes) append(`WARN: #${n.pr} chase: ${n.note}`);
  if (seen.length && !commitLedger({ seen })) return { used: 0, errors: 0 };
  let used = 0;
  let errors = 0;
  for (const a of pings) {
    if (used >= room || !slots.take()) { append(`chase: the action cap is reached; ${pings.length - used} ping(s) wait`); break; }
    if (clock() + STALL_SEND_MS > end) { append('chase: no time left to send; the rest waits'); break; }
    if (dryRun) { append(`WOULD ping ${a.to} (${a.template}): #${a.pr} ${a.class}`); used += 1; continue; }
    let tried = false;
    const booked = slots.claim((marks) => { const ok = commitLedger({ attempted: tried ? [] : [{ key: a.triesKey }], done: marks }); tried ||= ok; return ok; });
    if (booked === null) { append(`chase: #${a.pr} ${a.class} not sent: no daily place or it could not be saved`); break; }   // the try and the day's place, before the send
    if (booked + STALL_SEND_MS > end) { append(`chase: #${a.pr} ${a.class} not sent: saving took the rest of the time`); break; }   // the try and the place stay booked
    used += 1;
    if (!await sendTo(a.to, a.template, a)) { errors += 1; continue; }
    if (!commitLedger({ done: [{ key: a.key, action: 'ping', reserved: true }] })) { append(`WARN: chase: #${a.pr} ${a.class}: the ping was delivered but NOT recorded; a later run may repeat it`); break; }
  }
  return { used, errors };
}

/**
 * The stage. `ledger` is the ledger as already saved by this run; `record(ledger, { done, digest })` returns the next one and `save` writes
 * it (throwing on failure). `send(body)` returns true only for a confirmed delivery. Returns { errors }.
 */
export async function runStalledList({ repo, gh, ledger, save, send, sendTo, ownerOf, listRun, names, main, planned = new Set(), room, perDay, nowMs, clock, runBudgetMin = RUN_BUDGET_MIN, dryRun, append }) {
  let cur = ledger;
  let errors = 0;
  let used = 0;
  const counted = (...args) => { used += 1; return send(...args); };
  let broken = false;   // the ledger could not be written: nothing more is sent
  const { day } = easternDayHour(nowMs);
  const end = runDeadlineMs(nowMs, runBudgetMin);
  const commitLedger = (results) => {
    if (dryRun) return true;
    const bad = results.digest ? digestProblem(results.digest) : null;   // never write what the next run would refuse: that would stop the whole doctor
    if (bad) { broken = true; errors += 1; append(`WARN: stalled list: state not written (${bad}); nothing more is sent this run.`); return false; }
    try { const next = recordResults(cur, results, clock()); save(next); cur = next; return true; }
    catch (e) { broken = true; errors += 1; append(`WARN: chase: could not write the ledger (${String(e.message).split('\n')[0]}); nothing more is sent this run.`); return false; }
  };
  const commit = (digest, done = []) => commitLedger({ digest, done });
  const slots = dailySlots({ ledger: () => cur, perDay, clock });
  const notice = () => ({ commit, slots, send: counted, room: room - used, nowMs, clock, end, append });
  let held = false;   // an owed notice went unconfirmed: no second notice this run, a new failure is only recorded
  if (!dryRun && cur.digest?.owed) { const n = await sendOwed({ state: cur.digest, ...notice() }); errors += n; held = n > 0; }
  if (broken) return { errors };
  const readEnd = Math.min(clock() + STALL_READ_MS, end - STALL_SEND_RESERVE_MS);
  const bounded = boundedGh(gh, { clock, deadline: readEnd });
  const inTime = (...args) => { if (clock() >= readEnd) throw new Error('the time for the list is spent'); return listRun(...args); };
  let open = null;
  let readPr = null;
  let failure = null;
  try {
    const probe = checkBudget({ need: STALL_MAX_CALLS, rateLimitJson: bounded(['api', 'rate_limit']) });
    if (!probe.ok) throw refusalError(probe);
    open = listOpenPrs(repo, { gh: bounded, includeDrafts: true }).prs;
    readPr = reader({ repo, gh: bounded, main, nowMs, append });
  } catch (e) {
    failure = 'stage';
    append(`WARN: stalled list: ${String(e?.message ?? e).split('\n')[0].slice(0, 300)}`);
  }

  // ---- parts A and B: every run ----
  if (!failure) {
    try {
      const c = await chase({ read: readPr, prs: open, ledger: () => cur, commitLedger, slots, sendTo, ownerOf, inTime, planned, room: room - used, nowMs, clock, end, dryRun, append });
      used += c.used;
      errors += c.errors;
    } catch (e) { errors += 1; append(`WARN: chase failed (${String(e?.message ?? e).split('\n')[0].slice(0, 300)}); no more reviewer or owner pings this run`); }
  }

  // ---- part C: the daily list ----
  if (broken || !digestDue(cur.digest, nowMs)) return { errors };
  const prior = cur.digest;
  const only = prior?.day === day && prior.listed ? prior.unread : null;
  let read = { entries: [], unread: only ?? [], open: null };
  if (!failure && (!only || only.length)) {
    try {
      const items = [];
      const unread = [];
      for (const p of open.filter((x) => !only || only.includes(x.number))) {
        const it = await readPr(p, true);
        if (it) items.push(it); else unread.push(p.number);
      }
      const entries = [];
      let unasked = 0;
      for (const it of items) {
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
      read = { entries, unread, open: new Set(open.map((p) => p.number)) };
      if (unread.length) append(`WARN: stalled list: ${unread.length} PR(s) NOT checked (${bounded.stop.why}): ${unread.map((n) => `#${n}`).join(' ')}`);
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
    if (clock() + STALL_SEND_MS > end) { append('stalled list: no time left to send; the rest waits'); break; }
    const at = slots.claim((marks) => commit(beforeSend(state), marks));
    if (at === null) { append('stalled list: no daily place or it could not be saved; the rest waits'); commit(state); break; }
    if (at + STALL_SEND_MS > end) { append('stalled list: saving took the rest of the time; the rest waits'); commit(state); break; }
    const ok = await counted(p.body);
    state = afterSend(beforeSend(state), p.prs, ok);
    if (!commit(state)) break;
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

async function sendNotice({ base, held = false, commit, slots, send, room, nowMs, clock, end, append }) {
  let later = held ? 'a notice already went unconfirmed this run' : base.tries >= MAX_DIGEST_TRIES ? 'the tries for today are used up'
    : room < 1 ? 'the action cap is used up' : clock() + STALL_SEND_MS > end ? 'no time is left in this run' : null;
  if (!later && !slots.take()) later = 'the action cap is used up';
  if (later) { append(`stalled list: could not be made, and ${later}; the notice is owed to a later run`); commit(base); return 0; }
  const trying = beforeSend(base);
  const at = slots.claim((marks) => commit(trying, marks));
  if (at === null) { append('stalled list: the notice is not sent: no daily place or it could not be saved; it stays owed'); commit(base); return 0; }
  if (at + STALL_SEND_MS > end) { append('stalled list: the notice is not sent: saving took the rest of the time; it stays owed'); commit(base); return 0; }
  const { day } = easternDayHour(nowMs);
  const ok = await send(null, owedText(base.owed, day));
  const after = afterSend(trying, [], ok);
  if (ok) {
    const { owed, ...rest } = after;
    const told = [...new Set([...toldToday(rest, day), ...Object.keys(owed).filter((code) => owed[code].last === day)])];
    commit({ ...rest, ...(told.length ? { failedDay: day, told } : {}) });
  }
  else commit(after);
  return ok ? 0 : 1;
}
