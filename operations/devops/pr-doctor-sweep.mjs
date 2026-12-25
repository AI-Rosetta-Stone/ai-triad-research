// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1498 (PR doctor 2/3, design t/1495#2, Security t/1495#5): the runner. Reads every open PR (pr-facts.mjs), decides (pr-doctor-decide.mjs, pure),
// and carries out only what the mode allows. The 30-minute Windows task that runs it is t/1499 and is NOT registered by this change.
//
//   node operations/devops/pr-doctor-sweep.mjs [--dry-run] [--send-pings] [--act-classes=rerun] [--repo owner/repo]
//        [--ledger <path>] [--log <path>] [--init-ledger] [--app-token-env NAME] [--daemon http://127.0.0.1:7420] [--chase-stalled]
//
// --chase-stalled (t/2999, D-251; OFF by default, turning it on needs the Tech Lead's go): after everything else, chases late reviews on held
// T2 PRs and unanswered change requests (pr-doctor-chase.mjs), and once a day from 08:00 US Eastern pings the Tech Lead with every open PR,
// drafts included, that had no push and no review for 24 h (pr-doctor-stalled-run.mjs).
//
// MODES. Default (no flag) is a dry run: nothing is sent, commented or changed; every would-be action is logged. `--send-pings` sends the ping
// classes (d, e, f) through the local Interweave chat. The one ACTING class left (`rerun`) runs ONLY when named in `--act-classes` (the TL's go);
// otherwise it is logged as `would act`. `enqueue` is NOT a class any more (t/1611, TL ruling t/1495#11): approved-green-not-queued is a ping to the author and the TL.
// `--act-classes=enqueue` is accepted and IGNORED with a WARN line, so an old command line keeps running without enqueuing anything. `--dry-run` overrides both flags (nothing happens).
// TOKENS (Security (1)): reads and comments use the reviewer-App token named by `--app-token-env` (the env var must be set by the caller; this file
// never prints its value; makeGh reads it once and then DELETES it from process.env, so no child process (the user's gh) inherits it,
// t/1503 C). Only `gh run rerun --failed` uses the signed-in user's gh. With no App token the sweep falls
// back to the user's gh for reads and comments and WARNs in the log (the fallback Security accepted). The log says which token each kind used.
// LEDGER (Security (5)): %LOCALAPPDATA%/aitriad/pr-doctor.json, keyed (PR, head, class, action); a failed send or action is not recorded. It is
// NOT trusted input: missing (without --init-ledger), unparsable or the wrong shape makes the sweep act on NOTHING and ping the DevOps Lead.
// LOG: every run appends one summary line to %LOCALAPPDATA%/aitriad/pr-doctor.log (counts and PR numbers only; never a token or PR text).
// Exit: 0 clean; 1 an action, send or fact read failed (see the log); 2 usage; 3 refused (untrusted ledger, or the API budget).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { checkBudget, readRateLimit, refusalError } from './gh-budget.mjs';
import { sweepFacts, DEFAULT_REPO } from './pr-facts.mjs';
import { isGateFile, gateFileChangeVerdict } from './gate-file-change.mjs';
import { PLATFORM_RE } from './infra-rearm-sweep.mjs';
import { resolveOwner, citedTickets, makeAppRun, SENDER, DEVOPS_LEAD, trainArea, TRAIN_OWNERS } from './stuck-pr-ping.mjs';
import {
  decideActions, applyValve, validateDailyCap, valveAlreadySent, MAX_ACTIONS_PER_DAY, MAX_ACTIONS_PER_RUN, ledgerProblem, recordResults, nextTrainStates, episodesToSee, valveNeedText, MONITOR_OVER_CAP, TEMPLATES, ACTING_CLASSES, COLLABORATORS, keyOf,
} from './pr-doctor-decide.mjs';
import { createWriter } from './pr-doctor-gh-write.mjs';
import { STALL_CALL_MS, dailySlots, runStalledList, sendOwed, tellFailed } from './pr-doctor-stalled-run.mjs';
import { digestDue } from './pr-doctor-stalled.mjs';
import { MONITORED_WORKFLOWS, monitorRunOf, planMonitor, applyMonitorPings } from './pr-doctor-monitor.mjs';
import { findLateRequests, planLateRequestPings } from './pr-doctor-late-requests.mjs';
import { readFileCounts, readWasQueued, smallTrainWait } from './small-train.mjs';
import { ghLimitOptions, runDeadlineMs, RUN_BUDGET_MIN } from './pr-doctor-limits.mjs';

/** PURE. The UTC day(s) a send between two instants could have landed in: the daily cap is counted there, not at the run's start (t/2999). */
const utcDays = (...at) => [...new Set(at.map((t) => new Date(t).toISOString().slice(0, 10)))];
const appData = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'aitriad');
export const DEFAULT_LEDGER = () => path.join(appData(), 'pr-doctor.json');
export const DEFAULT_LOG = () => path.join(appData(), 'pr-doctor.log');

