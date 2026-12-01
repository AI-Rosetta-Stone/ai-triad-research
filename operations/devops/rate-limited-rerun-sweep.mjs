#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/882 (t/788, TL-approved p/9#919): a guard that crashes RATE-LIMITED ('RATE-LIMITED, re-run after 12:42Z', 'API rate limit exceeded
// for installation') leaves its PR red until somebody re-runs it: #5692 sat red for 40 minutes on 2026-11-30 after its gates said so,
// and the same happened at 11:27Z and on 11-26 / 11-27. This sweep does the re-run itself, once, when it is safe.
//
// SHAPE (Security p/131#165, t/882#4): it runs as its OWN job (`rerun` in enqueue-sweep.yml) holding only contents: read, actions: write,
// pull-requests: read, checks: read, with NO App token and NO secrets, ONE token (GH_TOKEN = github.token, on the one step), a sparse checkout of
// main limited to this file and its one import, and no install. actions: write can also dispatch workflows (deploy-azure.yml on prod), cancel
// runs and delete runs, logs and caches, so this script can do exactly ONE of those: re-run the failed jobs of a run whose WORKFLOW FILE is on
// ALLOWED_WORKFLOWS (the guard workflows and codeql.yml, by path), and never calls any other actions endpoint (a test pins the endpoints it may use).
//
// Rules, in order (the cheapest first):
//   1. Headroom first: GET /rate_limit (free) on the token; the pool is the one the guards crash on, and every list/annotation read below
//      spends it, so below HEADROOM_FLOOR (core.remaining) it stops with ZERO further calls.
//   2. One light GraphQL query lists the open PRs with each head's check runs, the workflow run each belongs to, and its event. (A heavier
//      query that also asked for every check's annotations answered 502 Bad Gateway live, so the annotations of a FAILED check are read one
//      REST call at a time, only for a PR with no other disqualifier, and at most MAX_ANNOTATION_READS per sweep.)
//   3. A PR qualifies only if EVERY failed check at its head is a RATE-LIMITED crash: the failed check run's annotations match
//      RATE_LIMITED_RE, the SAME definition infra-rearm-sweep.mjs (t/867) classifies with, imported here, not copied. Any other failure (a
//      test, a policy verdict, a failed commit status, a check list too long to read whole) leaves the PR alone.
//   4. It re-runs exactly the failed jobs of the workflow runs behind those checks, only for pull_request / pull_request_target runs (a
//      merge_group run is not re-run: the queue entry is gone, infra-rearm re-arms it), only for a run whose REST `path` is on ALLOWED_WORKFLOWS,
//      only a COMPLETED run for the PR's CURRENT head with run_attempt 1 (this sweep's own re-run bumps the attempt, so each run is re-run once
//      per head with no ledger to write; a new head is a new run), not before the 're-run after HH:MMZ' the guard named, at most MAX_RERUNS runs
//      per sweep.
//   5. Every re-run is a ::warning:: WARN line naming the PR, the run, the workflow and the reset time. --dry-run only logs what it would do.
// COST per sweep, all on the GITHUB_TOKEN pool: 1 GET /rate_limit (free); if there is headroom, 1 GraphQL + 1 REST annotations call per failed check
// of a PR still in play (capped); then per CANDIDATE run 1 GET run + 1 POST re-run. t/941: plus the bucket gate's one workflow-runs list call on a
// workflow_run trigger (GATE_CALLS), added to the cost line.
//
// Usage: node rate-limited-rerun-sweep.mjs <owner/repo> [--dry-run] [--floor=N]

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RATE_LIMITED_RE } from './infra-rearm-sweep.mjs';

