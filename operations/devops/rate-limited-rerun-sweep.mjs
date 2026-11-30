#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/882 (t/788, TL-approved p/9#919): a guard that crashes RATE-LIMITED ('RATE-LIMITED, re-run after 12:42Z', 'API rate limit exceeded
// for installation') leaves its PR red until somebody re-runs it: #5692 sat red for 40 minutes on 2026-11-30 after its gates said so,
// and the same happened at 11:27Z and on 11-26 / 11-27. This sweep does the re-run itself, once, when it is safe:
//   - It lists the open PRs once (ONE light GraphQL query on the App token, so it spends the App's pool, not the Actions pool the guards
//     crash on) with each head's check runs, the workflow run each belongs to, and its event. A heavier query that also asked for every
//     check's annotations answered 502 Bad Gateway live, so the annotations of a FAILED check are read one REST call at a time, only
//     for a PR that has no other disqualifier.
//   - A PR qualifies only if EVERY failed check at its head is a RATE-LIMITED crash: the failed check run's annotations match
//     RATE_LIMITED_RE, the SAME definition infra-rearm-sweep.mjs (t/867) classifies with, imported here, not copied. Any other
//     failure (a test, a policy verdict, a failed commit status, a check list too long to read whole) leaves the PR alone.
//   - It re-runs exactly the failed jobs of the workflow runs behind those checks (`gh run rerun --failed`), only for pull_request and
//     pull_request_target runs (a merge_group run is not re-run: the queue entry is already gone, infra-rearm re-arms it), only for a
//     COMPLETED run whose run_attempt is 1 (this sweep's own re-run bumps the attempt, so each run is re-run at most once per head, with
//     no ledger to write; a new head is a new run), and at most MAX_RERUNS runs per sweep.
//   - It re-runs only when the pool has headroom: the token that makes the re-run reports core.remaining >= HEADROOM_FLOOR
//     (GET /rate_limit does not count against the limit), and the reset time the guard named ('re-run after HH:MMZ') has passed.
//     Re-running into a nearly empty pool would only start the next exhaustion.
//   - Every re-run is logged as a ::warning:: WARN line naming the PR, the run, the workflow and the reset time.
// Two tokens: GH_TOKEN (the sweep's App token) reads the PR list; RERUN_GH_TOKEN (GITHUB_TOKEN, with actions: write on the sweep job)
// reads the headroom and makes the re-run. With no RERUN_GH_TOKEN it lists and logs what it would do (never re-runs).
// COST per sweep: 1 GraphQL + 1 REST annotations call per failed check of a PR still in play (App pool), 1 GET /rate_limit (free); then per
// CANDIDATE run only: 1 GET run + 1 POST re-run (Actions pool).
//
// Usage: node rate-limited-rerun-sweep.mjs <owner/repo> [--dry-run] [--floor=N]

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RATE_LIMITED_RE } from './infra-rearm-sweep.mjs';

export const HEADROOM_FLOOR = 500;
export const MAX_RERUNS = 3;
const RERUNNABLE_EVENTS = new Set(['pull_request', 'pull_request_target']);
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'STALE']);   // CANCELLED, SKIPPED, NEUTRAL are not failures
const BAD_STATUS = new Set(['FAILURE', 'ERROR']);

/** PURE. 'HH:MMZ' named by a guard ('re-run after 12:42Z') as the first such time after `after` (ms), or null. */
export function reRunAfter(messages, after) {
  let latest = null;
  for (const m of messages ?? []) {
    const hit = /re-run after (\d{2}):(\d{2})Z/i.exec(String(m));
    if (!hit) continue;
    const base = new Date(after);
    let t = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), Number(hit[1]), Number(hit[2]), 0);
    if (t < after) t += 24 * 3600 * 1000;   // the next occurrence after the crash (a crash at 23:50 naming 00:10)
    if (latest === null || t > latest) latest = t;
  }
  return latest;
}

/**
 * PURE. The verdict for one PR from its head's check contexts (the GraphQL nodes). Returns
 * { eligible, why, runs: [{ id, workflow, event }], notBefore } where `runs` are the distinct workflow runs to re-run.
 */