export function parseArgs(argv) {
  const o = { maxPerDay: MAX_ACTIONS_PER_DAY, dryRun: false, sendPings: false, actClasses: new Set(), ignoredActClasses: [], chaseStalled: false, repo: DEFAULT_REPO, ledger: DEFAULT_LEDGER(), log: DEFAULT_LOG(), initLedger: false, appTokenEnv: null, daemon: 'http://127.0.0.1:7420' };
  const bad = [];
  for (const a of argv) {
    let m;
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--send-pings') o.sendPings = true;
    else if (a === '--init-ledger') o.initLedger = true;
    else if (a === '--chase-stalled') o.chaseStalled = true;   // t/2999: off by default; turning it on needs the Tech Lead's go
    else if ((m = /^--act-classes=(.*)$/.exec(a))) {
      for (const c of m[1].split(',').map((s) => s.trim()).filter(Boolean)) { if (ACTING_CLASSES.includes(c)) o.actClasses.add(c); else if (c === 'enqueue') o.ignoredActClasses.push(c); else bad.push(`--act-classes: unknown class ${JSON.stringify(c)} (acting classes: ${ACTING_CLASSES.join(', ')})`); }
    } else if ((m = /^--max-actions-per-day=(.*)$/.exec(a))) {
      try { o.maxPerDay = validateDailyCap(m[1]); } catch (e) { bad.push(`--max-actions-per-day: ${String(e.message).split('\n')[1]}`); }
    } else if ((m = /^--repo=([\w.-]+\/[\w.-]+)$/.exec(a))) o.repo = m[1];
    else if ((m = /^--ledger=(.+)$/.exec(a))) o.ledger = m[1];
    else if ((m = /^--log=(.+)$/.exec(a))) o.log = m[1];
    else if ((m = /^--app-token-env=([A-Z][A-Z0-9_]*)$/.exec(a))) o.appTokenEnv = m[1];
    else if ((m = /^--daemon=(http:\/\/127\.0\.0\.1:\d+)$/.exec(a))) o.daemon = m[1];
    else bad.push(`unknown argument ${JSON.stringify(a)}`);
  }
  return { o, bad };
}