export const HEADROOM_FLOOR = 500;
export const MAX_RERUNS = 3;
export const MAX_ANNOTATION_READS = 30;
/** Security's allowlist (t/882#4): the ONLY workflow files this sweep may re-run, by repo-relative path (the run's REST `path` without its @ref). */
export const ALLOWED_WORKFLOWS = Object.freeze([
  '.github/workflows/tier-check.yml',
  '.github/workflows/t1-approval-guard.yml',
  '.github/workflows/consult-hold-guard.yml',
  '.github/workflows/joint-gv-guard.yml',
  '.github/workflows/foreign-commit-check.yml',
  '.github/workflows/cl-path-check.yml',
  '.github/workflows/stray-file-guard.yml',
  // Security p/131#167 (t/882#7): CodeQL Analysis is a REQUIRED check, so a stuck rate-limited crash blocks merges like a guard does. A re-run repeats the
  // run with codeql.yml's OWN permissions (security-events: write lives there, not in this job's token), so allowing it gives this job nothing. Same
  // rules as the guards: pull_request / pull_request_target only, every failed check at the head a RATE-LIMITED crash, once per run, max 3.
  // A CodeQL run that failed on FINDINGS (alerts, an analysis failure) is not a rate-limit crash and is never re-run (a test pins it).
  '.github/workflows/codeql.yml',
]);
/**
 * SO's condition (t/882#11): the `name:` of each ALLOWED_WORKFLOWS file, because the GraphQL result carries the workflow NAME, not its path. A PR with a failed
 * check from a workflow NOT named here is skipped before ANY annotation read (a red ci.yml job beside a rate-limited guard costs nothing). A test pins this
 * list to the files' own `name:` lines, so it cannot drift from ALLOWED_WORKFLOWS.
 */
export const ALLOWED_WORKFLOW_NAMES = Object.freeze(['tier-check', 't1-approval-guard', 'consult-hold-guard', 'joint-gv-guard', 'foreign-commit-check', 'cl-path-check', 'Stray File Guard', 'CodeQL SAST']);
/** The path of a run's workflow file from the REST run object ('.github/workflows/x.yml@refs/heads/main' -> '.github/workflows/x.yml'). */
export const workflowPathOf = (run) => String(run?.path ?? '').split('@')[0];

/**
 * PURE. t/941: the calls the interval gate step already made (it passes GATE_CALLS: 1 on a workflow_run trigger, 0 on a
 * schedule or dispatch run), so the cost line counts them. Anything that is not a small non-negative integer is 0.
 */
export function gateCalls(env = process.env) {
  const v = String(env.GATE_CALLS ?? '').trim();
  return /^[0-9]{1,3}$/.test(v) ? Number(v) : 0;
}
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
  // SO t/882#11: any failed check that comes from a workflow run NOT on the allowlist disqualifies the PR BEFORE a single annotation is read. (A failed check
  // that belongs to no workflow run, such as code scanning's own 'CodeQL Analysis' check, is judged by its annotations as before.)
  for (const n of ctx.nodes ?? []) {
    if (n.__typename !== 'CheckRun' || String(n.status) !== 'COMPLETED' || !FAILED.has(String(n.conclusion))) continue;
    const wf = n.checkSuite?.workflowRun?.workflow?.name;
    if (n.checkSuite?.workflowRun && !ALLOWED_WORKFLOW_NAMES.includes(wf)) {
      return { eligible: false, why: `${n.name} failed in workflow "${wf ?? 'unknown'}", which is not on the allowlist (no annotation was read)`, runs: [] };
    }
  }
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
 * The sweep. `io`: { rateLimitCore(), listPrs(), annotations(id), getRun(id), rerun(id) } (each may throw). Returns { actions, skipped, calls }.
 * Never throws on a single PR's failure.
 */