export function classifyPr(pr, annotationsOf = (n) => (n.annotations?.nodes ?? []).map((a) => String(a.message ?? ''))) {
  const head = pr.commits?.nodes?.[0]?.commit;
  const ctx = head?.statusCheckRollup?.contexts;
  if (pr.isDraft) return { eligible: false, why: 'draft', runs: [] };
  if (!ctx) return { eligible: false, why: 'no checks at the head', runs: [] };
  if (ctx.pageInfo?.hasNextPage) return { eligible: false, why: 'more than 100 checks: cannot judge every failure', runs: [] };
  const runs = new Map();
  let failed = 0;
  let rateLimited = 0;
  let notBefore = null;
  for (const n of ctx.nodes ?? []) {
    if (n.__typename === 'StatusContext') {
      if (BAD_STATUS.has(String(n.state))) return { eligible: false, why: `commit status ${n.context} is ${n.state}`, runs: [] };
      continue;
    }
    if (n.__typename !== 'CheckRun') continue;
    if (String(n.status) !== 'COMPLETED') continue;   // still running: judged when it ends
    if (!FAILED.has(String(n.conclusion))) continue;
    failed++;
    let messages;
    try { messages = annotationsOf(n); } catch (e) { return { eligible: false, why: `the annotations of ${n.name} could not be read (${String(e.message).split('\n')[0].slice(0, 80)})`, runs: [] }; }
    if (!messages.some((m) => RATE_LIMITED_RE.test(m))) return { eligible: false, why: `${n.name} failed for a reason that is not a rate limit`, runs: [] };
    rateLimited++;
    const after = reRunAfter(messages, Date.parse(n.completedAt));
    if (after !== null && (notBefore === null || after > notBefore)) notBefore = after;
    const run = n.checkSuite?.workflowRun;
    if (run?.databaseId) runs.set(run.databaseId, { id: run.databaseId, workflow: run.workflow?.name ?? '?', event: run.event });
  }
  if (!failed) return { eligible: false, why: 'no failed check', runs: [] };
  const rerunnable = [...runs.values()].filter((r) => RERUNNABLE_EVENTS.has(String(r.event).toLowerCase()));
  if (!rerunnable.length) return { eligible: false, why: 'the rate-limited checks belong to no re-runnable pull_request run', runs: [] };
  return { eligible: true, why: `${rateLimited} failed check(s), all RATE-LIMITED`, runs: rerunnable, notBefore };
}

/** PURE. Whether the pool lets us re-run now: { ok, why }. `rl` is the rate_limit response body's resources.core. */
export function headroom(core, floor = HEADROOM_FLOOR) {
  if (!core || !Number.isInteger(core.remaining) || !Number.isInteger(core.reset)) return { ok: false, why: 'rate_limit unreadable' };
  if (core.remaining < floor) return { ok: false, why: `core remaining ${core.remaining} is below the headroom floor ${floor} (resets ${new Date(core.reset * 1000).toISOString().slice(11, 19)}Z)` };
  return { ok: true, why: `core remaining ${core.remaining} >= ${floor}` };
}

const QUERY = `query($o:String!,$n:String!){repository(owner:$o,name:$n){pullRequests(states:OPEN,first:100){nodes{number isDraft headRefOid
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{__typename
    ... on CheckRun{databaseId name status conclusion completedAt checkSuite{workflowRun{databaseId event workflow{name}}}}
    ... on StatusContext{context state}}}}}}}}}}}`;

/**
 * The sweep. `io`: { listPrs(), rateLimitCore(), getRun(id), rerun(id) } (each may throw). Returns { actions, skipped, calls }.
 * Never re-runs without `canRerun`; never throws on a single PR's failure.
 */