/** `gh` as a function; with `tokenEnv` set (and present in the environment) its calls carry that token as GH_TOKEN. The value is never read into a log. */
export function makeGh(tokenEnv, env = process.env, exec = execFileSync) {
  const token = tokenEnv ? env[tokenEnv] : null;
  // Security t/1503 (C): the token lives only in this closure from here on. Removing it from the environment means enqueue-pr.mjs and every
  // other child process (which inherit process.env) never see it; only the App-token gh calls below carry it, as GH_TOKEN.
  if (tokenEnv && token !== undefined) delete env[tokenEnv];
  return Object.assign(
    (args, { timeoutMs } = {}) => exec('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], env: token ? { ...env, GH_TOKEN: token } : env, ...ghLimitOptions(), ...(timeoutMs ? { timeout: timeoutMs } : {}) }),   // t/1740: 60 s per call
    { usesApp: !!token },
  );
}

/** Reads the ledger. Returns { ledger, problem }: a missing file is a problem unless `init`, an unparsable or malformed one always is. */
export function loadLedger(file, { init = false, fsx = fs } = {}) {
  if (!fsx.existsSync(file)) return init ? { ledger: { version: 1, keys: {}, episodes: {}, days: {} }, problem: null, created: true } : { ledger: null, problem: 'missing (first run? start it with --init-ledger)' };
  let parsed;
  try { parsed = JSON.parse(fsx.readFileSync(file, 'utf8')); } catch { return { ledger: null, problem: 'not valid JSON' }; }
  const problem = ledgerProblem(parsed);
  return problem ? { ledger: null, problem } : { ledger: { episodes: {}, days: {}, ...parsed }, problem: null };
}

/** Atomic write: temp file in the same folder, then rename. */
export function saveLedger(file, ledger, fsx = fs) {
  fsx.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fsx.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
  fsx.renameSync(tmp, file);
}

/** Does the failed run's log carry an infra / platform / rate-limit signature (infra-rearm-sweep's own predicate)? A log that cannot be read is NOT infra. */
export function infraSignatureOf(runId, ghRead) {
  try {
    const text = String(ghRead(['run', 'view', String(runId), '--log-failed'])).split('\n').slice(-400).join('\n');
    return PLATFORM_RE.test(text);
  } catch { return false; }
}

/**
 * PURE (t/2104, Security p/131#354). The run a required-check-failed item is blocked on: the facts' run whose id is the blocker's own `detail.runId`, and only when it is a
 * ci.yml run (the main-red comparison is against main's ci.yml jobs). A PR with a second failing check in another workflow can no longer be folded in through that other
 * workflow's jobs. No blocker run, a run not in the facts, or a run of another workflow: null (the PR is pinged on its own, failing open to noise).
 */
export function blockerCiRunOf(item) {
  const id = item?.blocker?.detail?.runId;
  if (id == null) return null;
  const run = (item.facts?.runs ?? []).find((r) => r.id === id);
  return run && /(^|\/)ci\.yml$/.test(String(run.path ?? '')) ? run : null;
}

/** t/2815: the changed file names of one PR (paginated). Throws on a failed read, or at GitHub's 3000-file cap (the list may be incomplete). */
export function prFilesOf(repo, number, ghRead) {
  const names = String(ghRead(['api', `repos/${repo}/pulls/${number}/files?per_page=100`, '--paginate', '--jq', '.[].filename'])).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (names.length >= 3000) throw new Error('the file list reached the 3000-file cap and may be incomplete');
  return names;
}

/** t/3343: whether enqueue-pr would still refuse this train under the small-change wait, so "not queued" needs no ping yet. The same check the enqueue runs. */
export function smallTrainHeld(repo, number, nowMs, ghRead) {
  const meta = JSON.parse(ghRead(['api', `repos/${repo}/pulls/${number}`]));
  const pr = { headRefName: meta?.head?.ref, title: meta?.title, body: meta?.body ?? '', author: meta?.user?.login, createdAt: meta?.created_at };
  return smallTrainWait({ pr, nowMs, readFiles: () => readFileCounts(repo, number, ghRead), wasQueued: () => readWasQueued(repo, number, ghRead) });
}

/**
 * t/1927 rule 1: the failed jobs of one run, by name (`gh api .../actions/runs/<id>/jobs`). Throws on a failed read (the caller treats that as 'unknown').
 * @returns {string[]}
 */
export function failedJobsOf(repo, runId, ghRead) {
  const out = JSON.parse(ghRead(['api', `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`, '--jq', '[.jobs[] | select(.conclusion == "failure") | .name]']));
  if (!Array.isArray(out)) throw new Error('the jobs reply was not a list');
  return out.map(String);
}

/**
 * t/1927 rule 1 (TL p/9#1610): main's newest COMPLETED ci.yml run on the default branch, and whether it is red. One list call, plus one jobs call only when it failed.
 * A completed run that concluded cancelled or skipped is passed over (it says nothing); the FIRST red run of the current streak is the oldest failure before the
 * newest run that succeeded (Security t/1927#2 (3): the ping names it). Returns { ok: true, conclusion, ... } or { ok: false, reason }: a failed read is never 'green'.
 */
export function mainRunOf(repo, ghRead, { branch = 'main' } = {}) {
  try {
    const runs = JSON.parse(ghRead(['api', `repos/${repo}/actions/workflows/ci.yml/runs?branch=${branch}&status=completed&per_page=20`, '--jq', '[.workflow_runs[] | {id, conclusion, url: .html_url, headSha: .head_sha}]']));
    const real = (Array.isArray(runs) ? runs : []).filter((r) => r.conclusion === 'success' || r.conclusion === 'failure');
    if (!real.length) return { ok: true, conclusion: 'none' };
    const newest = real[0];
    if (newest.conclusion !== 'failure') return { ok: true, conclusion: newest.conclusion, url: newest.url, headSha: newest.headSha };
    let first = newest;
    for (const r of real) { if (r.conclusion !== 'failure') break; first = r; }
    return { ok: true, conclusion: 'failure', url: newest.url, headSha: newest.headSha, failedJobs: failedJobsOf(repo, newest.id, ghRead), firstRed: { url: first.url, headSha: first.headSha } };
  } catch (e) { return { ok: false, reason: String(e?.message ?? e).split(/\r?\n/)[0] }; }
}

const LOG_CLASS_RE = /^[a-z-]+$/;
/** PURE. The one-line summary of a run for the log: counts and PR numbers only. */
export function summaryLine({ nowMs, mode, scanned, classes, wanted, taken, errors, calls, tokens, valve, ledgerNote, cap }) {
  const cls = Object.entries(classes).map(([c, n]) => `${LOG_CLASS_RE.test(c) ? c : 'other'}:${n}`).join(',') || 'none';
  return `${new Date(nowMs).toISOString()} mode=${mode} scanned=${scanned} classes=${cls} wanted=${wanted} taken=${taken} errors=${errors} calls=${calls} tokens=[reads=${tokens.reads} comment=${tokens.comment} rerun=${tokens.rerun}]${valve ? ` valve=HIT(${valve})` : ''}${ledgerNote ? ` ledger=${ledgerNote}` : ''}${Number.isInteger(cap) ? ` cap=${cap}` : ''}`;   // t/1927 (Security (1)): the daily cap in force is in every summary line
}

/**
 * The run. `deps` (all optional, for tests): { ghRead, ghApp, ghUser, writer, appRun, facts, ownerOf, infraOf, now, budget, fsx, out }.
 * Returns the exit code.
 */
/**
 * PURE (t/1611#4, #6359 false positive). Is there already a gate-change review on this head? Decided by gateFileChangeVerdict, the function enqueue-pr uses:
 * a reviewer-App APPROVED review bound to the CURRENT head whose body starts `Approved (Tech Lead):` or `Approved (Security):`. Returns { has, role }.
 * The package.json `scripts` arm of the verdict is not read here (no base/head file reads in the doctor); a miss only leaves the gate note on the ping.
 */
export function gateReviewAtHead(files, reviews, headSha) {
  for (const r of reviews ?? []) {
    const v = gateFileChangeVerdict({
      files: { paths: files, expectedCount: files.length, listedCount: files.length }, headSha,
      override: { review: { id: r.id ?? null, user: { login: r.login }, state: r.state, commit_id: r.commitId, body: r.body } },
    });
    if (v.reason === 'gate_files_overridden') return { has: true, role: v.role };
  }
  return { has: false, role: null };
}

export async function run(o, deps = {}) {
  const out = deps.out ?? ((l) => console.log(l));
  const fsx = deps.fsx ?? fs;
  const nowMs = (deps.now ?? Date.now)();
  const appGh = deps.ghApp ?? makeGh(o.appTokenEnv);
  const userGh = deps.ghUser ?? makeGh(null);
  const appIsUser = !appGh.usesApp;
  const ghRead = deps.ghRead ?? (appIsUser ? userGh : appGh);
  const writer = deps.writer ?? createWriter({ repo: o.repo, by: DEVOPS_LEAD, ghApp: appIsUser ? userGh : appGh, ghUser: userGh, appIsUser });
  const appRun = deps.appRun ?? makeAppRun(o.daemon);
  const mode = o.dryRun ? 'dry-run' : `${o.sendPings ? 'pings' : 'no-pings'}+act[${[...o.actClasses].join(',') || 'none'}]`;
  const logLines = [];
  const append = (line) => { logLines.push(line); out(line); };
  const flushLog = () => { try { fsx.mkdirSync(path.dirname(o.log), { recursive: true }); fsx.appendFileSync(o.log, `${logLines.join('\n')}\n`); } catch (e) { out(`WARN: could not append to ${o.log} (${String(e.message).split('\n')[0]})`); } };
  const tokens = { ...(writer.tokens ?? { reads: appIsUser ? 'user' : 'app', comment: appIsUser ? 'user' : 'app', rerun: 'user' }) };
  if (appIsUser) append(`${new Date(nowMs).toISOString()} WARN: no reviewer-App token (${o.appTokenEnv ? `env ${o.appTokenEnv} is unset` : 'no --app-token-env'}); reads and comments use the user's gh (the fallback Security accepted, t/1495#5).`);

  for (const c of o.ignoredActClasses ?? []) append(`${new Date(nowMs).toISOString()} WARN: --act-classes=${c} is ignored: ${c} is no longer an acting class (t/1611, TL ruling t/1495#11). An approved, green PR that is not queued is a PING to its author and the Tech Lead; nothing is enqueued by the doctor.`);
  const ping = async (to, template, a) => {
    if (o.dryRun || !o.sendPings) { append(`WOULD ping ${to} (${template}): #${a.pr ?? '-'} ${a.class ?? ''}`.trim()); return { ok: true, sent: false }; }
    if (to === SENDER) { append(`skip ping to the sender itself (${template}); chat refuses a send to yourself`); return { ok: true, sent: false }; }
    try { await appRun('chat', 'send', { sender: SENDER, to, body: TEMPLATES[template](a) }); return { ok: true, sent: true }; }
    catch (e) { append(`WARN: ping to ${to} failed (${String(e.message).split('\n')[0].slice(0, 160)}); not recorded, the next run retries.`); return { ok: false }; }
  };

  // ---- the ledger is untrusted input ----
  const loaded = loadLedger(o.ledger, { init: o.initLedger, fsx });
  const { problem, created } = loaded;
  let { ledger } = loaded;
  if (problem) {
    append(summaryLine({ cap: o.maxPerDay ?? MAX_ACTIONS_PER_DAY, nowMs, mode, scanned: 0, classes: {}, wanted: 0, taken: 0, errors: 1, calls: 0, tokens, ledgerNote: `UNTRUSTED(${problem})` }));
    await ping(COLLABORATORS['DevOps Lead'], 'ping-ledger', { need: problem });
    flushLog();
    return 3;
  }
  if (created) append(`${new Date(nowMs).toISOString()} note: --init-ledger: starting a new empty ledger at ${o.ledger}`);

  // ---- facts (budget-checked, fail closed per PR) ----
  const budget = deps.budget ?? (async (need) => { const r = checkBudget({ need, rateLimitJson: await readRateLimit() }); if (!r.ok) throw refusalError(r); });
  // t/2999: the stalled list's own chat calls: time-bounded, and sent only when chat confirms delivery (it writes a ping even when it cannot).
  const clock = deps.now ?? Date.now;
  const listRun = deps.appRun ?? makeAppRun(o.daemon, { timeoutMs: STALL_CALL_MS });
  const listSend = async (body, need) => {
    const template = body == null ? 'ping-stalled-failed' : 'ping-stalled';
    if (o.dryRun || !o.sendPings) { append(`WOULD ping ${COLLABORATORS['Tech Lead']} (${template})`); return false; }
    try {
      const reply = await listRun('chat', 'send', { sender: SENDER, to: COLLABORATORS['Tech Lead'], body: TEMPLATES[template]({ body, need }) });
      if (/^p\/\d+#\d+$/.test(reply?.ping ?? '') && reply.delivery?.accepted === true) { append(`pinged ${COLLABORATORS['Tech Lead']} (${template})`); return true; }
      append(`WARN: ping (${template}) was not confirmed delivered; it stays pending.`);
    } catch (e) { append(`WARN: ping (${template}) failed (${String(e.message).split('\n')[0].slice(0, 160)}); it stays pending.`); }
    return false;
  };
  const sendTo = async (to, template, a) => {
    if (to === SENDER) { append(`skip ping to the sender itself (${template}); chat refuses a send to yourself`); return false; }
    try {
      const reply = await listRun('chat', 'send', { sender: SENDER, to, body: TEMPLATES[template](a) });
      if (/^p\/\d+#\d+$/.test(reply?.ping ?? '') && reply.delivery?.accepted === true) { append(`pinged ${to} (${template}): #${a.pr} ${a.class}`); return true; }
      append(`WARN: ping to ${to} (${template}) was not confirmed delivered; the next run retries.`);
    } catch (e) { append(`WARN: ping to ${to} (${template}) failed (${String(e.message).split('\n')[0].slice(0, 160)}); the next run retries.`); }
    return false;
  };
  const perDay = o.maxPerDay ?? MAX_ACTIONS_PER_DAY;
  // t/2999: the daily list must never fail silently: when the sweep itself cannot read the PRs on a day it is due, say so once, or owe it.
  const notice = () => ({
    commit: (digest, done = []) => {
      try { const next = recordResults(ledger, { done, digest }, clock()); saveLedger(o.ledger, next, fsx); ledger = next; return true; }
      catch (e) { append(`WARN: could not write the ledger (${String(e.message).split('\n')[0]})`); return false; }
    },
    send: listSend, room: MAX_ACTIONS_PER_RUN, slots: dailySlots({ ledger: () => ledger, perDay, clock }), nowMs, clock, end: runDeadlineMs(nowMs, deps.runBudgetMin ?? RUN_BUDGET_MIN), append,
  });
  const noticeOn = !!o.chaseStalled && !o.dryRun && o.sendPings;
  // Only on the two paths below, where the sweep acts on nothing else: one notice reports this failure and anything owed. On a normal run an
  // owed notice waits for the list stage, after every other action.
  const listFailed = async (code) => {
    if (!noticeOn) return;
    if (digestDue(ledger.digest && { ...ledger.digest, tries: 0 }, nowMs)) await tellFailed({ state: ledger.digest, code, ...notice() });   // used-up tries still record it
    else await sendOwed({ state: ledger.digest, ...notice() });
  };
  let sweep;
  try { sweep = deps.facts ? await deps.facts(o.repo) : await sweepFacts(o.repo, { gh: ghRead, budget, now: deps.now ?? Date.now, runBudgetMin: deps.runBudgetMin ?? RUN_BUDGET_MIN }); }
  catch (e) {
    await listFailed('list');
    append(summaryLine({ cap: o.maxPerDay ?? MAX_ACTIONS_PER_DAY, nowMs, mode, scanned: 0, classes: {}, wanted: 0, taken: 0, errors: 1, calls: 0, tokens, ledgerNote: 'ok' }) + ` REFUSED: ${String(e.message).split('\n')[0].slice(0, 500)}`);
    flushLog();
    return 3;
  }
  if (sweep.unread?.length) {
    // t/1740: the run budget was spent before every PR was read. Partial facts are never acted on: no ping, no comment, no rerun, no ledger write.
    await listFailed('time');
    append(`WARN: the ${deps.runBudgetMin ?? RUN_BUDGET_MIN} min run budget was spent: ${sweep.results.length} PR(s) read, ${sweep.unread.length} NOT read (${sweep.unread.map((n) => `#${n}`).join(' ')}); nothing was acted on this run, the next run starts again.`);
    append(summaryLine({ cap: o.maxPerDay ?? MAX_ACTIONS_PER_DAY, nowMs, mode, scanned: sweep.results.length, classes: {}, wanted: 0, taken: 0, errors: sweep.unread.length, calls: sweep.calls?.total ?? 0, tokens, ledgerNote: 'untouched' }) + ' BUDGET-SPENT');
    flushLog();
    return 4;
  }
  const items = sweep.results.map((r) => ({ ...r }));
  let errors = items.filter((i) => !i.ok).length;
  for (const i of items.filter((x) => !x.ok)) append(`WARN: #${i.number} facts-failed (${String(i.reason).slice(0, 400)})`);

  // ---- enrich what only the impure side can know ----
  const infraOf = deps.infraOf ?? ((id) => infraSignatureOf(id, ghRead));
  const knownRef = { set: null };
  const doctorRun = appRun;
  const ownerOf = deps.ownerOf ?? (async (it, appRun = doctorRun) => {   // t/2999: the stalled list passes its own, time-bounded one
    try {
      knownRef.set ??= await liveCollaborators(appRun);
      const cache = new Map();
      const ticketAssignee = (t) => cache.get(t);
      const cited = citedTickets({ title: it.meta.title ?? '', body: it.facts.body, branch: it.meta.headRef });
      for (const t of [...cited.primary, ...cited.body]) {
        // t/2369: `openChildren` lets the router skip a PARENT (a phase ticket cited as context is never the work); a child that is Done or Cancelled is not open.
        try { const tk = await appRun('tickets', 'get', { id: `t/${t}` }); cache.set(t, ticketFactsOf(tk)); } catch { /* missing: undefined */ }
      }
      const area = () => resolveOwner({ number: it.number, title: '', body: it.facts.body, branch: it.meta.headRef, author: it.meta.authorLogin ?? '', labels: it.facts.labels }, { ticketAssignee, fileOwners: null, known: knownRef.set });
      // t/2369#14 (DevOps Lead ruling): a train/<area> branch ALWAYS goes to the area conductor; a non-train branch goes to the ticket named in the
      // BRANCH first, then the title/body citations (t/2191's cited-ticket rule, kept for non-train branches only).
      return routeByCitedTicket({ number: it.number, title: it.meta.title ?? '', body: it.facts.body, branch: it.meta.headRef }, { ticketAssignee, known: knownRef.set, area, warn: (m) => append(m) });
    } catch { return { to: DEVOPS_LEAD, why: 'owner lookup failed', fallback: true }; }
  });
  for (const it of items.filter((x) => x.ok)) {
    const cls = it.blocker?.class;
    if (['merge-conflict', 'required-check-failed', 'changes-requested-stale', 'approved-not-armed', 'armed-not-queued'].includes(cls)) it.owner = await ownerOf(it);
    if (cls === 'required-check-failed') {
      const run1 = (it.facts.runs ?? []).find((r) => r.status === 'completed' && r.conclusion === 'failure');
      it.infra = run1 ? { [run1.id]: await infraOf(run1.id) } : {};
    }
    if ((cls === 'approved-not-armed' || cls === 'armed-not-queued') && it.facts.files) {
      it.gateFile = it.facts.files.some((f) => isGateFile(f));
      if (it.gateFile) it.gateReview = gateReviewAtHead(it.facts.files, it.facts.roleReview?.reviews, it.meta.headSha);
    }
    if (cls === 'approved-not-armed' && trainArea(it.meta.headRef)) {
      try {
        const wait = deps.smallTrainOf ? await deps.smallTrainOf(it.number) : smallTrainHeld(o.repo, it.number, nowMs, ghRead);
        for (const w of wait.warns ?? []) append(`WARN: #${it.number} ${w}`);
        if (wait.hold) it.smallTrainHold = wait.untilText;
      } catch (e) { append(`WARN: #${it.number} could not read whether the small-change wait holds it (${String(e?.message ?? e).split('\n')[0].slice(0, 160)}); pinged as before (t/3343).`); }
    }
  }

  // ---- t/2815: the changed files of every non-draft area train that shares its area with another, so the parallel-train notice can name real overlap.
  // A failed or capped read leaves `trainFiles` unset; the decision then fires the notice (an unreadable list is never read as "no overlap").
  const trainsByArea = new Map();
  for (const it of items.filter((x) => x.ok && x.meta && x.facts && !x.facts.isDraft)) {
    const area = trainArea(it.meta.headRef);
    if (area) trainsByArea.set(area, [...(trainsByArea.get(area) ?? []), it]);
  }
  for (const group of trainsByArea.values()) {
    if (group.length < 2) continue;
    for (const it of group) {
      try { it.trainFiles = deps.trainFilesOf ? await deps.trainFilesOf(it.number) : prFilesOf(o.repo, it.number, ghRead); }
      catch (e) { append(`WARN: #${it.number} could not read its changed files (${String(e?.message ?? e).split('\n')[0].slice(0, 160)}); the parallel-train notice (t/2815) is sent without an overlap list.`); }
    }
  }

  // ---- t/1927 rule 1: only when a PR has a required-check failure, read main's newest completed ci.yml run ONCE (and, only if it is red, the failed jobs of each such PR) ----
  const failing = items.filter((x) => x.ok && x.blocker?.class === 'required-check-failed');
  let main = null;
  if (failing.length) {
    main = deps.mainRun ? await deps.mainRun(o.repo) : mainRunOf(o.repo, ghRead);
    if (main.ok === false) append(`WARN: could not read main's newest ci.yml run (${main.reason}); required-check failures are pinged per PR as before (t/1927).`);
    else if (main.conclusion === 'failure') {
      for (const it of failing) {
        const run1 = blockerCiRunOf(it);   // t/2104: the blocker's OWN run, and only when it is ci.yml (main's run is ci.yml); anything else is [] and the PR is pinged on its own
        try { it.failedJobs = run1 ? (deps.failedJobsOf ? await deps.failedJobsOf(run1.id) : failedJobsOf(o.repo, run1.id, ghRead)) : []; }
        catch (e) { it.failedJobs = []; append(`WARN: #${it.number} could not read the failed jobs of run ${run1?.id} (${String(e.message).split('\n')[0].slice(0, 120)}); pinged per PR as before (t/1927).`); }
      }
    }
  }

  // ---- decide, cap, carry out ----
  const { actions, skipped, notes = [], trainStateUpdates = [] } = decideActions(items, ledger, nowMs, { actClasses: o.actClasses, dryRun: o.dryRun, main });
  // ---- t/2136: monitored workflows (health-monitor.yml): a red JOB pings its owner, once per streak and once more after 24 h. Read every sweep, whether or not a PR is failing.
  const monitorPlans = [];
  for (const file of o.monitors ?? MONITORED_WORKFLOWS) {
    let obs;
    try { obs = deps.monitorRun ? await deps.monitorRun(file, ledger.monitors?.[file] ?? {}) : monitorRunOf(o.repo, ghRead, file, ledger.monitors?.[file] ?? {}); }
    catch (e) { obs = { ok: false, reason: String(e?.message ?? e).split(/\r?\n/)[0] }; }
    if (!obs.ok) { append(`WARN: could not read ${file}'s runs (${String(obs.reason).slice(0, 160)}); no monitor ping this run, its state is left as it was (an unreadable run is never read as green).`); continue; }
    if (!obs.run) { append(`monitor ${file}: no completed run on main`); continue; }
    const plan = planMonitor(file, obs, ledger.monitors?.[file] ?? {}, nowMs);
    monitorPlans.push({ file, state: plan.state });
    for (const a of plan.actions) actions.push(a);
    const red = Object.keys(plan.state);
    append(`monitor ${file}: newest run ${obs.run.id}, ${red.length ? `RED jobs: ${red.join(', ')}` : 'no red job'}${plan.actions.length ? `, ${plan.actions.length} ping(s) due` : ''}`);
  }
  // ---- t/3285: a change request that lost the race with the merge queue: pings the PR's owner and the Tech Lead, once per PR head ----
  const late = (deps.lateRequests ?? findLateRequests)({ repo: o.repo, ghRead, nowMs });
  if (late.failed.length) { errors += 1; append(`WARN: the late change-request check (t/3285) was NOT done in full, so it is not clean: ${late.failed.join('; ').slice(0, 300)}`); }
  append(`late requests found (t/3285): ${late.found.length}`);
  if (late.found.length) {
    const owners = new Map();
    for (const f of late.found) {
      const item = items.find((i) => i.number === f.number);
      const owner = item?.owner ?? await ownerOf({ number: f.number, meta: { title: f.title, headRef: f.headRef, authorLogin: f.authorLogin }, facts: { body: f.body, labels: f.labels } });
      owners.set(f.number, owner?.to ?? COLLABORATORS['DevOps Lead']);
      if (owners.get(f.number) === SENDER) append(`#${f.number}: its owner is the sender of this doctor; the late-request alert goes to the Tech Lead only (t/3285)`);
    }
    // First in line for the send caps: the merge has happened or is about to.
    actions.unshift(...planLateRequestPings(late.found, { repo: o.repo, ledger, ownerOfPr: (n) => owners.get(n), techLead: COLLABORATORS['Tech Lead'], sender: SENDER, keyOf }));
  }
  for (const s of skipped) append(`skip #${s.pr}: ${s.reason}`);
  for (const n of notes) append(`WARN: #${n.pr} ${n.note}`);
  const valveMarks = [];
  let unsentLate = 0;   // t/3285: alerts due and not confirmed delivered
  const { run: toRun, dropped, hit, cause, hits, overCap } = applyValve(actions, ledger, nowMs, { perDay: o.maxPerDay ?? MAX_ACTIONS_PER_DAY });
  if (overCap > 0) append(`valve: ${overCap} red-monitor ping(s) stand over the daily cap of ${o.maxPerDay ?? MAX_ACTIONS_PER_DAY} (hard ceiling cap + ${MONITOR_OVER_CAP}); only red-monitor pings may pass it (t/2143)`);
  const done = [];
  const attempted = [];
  for (const a of toRun) {
    const tag = `${a.pr == null ? "main" : `#${a.pr}`} ${a.class} ${a.action}`;
    if (a.action === 'ping') {
      const from = clock();
      // A late-request alert is recorded only when chat confirms delivery; unconfirmed, the next run sends it again.
      const r = a.late && !o.dryRun && o.sendPings ? await sendTo(a.to, a.template, a).then((ok) => ({ ok, sent: ok })) : await ping(a.to, a.template, a);
      // t/3285: due and not delivered is pending and not clean, in the no-send modes too.
      if (a.late && !r.sent) { unsentLate += 1; if (r.ok) errors += 1; }
      if (!r.ok) errors += 1; else if (r.sent) { done.push({ ...a, days: utcDays(from, clock()) }); if (!a.late) append(`pinged ${a.to} (${a.template}): ${tag}`); }
      continue;
    }
    if (a.mode !== 'act') { append(`WOULD ${a.action} ${tag} (${a.reason}) [would act: ${o.dryRun ? 'dry-run' : `${a.action} is not in --act-classes`}] token=${tokens[a.action]}`); continue; }
    const call = { kind: 'rerun', runId: a.runIds[0], path: (items.find((i) => i.number === a.pr).facts.runs.find((r) => r.id === a.runIds[0]) ?? {}).path };
    let r;
    const startedAt = clock();
    try { r = writer.write(call); } catch (e) { r = { ok: false, reason: `NOT ALLOWED: ${e.message}` }; }
    if (!r.ok) { errors += 1; if (a.action === 'rerun') attempted.push(a); append(`WARN: ${tag} failed (${String(r.reason).slice(0, 200)})`); continue; }
    done.push({ ...a, days: utcDays(startedAt, clock()) });
    append(`ACTED ${a.action} ${tag} token=${tokens[a.action]}`);
    const body = TEMPLATES[`comment-${a.action}`](a);
    try { writer.write({ kind: 'comment', pr: a.pr, body }); } catch (e) { append(`WARN: the comment for ${tag} failed (${String(e.message).split('\n')[0].slice(0, 160)}); the action itself was taken.`); }
  }
  for (const d of dropped) append(`valve: dropped ${d.action} ${d.pr == null ? "main" : `#${d.pr}`} ${d.class}`);
  const held = dropped.filter((d) => d.late);
  if (held.length) { errors += 1; unsentLate += held.length; append(`WARN: ${held.length} late change-request alert(s) (t/3285) NOT sent because of the send cap; they stay pending: ${held.map((d) => `#${d.pr}`).join(' ')}`); }
  if (hit) {
    append(`valve HIT: ${(hits ?? []).length > 1 ? hits.map((h) => `${h.cause}: ${h.hit}`).join('; and ') : hit}`);   // one cause: the text as before; several: each named (t/2145)
    // t/1723 (Security p/131#291): the valve ping goes out ONCE per UTC day per cause ('daily-cap', 'per-run-cap' and, t/2145, 'monitor-ceiling' are three causes), recorded in the ledger only when BOTH sends were confirmed.
    // t/2145: one ping per sweep names every cause hit this sweep; it goes when at least one of them has not been pinged today, and marks all of them.
    const causes = (hits ?? [{ cause, hit }]).map((h) => h.cause);
    const pending = causes.filter((c) => !valveAlreadySent(ledger, nowMs, c));
    if (!pending.length) append(`valve: already pinged today for ${causes.join(', ')}; not again`);
    else {
      const need = valveNeedText(hit, overCap, o.maxPerDay ?? MAX_ACTIONS_PER_DAY, hits);
      const a = await ping(COLLABORATORS['DevOps Lead'], 'ping-valve', { need });
      const b = await ping(COLLABORATORS.Security, 'ping-valve', { need });
      if (a.sent && b.sent) valveMarks.push(...causes);
    }
  }

  // ---- record only what happened; first-seen episodes always ----
  if (!o.dryRun) {
    const monitors = Object.fromEntries(monitorPlans.map((p) => [p.file, applyMonitorPings(p.state, done.filter((d) => d.monitor && d.file === p.file).flatMap((d) => d.jobs), nowMs)]));
    let saved = null;
    try { const next = recordResults(ledger, { done: done.filter((d) => d.mode !== 'would-act'), attempted, seen: episodesToSee(items), valve: valveMarks, monitors, trainStates: nextTrainStates(trainStateUpdates, ledger.trainStates, new Set(done.filter((d) => d.mode !== 'would-act').map((d) => d.key))) }, nowMs); saveLedger(o.ledger, next, fsx); saved = next; }
    catch (e) { errors += 1; append(`WARN: could not write the ledger (${String(e.message).split('\n')[0]}); nothing is recorded, the next run retries.`); }
    // ---- t/2999 (C): the daily stalled list, after everything above is done and saved ----
    if (o.chaseStalled && saved) {
      const r = await runStalledList({
        repo: o.repo, gh: ghRead, ledger: saved, save: (l) => saveLedger(o.ledger, l, fsx), send: listSend, sendTo, ownerOf, listRun, planned: new Set(actions.map((a) => a.key)),
        names: Object.fromEntries(Object.entries(COLLABORATORS).map(([n, id]) => [id, n])), main: items, room: MAX_ACTIONS_PER_RUN - toRun.length, perDay,
        nowMs, clock, runBudgetMin: deps.runBudgetMin ?? RUN_BUDGET_MIN, dryRun: !o.sendPings, append,
      });
      errors += r.errors;
    }
  } else if (o.chaseStalled) {
    await runStalledList({ repo: o.repo, gh: ghRead, ledger, send: listSend, sendTo, planned: new Set(actions.map((a) => a.key)), ownerOf, listRun, names: {}, main: items, room: 0, perDay, nowMs, clock, dryRun: true, append });
  }
  const classes = {};
  for (const i of items) if (i.ok && i.blocker) classes[i.blocker.class] = (classes[i.blocker.class] ?? 0) + 1;
  append(summaryLine({ cap: o.maxPerDay ?? MAX_ACTIONS_PER_DAY, nowMs, mode, scanned: items.length, classes, wanted: actions.length, taken: done.length, errors, calls: sweep.calls?.total ?? 0, tokens, valve: hit, ledgerNote: 'ok' }) + (unsentLate || late.failed.length ? ` pending=late-requests(${unsentLate} unsent${late.failed.length ? ', check incomplete' : ''})` : ''));
  flushLog();
  return errors ? 1 : 0;
}

/** The live collaborators of the sender's local team, as stuck-pr-ping does. */
/**
 * PURE (t/2369, DevOps Lead ruling t/2369#14; supersedes the t/2191 title-first order). Who a doctor ping about a PR goes to:
 * (1) A `train/<area>-…` branch ALWAYS goes to that area's conductor (TRAIN_OWNERS): the conductor owns the train and the merge queue, and
 *     forwarding to a cited ticket's owner is the conductor's call, not the router's. No title exception, no cited-ticket exception — under the
 *     old t/2191 order a cited ticket's assignee beat the branch owner (#7776 went to TaxonomyServer by a cited ticket, #7794 to Rosetta Stone
 *     by a title citation; both are train branches whose conductor was never consulted).
 * (2) A non-train branch: the ticket named in the BRANCH first (`feat/t<N>-<slug>` → its assignee), then the title and body citations
 *     (lowest number within each tier), each guarded as before: a finished ticket (Done/Cancelled), a parent with open children, the human and
 *     a non-collaborator are never the work. The ruling's "body parent" tier has no body convention to read — bodies cite tickets inline — so
 *     the body citations are that tier.
 * (3) Nothing left: FALL BACK to `area()` (the area-train / existing rule), never silent: a WARN line names why and the ping reason says it too.
 * Dependabot PRs keep their own rule. `ticketAssignee(n)`: { id, kind, status, openChildren } | null (no assignee) | undefined (unreadable / not found).
 */
/** PURE. What the router needs from a `tickets get` answer: { id, kind, status, openChildren } of the assignee, or null when unassigned. A child that is Done or Cancelled is not open. */
export function ticketFactsOf(tk) {
  if (!tk?.assignee) return null;
  return { id: tk.assignee.id, kind: tk.assignee.kind, status: tk.status, openChildren: (tk.children ?? []).filter((c) => !['Done', 'Cancelled'].includes(c.status)).length };
}

export function routeByCitedTicket(pr, { ticketAssignee, known, area, warn = () => {} }) {
  const branch = String(pr.branch ?? '');
  if (/^dependabot\//.test(branch)) return area();
  // t/2369#14 rule 1: a train branch goes to its area conductor, ALWAYS — the conductor owns the train and the merge queue; forwarding to a
  // cited ticket's owner is the conductor's call, not the router's. No title exception, no cited-ticket exception (the old t/2191 order let a
  // cited ticket's assignee beat the branch owner: #7776, #7794).
  const train = trainArea(branch);
  if (train) {
    const conductor = TRAIN_OWNERS[train];
    if (conductor && known.has(conductor)) return { to: conductor, why: `${train} train branch: the area conductor owns the train and the merge queue (t/2369#14 rule 1)`, fallback: false };
    // Unlisted area, or a conductor who is not a live collaborator: the area rule's ticket logic decides, with a WARN so it is never silent.
    warn(`WARN: #${pr.number} is a train/${train} branch but its conductor ${conductor ?? '(area not in TRAIN_OWNERS)'} is not a live collaborator; the area rule decides.`);
    const r = area();
    return { ...r, why: `train/${train} branch; conductor not routable: ${r.why}`, fallback: true };
  }
  // t/2369#14 rule 2: a non-train branch — the ticket named in the BRANCH first, never a cited ticket's assignee over the branch's own ticket;
  // then the title and body citations (lowest number within each tier), guarded as before (a finished ticket, a parent, the human, a
  // non-collaborator are never the work).
  const branchRefs = citedTickets({ title: '', body: '', branch }).primary;
  const titleRefs = citedTickets({ title: pr.title ?? '', body: '', branch: '' }).primary;
  const bodyRefs = citedTickets({ title: '', body: pr.body ?? '', branch: '' }).body;
  const asc = (set) => [...set].sort((a, b) => a - b);
  const list = [...new Set([...asc(branchRefs), ...asc(titleRefs), ...asc(bodyRefs)])];
  const skippedParents = [];
  const fall = (why) => {
    const r = area();
    warn(`WARN: #${pr.number} is pinged by the area rule (${r.to}), not by a cited ticket: ${why}`);
    return { ...r, why: `${r.why}; not routed by a cited ticket: ${why}` };
  };
  if (!list.length) return fall('it cites no ticket');
  const notes = [];
  for (const n of list) {
    const a = ticketAssignee(n);
    if (a === undefined) { notes.push(`t/${n} could not be read`); continue; }
    if (!a) { notes.push(`t/${n} has no assignee`); continue; }
    // t/2369#7 (Lead p/233#1637): a FINISHED ticket (Done or Cancelled) is not the work either; #7695 cited t/2373 (open) and t/2362 (Done, still assigned) and went to the wrong owner.
    if (a.status === 'Done' || a.status === 'Cancelled') { notes.push(`t/${n} is ${a.status}: a finished ticket is not the work`); continue; }
    if (a.openChildren > 0) { notes.push(`t/${n} has ${a.openChildren} open child ticket(s): a parent is never the work`); skippedParents.push(n); continue; }
    if (a.kind !== 'agent' || a.id === 'human') { notes.push(`t/${n} is assigned to ${a.id === 'human' ? 'the human (never pinged)' : a.id}`); continue; }
    if (!known.has(a.id)) { notes.push(`t/${n}'s assignee is not a live collaborator`); continue; }
    // The reason names the ticket it routed by, where it was cited (branch name / PR title), and any parent skipped, so a wrong route is visible.
    const where = branchRefs.has(n) ? ' (in the branch name)' : titleRefs.has(n) ? ' (in the PR title)' : '';
    const skipped = skippedParents.length ? `; skipped as a parent: ${skippedParents.map((x) => `t/${x}`).join(', ')}` : '';
    return { to: a.id, why: (list.length > 1 ? `cites ${list.map((x) => `t/${x}`).join(', ')}: t/${n}${where} is the first with an assignee` : `cites t/${n}${where}`) + skipped, fallback: false };
  }
  return fall(notes.join('; '));
}

async function liveCollaborators(appRun) {
  const teams = await appRun('org-chart', 'collaborators', {});
  for (const t of teams.localTeams ?? []) {
    if (t.archived) continue;
    const r = await appRun('org-chart', 'collaborators', { localTeamId: t.id });
    const members = r.collaborators ?? [];
    if (members.some((c) => c.id === SENDER)) return new Set(members.filter((c) => !c.archived).map((c) => c.id));
  }
  throw new Error('the sender is in no local team');
}

const isCliEntry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isCliEntry) {
  const { o, bad } = parseArgs(process.argv.slice(2));
  if (bad.length) { console.error(`pr-doctor-sweep: ${bad.join('; ')}`); process.exitCode = 2; }
  else run(o).then((c) => { process.exitCode = c; }, (e) => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
}