export async function sweep({ io, dryRun = false, floor = HEADROOM_FLOOR, now = Date.now(), log = console.log, maxReruns = MAX_RERUNS, maxAnnotationReads = MAX_ANNOTATION_READS }) {
  const out = { actions: [], skipped: [], calls: { graphql: 0, annotations: 0, rateLimit: 0, getRun: 0, rerun: 0 } };
  // 1. Headroom FIRST: the reads below spend the same pool.
  let core = null;
  try { out.calls.rateLimit++; core = io.rateLimitCore(); } catch (e) { core = null; }
  const room = headroom(core, floor);
  if (!room.ok) { log(`::warning::WARN: rate-limited-rerun: not looking at any PR: ${room.why}; the next sweep tries again.`); return out; }
  // 2. The open PRs.
  let prs;
  try { out.calls.graphql++; prs = io.listPrs(); } catch (e) {
    log(`::warning::WARN: rate-limited-rerun: could not list the open PRs (${String(e.message).split('\n')[0]}); nothing re-run.`);
    return out;
  }
  // 3. Who qualifies.
  const candidates = [];
  for (const pr of prs) {
    const v = classifyPr(pr, (n) => {
      if (out.calls.annotations >= maxAnnotationReads) throw new Error(`the per-sweep cap of ${maxAnnotationReads} annotation reads`);
      out.calls.annotations++;
      return io.annotations(n.databaseId);
    });
    if (!v.eligible) { out.skipped.push({ pr: pr.number, why: v.why }); continue; }
    if (v.notBefore !== null && now < v.notBefore) { out.skipped.push({ pr: pr.number, why: `its guard said re-run after ${new Date(v.notBefore).toISOString().slice(11, 16)}Z` }); continue; }
    candidates.push({ pr, v });
  }
  log(`rate-limited-rerun: ${room.why}; ${prs.length} open PR(s); ${candidates.length} with only RATE-LIMITED failures and past their reset${out.skipped.length ? `; ${out.skipped.length} left alone` : ''}.`);
  // 4. The re-runs.
  let done = 0;
  for (const { pr, v } of candidates) {
    for (const run of v.runs) {
      if (done >= maxReruns) { out.skipped.push({ pr: pr.number, run: run.id, why: `the per-sweep cap of ${maxReruns} re-runs` }); continue; }
      let meta;
      try { out.calls.getRun++; meta = io.getRun(run.id); } catch (e) { out.skipped.push({ pr: pr.number, run: run.id, why: 'run unreadable' }); continue; }
      const wf = workflowPathOf(meta);
      if (!ALLOWED_WORKFLOWS.includes(wf)) { out.skipped.push({ pr: pr.number, run: run.id, why: `workflow ${wf || '(unknown)'} is not on the allowlist` }); continue; }
      if (!RERUNNABLE_EVENTS.has(String(meta.event).toLowerCase())) { out.skipped.push({ pr: pr.number, run: run.id, why: `event ${meta.event} is not re-runnable` }); continue; }
      if (meta.status !== 'completed') { out.skipped.push({ pr: pr.number, run: run.id, why: 'run still in progress' }); continue; }
      if (meta.run_attempt !== 1) { out.skipped.push({ pr: pr.number, run: run.id, why: `already re-run (attempt ${meta.run_attempt}): once per run` }); continue; }
      if (meta.head_sha && pr.headRefOid && meta.head_sha !== pr.headRefOid) { out.skipped.push({ pr: pr.number, run: run.id, why: 'run is for an older head' }); continue; }
      const resetAt = v.notBefore ? `${new Date(v.notBefore).toISOString().slice(11, 16)}Z` : 'unspecified';
      const tag = `#${pr.number} run ${run.id} (${wf}, ${meta.event}), the guard's named reset ${resetAt}`;
      if (dryRun) { log(`::warning::WARN: rate-limited-rerun: WOULD re-run the failed jobs of ${tag}`); out.actions.push({ pr: pr.number, run: run.id, done: false }); done++; continue; }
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
// ONE token (GH_TOKEN, the job's github.token). The ONLY actions endpoints this file uses are listed here; a test pins that.
const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });

function main() {
  const argv = process.argv.slice(2);
  const repo = argv[0];
  if (!repo || !repo.includes('/')) throw new Error('usage: rate-limited-rerun-sweep.mjs <owner/repo> [--dry-run] [--floor=N]');
  const [owner, name] = repo.split('/');
  const floorArg = argv.find((a) => a.startsWith('--floor='));
  const floor = floorArg ? Number(floorArg.slice('--floor='.length)) : HEADROOM_FLOOR;
  if (!Number.isInteger(floor) || floor < 0) throw new Error('--floor must be a non-negative integer');
  const io = {
    rateLimitCore: () => JSON.parse(gh(['api', 'rate_limit'])).resources.core,
    listPrs: () => JSON.parse(gh(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `o=${owner}`, '-f', `n=${name}`])).data.repository.pullRequests.nodes,
    annotations: (id) => JSON.parse(gh(['api', `repos/${repo}/check-runs/${id}/annotations?per_page=50`])).map((a) => String(a.message ?? '')),
    getRun: (id) => JSON.parse(gh(['api', `repos/${repo}/actions/runs/${id}`])),
    rerun: (id) => gh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`]),
  };
  return sweep({ io, dryRun: argv.includes('--dry-run'), floor }).then((r) => {
    console.log(`rate-limited-rerun: cost this sweep (GITHUB_TOKEN pool): ${r.calls.rateLimit} rate_limit (free), ${r.calls.graphql} GraphQL + ${r.calls.annotations} annotations, ${r.calls.getRun} GET run + ${r.calls.rerun} POST re-run + ${gateCalls()} workflow-runs list (bucket gate, t/941); ${r.actions.length} action(s).`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  Promise.resolve().then(main).catch((e) => { console.log(`::error::rate-limited-rerun: ${e.message}`); process.exit(1); });
}