export async function sweep({ io, dryRun = false, canRerun = true, floor = HEADROOM_FLOOR, now = Date.now(), log = console.log, maxReruns = MAX_RERUNS }) {
  const out = { actions: [], skipped: [], calls: { graphql: 0, annotations: 0, rateLimit: 0, getRun: 0, rerun: 0 } };
  let prs;
  try { out.calls.graphql++; prs = io.listPrs(); } catch (e) {
    log(`::warning::WARN: rate-limited-rerun: could not list the open PRs (${String(e.message).split('\n')[0]}); nothing re-run.`);
    return out;
  }
  const candidates = [];
  for (const pr of prs) {
    const v = classifyPr(pr, (n) => { out.calls.annotations++; return io.annotations(n.databaseId); });
    if (!v.eligible) { out.skipped.push({ pr: pr.number, why: v.why }); continue; }
    if (v.notBefore !== null && now < v.notBefore) { out.skipped.push({ pr: pr.number, why: `its guard said re-run after ${new Date(v.notBefore).toISOString().slice(11, 16)}Z` }); continue; }
    candidates.push({ pr, v });
  }
  log(`rate-limited-rerun: ${prs.length} open PR(s); ${candidates.length} with only RATE-LIMITED failures and past their reset${out.skipped.length ? `; ${out.skipped.length} left alone` : ''}.`);
  if (!candidates.length) return out;
  let core = null;
  try { out.calls.rateLimit++; core = io.rateLimitCore(); } catch (e) { core = null; }
  const room = headroom(core, floor);
  if (!room.ok) { log(`::warning::WARN: rate-limited-rerun: not re-running ${candidates.length} PR(s): ${room.why}; the next sweep tries again.`); out.skipped.push(...candidates.map((c) => ({ pr: c.pr.number, why: room.why }))); return out; }
  let done = 0;
  for (const { pr, v } of candidates) {
    for (const run of v.runs) {
      if (done >= maxReruns) { out.skipped.push({ pr: pr.number, run: run.id, why: `the per-sweep cap of ${maxReruns} re-runs` }); continue; }
      let meta;
      try { out.calls.getRun++; meta = io.getRun(run.id); } catch (e) { out.skipped.push({ pr: pr.number, run: run.id, why: 'run unreadable' }); continue; }
      if (meta.status !== 'completed') { out.skipped.push({ pr: pr.number, run: run.id, why: 'run still in progress' }); continue; }
      if (meta.run_attempt !== 1) { out.skipped.push({ pr: pr.number, run: run.id, why: `already re-run (attempt ${meta.run_attempt}): once per run` }); continue; }
      if (meta.head_sha && pr.headRefOid && meta.head_sha !== pr.headRefOid) { out.skipped.push({ pr: pr.number, run: run.id, why: 'run is for an older head' }); continue; }
      const resetAt = v.notBefore ? `${new Date(v.notBefore).toISOString().slice(11, 16)}Z` : 'unspecified';
      const tag = `#${pr.number} run ${run.id} (${run.workflow}, ${run.event}), the guard's named reset ${resetAt}`;
      if (dryRun || !canRerun) { log(`::warning::WARN: rate-limited-rerun: WOULD re-run the failed jobs of ${tag}${canRerun ? '' : ' (no RERUN_GH_TOKEN: never re-runs)'}`); out.actions.push({ pr: pr.number, run: run.id, done: false }); done++; continue; }
      try {
        out.calls.rerun++; io.rerun(run.id);
        log(`::warning::WARN: rate-limited-rerun: re-ran the failed jobs of ${tag} after a RATE-LIMITED crash (${room.why}).`);
        out.actions.push({ pr: pr.number, run: run.id, done: true });
        done++;
      } catch (e) {
        log(`::warning::WARN: rate-limited-rerun: could not re-run ${tag}: ${String(e.message).split('\n')[0]}`);
        out.skipped.push({ pr: pr.number, run: run.id, why: 're-run call failed' });
      }
    }
  }
  return out;
}

// ── I/O ──────────────────────────────────────────────────────────────
const ghWith = (tokenEnv) => (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GH_TOKEN: process.env[tokenEnv] } });

function main() {
  const argv = process.argv.slice(2);
  const repo = argv[0];
  if (!repo || !repo.includes('/')) throw new Error('usage: rate-limited-rerun-sweep.mjs <owner/repo> [--dry-run] [--floor=N]');
  const [owner, name] = repo.split('/');
  const floorArg = argv.find((a) => a.startsWith('--floor='));
  const floor = floorArg ? Number(floorArg.slice('--floor='.length)) : HEADROOM_FLOOR;
  if (!Number.isInteger(floor) || floor < 0) throw new Error('--floor must be a non-negative integer');
  const canRerun = Boolean(process.env.RERUN_GH_TOKEN);
  const app = ghWith('GH_TOKEN');
  const rerunGh = canRerun ? ghWith('RERUN_GH_TOKEN') : app;
  const io = {
    listPrs: () => JSON.parse(app(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `o=${owner}`, '-f', `n=${name}`])).data.repository.pullRequests.nodes,
    annotations: (id) => JSON.parse(app(['api', `repos/${repo}/check-runs/${id}/annotations?per_page=50`])).map((a) => String(a.message ?? '')),
    rateLimitCore: () => JSON.parse(rerunGh(['api', 'rate_limit'])).resources.core,
    getRun: (id) => JSON.parse(rerunGh(['api', `repos/${repo}/actions/runs/${id}`])),
    rerun: (id) => rerunGh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`]),
  };
  return sweep({ io, dryRun: argv.includes('--dry-run'), canRerun, floor }).then((r) => {
    console.log(`rate-limited-rerun: cost this sweep: ${r.calls.graphql} GraphQL + ${r.calls.annotations} annotations (App pool), ${r.calls.rateLimit} rate_limit (free), ${r.calls.getRun} GET run + ${r.calls.rerun} POST re-run (Actions pool); ${r.actions.length} action(s).`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  Promise.resolve().then(main).catch((e) => { console.log(`::error::rate-limited-rerun: ${e.message}`); process.exit(1); });
}
