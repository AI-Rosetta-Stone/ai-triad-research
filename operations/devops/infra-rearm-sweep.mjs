#!/usr/bin/env node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/387 (t/385 cause 3): an infra failure in a merge-group run ejects the PR at the head of the
// queue and DISARMS it, and nothing re-armed it (9 approved green PRs sat unarmed on 2026-11-11
// until the TL re-armed them by hand). This sweep re-arms a PR ejected by an INFRA failure, and
// only then:
//   - candidates: open, non-draft PRs that are neither queued nor armed, removed from the merge
//     queue in the last 24h for a reason other than `merged` / `manual`;
//   - classification (classifyEjection): INFRA only if EVERY failed job of the PR's latest
//     merge_group CI run before the removal is infra by its step (setup/install/checkout/cache
//     failed WITH an infra signature in its log or annotations), its conclusion (cancelled / timed
//     out: runner loss, or a batch cancelled because another entry failed) or its annotations
//     (rate limit incl. the agreed `INFRA rate-limit:` line, DNS, network, runner shutdown). Anything else, or anything unreadable, is NOT infra: never
//     re-arm on doubt;
//   - re-arm through enqueue-pr.mjs, which enforces the tier guard, approvals at the head and
//     drafts, so this can never arm what a human couldn't; at most MAX_PER_HEAD times per head,
//     counted by a PR comment marker;
//   - not infra: one PR comment per head naming the failing job/step (owners see it in my-prs.mjs).
// Runs as a step of enqueue-sweep.yml on the App token (a GITHUB_TOKEN enqueue would not trigger
// merge_group CI). GitHub cost: 1 GraphQL query (all open PRs), 1 REST listing of recent
// merge_group CI runs, then per CANDIDATE 1 jobs call + up to MAX_ANNOTATION_CALLS annotation calls.
//
// t/1149 (TL, area-train window): this sweep deliberately does NOT apply the pre-close window of train-window.mjs. It never starts a landing: it re-arms a PR
// that was already enqueued, inside its window or by a person's pinned enqueue-pr, and that an infra failure knocked out of the queue. Holding such a PR
// to the next window would strand an approved, green train for up to 12 hours for a failure that was not its fault. Who enqueues what, and under which
// window, is the route table in docs/pr-landing.md ("Who enqueues an area train").
//
// t/867 (live case #5656, 2026-11-27): the first version looked only at ci.yml's merge_group run, but #5656 was ejected because REQUIRED GUARD
// workflows failed with 'RATE-LIMITED, re-run after 20:10Z' / 'API rate limit exceeded for installation' and there was no CI run to read, so it
// commented 'not infra: merge_group run unreadable' and did not re-arm. Now the sweep reads the FAILED runs of EVERY workflow on the ejecting
// merge-group head (the head_branch gh-readonly-queue/<base>/pr-N-<sha>), classifies every failed job of all of them (a guard's own
// RATE-LIMITED line is infra), and says 'could not read: rate-limited, retry after <reset>' when the READ itself is rate-limited, instead of
// 'not infra': that case posts a one-per-ejection notice WITHOUT the settling marker, so the next sweep retries. A required check that is not
// infra, an unreadable run (not a rate limit), and a real test failure still never re-arm. Cost per NEW ejection: 1 listing of recent
// merge_group runs across all workflows (shared, up to 5 pages), then 1 jobs call per FAILED run of that head plus the capped annotation calls.
//
// Usage: node infra-rearm-sweep.mjs <owner/repo> [--dry-run] [--replay-since <ISO>]
//   --replay-since: evaluate every removal since <ISO> regardless of the PR's current armed state
//   and print decisions only (implies --dry-run). Evidence mode for t/387.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { skippedByDequeue } from './live-pr-state.mjs';

export const MAX_PER_HEAD = 2;
export const WINDOW_MS = 24 * 3600 * 1000;
export const MAX_ANNOTATION_CALLS = 6;
const NOT_ACTIONABLE = new Set(['merged', 'manual']);
const FAILED = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure']);
// Aggregate gates fail BECAUSE another job failed; they carry no cause of their own, so they are
// left out of the classification (their constituents decide).
export const AGGREGATE_JOBS = new Set(['ci-gate']);
// A setup/install step, by an ANCHORED name. Its failure is NOT infra on its own (a real
// ERR_PNPM_OUTDATED_LOCKFILE or a missing Python version fails here too, Quality #5113): it only
// tells the sweep to read that job's log for a NETWORK_RE or PLATFORM_RE match.
export const SETUP_STEP_RE = /^(set up job|run actions\/checkout@\S+|checkout\b|install\b|setup\b|set up\b|restore\b|cache\b|(sudo )?(apt|apt-get|pnpm|npm|pip|pip3|corepack)\b)/i;
// PLATFORM: the platform itself failed (quota, runner). Infra wherever it appears, including a
// guard's annotation. NETWORK: only infra in a failed SETUP step; in a test step the same text is
// usually the test's own failure (vitest annotations: `connect ETIMEDOUT`, `Failed to fetch`, an
// e2e `ECONNREFUSED 127.0.0.1:3000` from a crashed server, a check printing 503; Quality #5113).
// t/882: the RATE-LIMITED subset, ONE definition. PLATFORM_RE (below) is built from it, and rate-limited-rerun-sweep.mjs imports it, so the two
// sweeps can never disagree about what a rate-limit crash looks like.
export const RATE_LIMITED_RE = /INFRA rate-limit:|RATE-LIMITED, re-run|API rate limit (already )?exceeded|secondary rate limit|abuse detection/i;
export const PLATFORM_RE = new RegExp(`${RATE_LIMITED_RE.source}|lost communication with the server|runner has received a shutdown signal|No space left on device|The hosted runner encountered an error`, 'i');
export const NETWORK_RE = /Temporary failure resolving|Temporary failure in name resolution|Could not resolve host|getaddrinfo (ENOTFOUND|EAI_AGAIN)|\bEAI_AGAIN\b|\bETIMEDOUT\b|\bECONNRESET\b|\bECONNREFUSED\b|503 Service Unavailable|HTTP 503\b|status code 503\b|Failed to fetch|Connection timed out|TLS handshake timeout/i;
// 1b: the log evidence is the failing step's last lines before its first `##[error]`, minus lines
// that announce a retry: a retried ECONNRESET followed by a real ETARGET is the ETARGET's failure.
export const LOG_CONTEXT_LINES = 25;
export function failingStepContext(log) {
  const lines = String(log ?? '').split(/\r?\n/);
  const err = lines.findIndex((l) => l.includes('##[error]'));
  const end = err >= 0 ? err : lines.length;
  return lines.slice(Math.max(0, end - LOG_CONTEXT_LINES), end + 1).filter((l) => !/\bretry(ing)?\b|will retry|retrying in/i.test(l)).join('\n');
}
// t/867, read on #5656's real runs (46059831630 and siblings): the merge-group guards (t1-approval-guard, consult-hold-guard, joint-gv-guard)
// failed with `get-merge-group-prs: EJECTED -- ... mergeQueue entries for main is EMPTY, so this batch's entry was removed from the queue`. That is
// a CONSEQUENCE of the ejection (the entry was already gone when they ran), not its cause, so it is left out of the classification like the
// aggregate gate; the cause is the other failed job (there: CodeQL Analysis, 'API rate limit exceeded for installation'). If only such
// consequence failures remain, nothing explains the ejection, which is NOT infra (never re-arm on doubt).
export const EJECTION_CONSEQUENCE_RE = /get-merge-group-prs: EJECTED\b/;
const isEjectionConsequence = (j) => (j.annotations ?? []).some((a) => EJECTION_CONSEQUENCE_RE.test(String(a.message ?? '')));
export const MARKER_RE = /<!-- infra-rearm head=([0-9a-f]{40}) n=(\d+) -->/g;
export const NOTICE_RE = /<!-- infra-rearm-notinfra head=([0-9a-f]{40}) at=(\d+) -->/;
export const CAP_RE = /<!-- infra-rearm-cap head=([0-9a-f]{40}) -->/;
export const RATELIMIT_NOTICE_RE = /<!-- infra-rearm-ratelimited head=([0-9a-f]{40}) at=(\d+) -->/;
/** PURE. True for a GitHub rate-limit error from gh (the message or stderr names it). */
export function isRateLimitError(err) {
  return /rate limit|RATE-LIMITED|secondary rate|HTTP 429|abuse detection/i.test(`${err?.message ?? ''} ${err?.stderr ?? ''}`);
}

/**
 * PURE. `jobs`: [{ name, conclusion, steps: [{ name, conclusion }], annotations: [{ message }] | null }].
 * Returns { infra, reason, detail: [per failed job] }. annotations === null means "not read".
 */
export function classifyEjection({ jobs }) {
  if (!Array.isArray(jobs)) return { infra: false, reason: 'merge_group run unreadable', detail: [] };
  const failedAll = jobs.filter((j) => FAILED.has(String(j.conclusion)) && !AGGREGATE_JOBS.has(j.name));
  const consequences = failedAll.filter(isEjectionConsequence);
  const failed = failedAll.filter((j) => !consequences.includes(j));
  if (!failed.length && consequences.length) {
    return { infra: false, reason: 'only ejection-consequence failures (the guards saw the queue entry already removed); the cause is not among the failed jobs',
      detail: consequences.map((j) => ({ job: j.name, step: null, infra: false, why: 'saw the queue entry already removed (a consequence, not the cause)' })) };
  }
  if (!failed.length) return { infra: false, reason: 'no failed job in the merge_group run (another check ejected it)', detail: [] };
  const detail = failed.map((j) => {
    const step = (j.steps ?? []).find((s) => FAILED.has(String(s.conclusion)));
    const setup = !!step && SETUP_STEP_RE.test(step.name);
    const msgs = (j.annotations ?? []).map((a) => String(a.message ?? ''));
    const ann = msgs.find((m) => PLATFORM_RE.test(m)) ?? (setup ? msgs.find((m) => NETWORK_RE.test(m)) : undefined);
    const ctx = typeof j.log === 'string' ? failingStepContext(j.log) : '';
    const logHit = ctx ? ((ctx.match(PLATFORM_RE) ?? ctx.match(NETWORK_RE)) ?? [])[0] : null;
    let why = null;
    if (ann) why = `annotation: ${ann.slice(0, 120)}`;
    else if (j.conclusion === 'cancelled' || j.conclusion === 'timed_out' || j.conclusion === 'startup_failure') why = `job ${j.conclusion}`;
    else if (setup && logHit) why = `setup step "${step.name}" failed with "${logHit}" in its log`;
    const notWhy = setup ? `setup step "${step.name}" failed without an infra signature (a real install/config failure)` : `test/check failure in step: ${step?.name ?? '(unknown step)'}`;
    return { job: j.name, step: step?.name ?? null, infra: !!why, why: why ?? notWhy };
  });
  const infra = detail.every((d) => d.infra);
  return { infra, reason: infra ? 'every failed job is infra' : 'a real failure', detail };
}

/**
 * t/905. #5619 (11-30) was added to the queue 22:12:50Z, got NO merge_group run on any workflow for its entry, and was removed 23:13:49Z
 * (checks_timed_out, check_response_timeout_minutes 60) during the Actions token's quota outage. A missing run is not a failed check: the
 * old path called it 'not infra: no failed job in the merge_group run'. Now it is `infra:no-checks-reported`, re-armed ONCE per head;
 * a second such ejection on the same head is commented (and the owner pinged via the stuck-PR alert) instead of re-armed again.
 */
export const NOCHECKS_MARKER_RE = /<!-- infra-rearm-nochecks head=([0-9a-f]{40}) -->/g;
export const NOCHECKS_CAP_RE = /<!-- infra-rearm-nochecks-cap head=([0-9a-f]{40}) -->/;

/** PURE. The latest AddedToMergeQueueEvent at or before `at` (epoch ms), or null when the timeline doesn't show one. */
export function addedBefore(pr, at) {
  const adds = (pr.timelineItems?.nodes ?? []).filter((e) => e.__typename === 'AddedToMergeQueueEvent' && e.createdAt && Date.parse(e.createdAt) <= at);
  return adds.length ? Math.max(...adds.map((e) => Date.parse(e.createdAt))) : null;
}

/**
 * PURE. True only when we KNOW no merge_group run (any workflow, any status) was created for PR #n's entry between its add and its
 * removal: the add time is known and the run list was read in full (not cut off by the page cap). Anything uncertain -> false, so the
 * existing classification applies. `listedFrom` (epoch ms): where the run list starts; an add before it is uncertain too.
 */
export function noChecksReported({ runs, n, addedAt, at, runsComplete, listedFrom = null }) {
  if (addedAt == null || !runsComplete || !Array.isArray(runs)) return false;
  if (listedFrom != null && addedAt < listedFrom) return false; // the run list starts after the add: a run could exist unlisted
  const re = new RegExp(`/pr-${n}-[0-9a-f]{40}$`);
  return !runs.some((r) => re.test(String(r.head_branch)) && Date.parse(r.created_at) >= addedAt && Date.parse(r.created_at) <= at);
}

/** PURE. For a no-checks ejection on `head`: 'rearm' (first), 'escalate' (already re-armed once for no checks), 'skip' (already escalated). */
export function noChecksAction(comments, head) {
  const bodies = (comments ?? []).map((c) => String(c.body ?? ''));
  if (bodies.some((b) => b.match(NOCHECKS_CAP_RE)?.[1] === head)) return 'skip';
  if (bodies.some((b) => [...b.matchAll(NOCHECKS_MARKER_RE)].some((m) => m[1] === head))) return 'escalate';
  return 'rearm';
}

/** PURE. Re-arms already made for `headSha`, from the PR's comment markers. */
export function rearmCount(comments, headSha) {
  let n = 0;
  for (const c of comments ?? []) for (const m of String(c.body ?? '').matchAll(MARKER_RE)) if (m[1] === headSha) n = Math.max(n, Number(m[2]));
  return n;
}

/**
 * PURE (t/387, Quality #5113 p/119#42 items 2-3). Decides from the PR's own comments, BEFORE any
 * API call, whether this ejection still needs work:
 *   { skip: true }  a NOT-INFRA notice for this head AND this ejection, or a CAP notice for this head;
 *   { action: 'cap' } the head is already re-armed MAX_PER_HEAD times: post the CAP notice once,
 *                     no classification needed;
 *   { }             classify it.
 */
export function settledBy(comments, head, ejectedAt) {
  const bodies = (comments ?? []).map((c) => String(c.body ?? ''));
  if (bodies.some((b) => { const m = b.match(NOTICE_RE); return m && m[1] === head && Number(m[2]) === ejectedAt; })) return { skip: true, reason: 'NOT-INFRA notice already posted for this ejection' };
  if (bodies.some((b) => b.match(CAP_RE)?.[1] === head)) return { skip: true, reason: 'CAP notice already posted for this head' };
  if (rearmCount(comments, head) >= MAX_PER_HEAD) return { action: 'cap' };
  return {};
}

/** PURE. The latest qualifying removal of a PR within the window, or null. */
export function lastEjection(pr, now, since = null) {
  const removals = (pr.timelineItems?.nodes ?? []).filter((e) => e.__typename === 'RemovedFromMergeQueueEvent');
  const last = removals.at(-1);
  if (!last) return null;
  const at = Date.parse(last.createdAt);
  if (since ? at < Date.parse(since) : now - at > WINDOW_MS) return null;
  if (NOT_ACTIONABLE.has(String(last.reason).toLowerCase())) return null;
  return { at, reason: String(last.reason).toLowerCase() };
}

/** PURE. Replay: every qualifying removal of a PR since `since` (a merged PR's earlier infra ejections). */
export function ejectionsSince(pr, since) {
  return (pr.timelineItems?.nodes ?? [])
    .filter((e) => e.__typename === 'RemovedFromMergeQueueEvent' && Date.parse(e.createdAt) >= Date.parse(since) && !NOT_ACTIONABLE.has(String(e.reason).toLowerCase()))
    .map((e) => ({ at: Date.parse(e.createdAt), reason: String(e.reason).toLowerCase() }));
}

/** PURE. The merge_group CI run that ejected PR #n: the latest completed one created before `at`. */
export function ejectingRun(runs, n, at) {
  return runs
    .filter((r) => new RegExp(`/pr-${n}-[0-9a-f]{40}$`).test(r.head_branch) && Date.parse(r.created_at) <= at && r.status === 'completed')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0] ?? null;
}

/**
 * PURE (t/867). The merge_group runs, of EVERY workflow and ANY status, on the merge-group head that ejected PR #n: the head_branch
 * (gh-readonly-queue/<base>/pr-N-<sha>) of the latest run created before `at`, then all runs on that same branch. Runs still in progress are
 * included on purpose: on #5656 the sweep ran 16 s after the ejection, when CodeQL had already failed on the rate limit (the cause) but ci.yml was
 * still running until 20:01:50Z, so a completed-only list found nothing to read.
 */
export function ejectingRuns(runs, n, at) {
  const re = new RegExp(`/pr-${n}-[0-9a-f]{40}$`);
  const mine = runs.filter((r) => re.test(r.head_branch) && Date.parse(r.created_at) <= at);
  const latest = mine.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  return latest ? mine.filter((r) => r.head_branch === latest.head_branch) : [];
}

/**
 * Reads and classifies one ejection from every failed run on its merge-group head. `io`: { jobs(runId), annotations(jobId), log(jobId) } (each may
 * throw). Returns { kind: 'infra' | 'notinfra' | 'deferred', verdict, failedRuns, rateLimited }. 'deferred' = a READ was rate-limited and the
 * verdict is not already infra: the caller must say so and retry next sweep, not settle the ejection as not-infra.
 */
export function evaluateEjection({ ciRuns, headRuns, io, warn = () => {} }) {
  // A run that already failed, or one still running (its jobs may already carry a failed job, which is read the same way).
  const failedRuns = headRuns.filter((r) => FAILED.has(String(r.conclusion)) || r.status !== 'completed');
  const jobs = [];
  let unreadable = false;
  let rateLimited = false;
  let annCalls = 0;
  if (!headRuns.length && !ciRuns.length) unreadable = true;
  for (const run of failedRuns) {
    let rj = null;
    // One retry: a single transient read failure should not cost a PR its re-arm (it still fails safe to NOT INFRA, with a WARN).
    for (let attempt = 1; attempt <= 2 && !rj; attempt++) {
      try { rj = io.jobs(run.id); } catch (e) {
        if (isRateLimitError(e)) { rateLimited = true; break; }
        warn(`::warning::infra-rearm: reading jobs of run ${run.id} failed (attempt ${attempt}/2): ${String(e.message).split('\n')[0]}`);
      }
    }
    if (!rj) { unreadable = true; continue; }
    for (const j of rj) {
      if (!FAILED.has(String(j.conclusion))) { jobs.push(j); continue; }
      if (annCalls >= MAX_ANNOTATION_CALLS) { j.annotations = null; jobs.push(j); continue; }
      try { j.annotations = io.annotations(j.id); annCalls++; } catch (e) { j.annotations = null; if (isRateLimitError(e)) rateLimited = true; }
      const failedStep = (j.steps ?? []).find((s) => FAILED.has(String(s.conclusion)));
      if (failedStep && SETUP_STEP_RE.test(failedStep.name) && annCalls < MAX_ANNOTATION_CALLS) {
        try { j.log = String(io.log(j.id)).slice(-65536); annCalls++; } catch (e) { j.log = null; if (isRateLimitError(e)) rateLimited = true; }
      }
      jobs.push(j);
    }
  }
  const verdict = unreadable ? classifyEjection({ jobs: null }) : classifyEjection({ jobs });
  if (verdict.infra) return { kind: 'infra', verdict, failedRuns, rateLimited };
  if (rateLimited) return { kind: 'deferred', verdict, failedRuns, rateLimited };
  return { kind: 'notinfra', verdict, failedRuns, rateLimited };
}

// ── I/O ───────────────────────────────────────────────────────────────────────────────────────
const runGh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28, input, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
const runEnqueue = (repo, n) => execFileSync('node', [path.join(path.dirname(fileURLToPath(import.meta.url)), 'enqueue-pr.mjs'), repo, String(n)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function openPrs(gh, repo, replay = false) {
  const [owner, name] = repo.split('/');
  const q = `query($o:String!,$n:String!){repository(owner:$o,name:$n){pullRequests(states:${replay ? "[OPEN,MERGED,CLOSED]" : "OPEN"},first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number isDraft headRefOid isInMergeQueue autoMergeRequest{enabledAt} timelineItems(last:10,itemTypes:[REMOVED_FROM_MERGE_QUEUE_EVENT,ADDED_TO_MERGE_QUEUE_EVENT]){nodes{__typename ... on RemovedFromMergeQueueEvent{createdAt reason} ... on AddedToMergeQueueEvent{createdAt}}} comments(last:100){nodes{body}}}}}}`;
  return JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`, '-f', `o=${owner}`, '-f', `n=${name}`])).data.repository.pullRequests.nodes;
}

// The core quota's reset time, for the 'retry after' text. GET /rate_limit does not count against the limit; if even that fails, say so.
function resetOf(ghJson) {
  try { return new Date(ghJson('rate_limit').resources.core.reset * 1000).toISOString().replace(/\.\d+Z$/, 'Z'); } catch { return 'the next sweep (reset time unknown)'; }
}

export async function main(argv = process.argv.slice(2), { gh = runGh, enqueue = runEnqueue } = {}) {
  const ghJson = (p) => JSON.parse(gh(['api', p]));
  const repo = argv[0];
  const since = argv.includes('--replay-since') ? argv[argv.indexOf('--replay-since') + 1] : null;
  const dryRun = argv.includes('--dry-run') || !!since;
  if (!repo || !repo.includes('/')) throw new Error('usage: infra-rearm-sweep.mjs <owner/repo> [--dry-run] [--replay-since <ISO>]');
  const now = Date.now();
  const prs = openPrs(gh, repo, !!since);
  const candidates = since
    ? prs.flatMap((pr) => ejectionsSince(pr, since).map((ej) => ({ pr, ej })))
    : prs.map((pr) => ({ pr, ej: lastEjection(pr, now) })).filter(({ pr, ej }) => ej && !pr.isDraft && !pr.isInMergeQueue && !pr.autoMergeRequest);
  console.log(`infra-rearm: ${prs.length} ${since ? 'recently updated' : 'open'} PRs; ${candidates.length} ejected ${since ? `since ${since} (replay)` : 'in the last 24h and unarmed'}.`);
  if (!candidates.length) return;

  const oldest = new Date(Math.min(...candidates.map((c) => c.ej.at)) - 6 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
  const runs = [];
  let runsComplete = false; // t/905: false when the page cap cut the list off, so a missing run proves nothing
  try {
    for (let page = 1; page <= 5; page++) {
      const b = ghJson(`repos/${repo}/actions/runs?event=merge_group&created=>=${oldest}&per_page=100&page=${page}`);
      runs.push(...b.workflow_runs);
      if (b.workflow_runs.length < 100) { runsComplete = true; break; }
    }
  } catch (e) {
    if (!isRateLimitError(e)) throw e;
    console.log(`::warning::infra-rearm: could not read the merge_group runs: rate-limited (retry after ${resetOf(ghJson)}); nothing was changed, the next sweep retries.`);
    return;
  }
  const ciRuns = runs.filter((r) => /(^|\/)ci\.yml(@|$)/.test(String(r.path ?? 'ci.yml')));

  for (const { pr, ej } of candidates) {
    const n = pr.number, head = pr.headRefOid;
    // t/3285: before any read or comment about it; enqueue-pr.mjs would refuse it too.
    if (skippedByDequeue(n)) { console.log(`SETTLED #${n}: the dequeue step could not check it this run (t/3285)`); continue; }
    const settled = settledBy(pr.comments?.nodes, head, ej.at);
    if (settled.skip) { console.log(`SETTLED #${n} @ ${head.slice(0, 9)}: ${settled.reason}`); continue; }
    const run = ejectingRun(ciRuns, n, ej.at);
    const headRuns = ejectingRuns(runs, n, ej.at);
    if (settled.action === 'cap') {
      console.log(`CAP #${n} @ ${head.slice(0, 9)}: already re-armed ${MAX_PER_HEAD}x at this head and ejected again`);
      if (!dryRun) gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'],
        `<!-- infra-rearm-cap head=${head} -->\n**Not re-armed again (t/387):** this head was already re-armed ${MAX_PER_HEAD}x after infra ejections and was ejected again. It may not be infra after all: check the run ${run?.html_url ?? ''}, then re-arm by hand with \`node operations/devops/enqueue-pr.mjs ${repo} ${n}\`.`);
      continue;
    }
    // t/905: no merge_group run at all for this entry (checks never reported, e.g. #5619's 60-min checks_timed_out) is infra, not a red check.
    if (noChecksReported({ runs, n, addedAt: addedBefore(pr, ej.at), at: ej.at, runsComplete, listedFrom: Date.parse(oldest) })) {
      const act = noChecksAction(pr.comments?.nodes, head);
      const nlabel = `#${n} @ ${head.slice(0, 9)} (removed ${new Date(ej.at).toISOString()}, ${ej.reason}; no merge_group run since it was added)`;
      if (act === 'skip') { console.log(`SETTLED ${nlabel}: no-checks escalation already posted for this head`); continue; }
      if (act === 'escalate') {
        console.log(`::warning::infra-rearm: ${nlabel}: infra:no-checks-reported a second time at this head; not re-armed again, owner notified by comment.`);
        if (!dryRun) gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'],
          `<!-- infra-rearm-nochecks-cap head=${head} -->\n**Not re-armed again (t/905):** this head was ejected twice with no merge-group checks reported (infra:no-checks-reported); it was already re-armed once for that. Check why no merge_group run starts for it (Actions quota, queue grouping, a required check that never reports), then re-arm by hand with \`node operations/devops/enqueue-pr.mjs ${repo} ${n}\`.`);
        continue;
      }
      const prior = rearmCount(pr.comments?.nodes, head);
      if (dryRun) { console.log(`WOULD RE-ARM ${nlabel}: infra:no-checks-reported`); continue; }
      try {
        const out = enqueue(repo, n);
        console.log(`RE-ARMED ${nlabel}: infra:no-checks-reported: ${out.trim().split('\n').at(-1)}`);
        gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'],
          `<!-- infra-rearm head=${head} n=${prior + 1} -->\n<!-- infra-rearm-nochecks head=${head} -->\n**Re-armed after an infra ejection (t/905), infra:no-checks-reported:** no merge-group run started for this queue entry before it was removed (${ej.reason}). Re-armed once for this at this head; a second such ejection is not re-armed.`);
      } catch (e) {
        console.log(`::warning::infra-rearm: enqueue-pr refused or failed for ${nlabel}: ${String(e.stdout ?? '').trim().split('\n').slice(-2).join(' ') || e.message}`);
      }
      continue;
    }
    const ev = evaluateEjection({
      ciRuns, headRuns, warn: (m) => console.log(m),
      io: {
        jobs: (id) => ghJson(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`).jobs,
        annotations: (id) => ghJson(`repos/${repo}/check-runs/${id}/annotations?per_page=50`),
        log: (id) => gh(['api', `repos/${repo}/actions/jobs/${id}/logs`]),
      },
    });
    const verdict = ev.verdict;
    const shown = run ?? ev.failedRuns[0] ?? headRuns[0] ?? null;
    if (ev.kind === 'deferred') {
      const reset = resetOf(ghJson);
      console.log(`DEFERRED #${n} @ ${head.slice(0, 9)} (removed ${new Date(ej.at).toISOString()}, ${ej.reason}): could not read: rate-limited, retry after ${reset}`);
      const seen = (pr.comments?.nodes ?? []).some((c) => { const m = String(c.body ?? '').match(RATELIMIT_NOTICE_RE); return m && m[1] === head && Number(m[2]) === ej.at; });
      if (!dryRun && !seen) {
        try {
          gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'],
            `<!-- infra-rearm-ratelimited head=${head} at=${ej.at} -->\n**Merge queue ejection, not decided yet (t/867):** could not read the merge-group checks: rate-limited, retry after ${reset}. The next sweep tries again; this is not a verdict that the failure is real.`);
        } catch (e) { console.log(`::warning::infra-rearm: could not post the rate-limited notice on #${n}: ${String(e.message).split('\n')[0]}`); }
      }
      continue;
    }
    const done = rearmCount(pr.comments?.nodes, head);
    const label = `#${n} @ ${head.slice(0, 9)} (removed ${new Date(ej.at).toISOString()}, ${ej.reason}; run ${shown?.id ?? 'none'}${headRuns.length > 1 ? `, ${ev.failedRuns.length} failed of ${headRuns.length} runs on the head` : ''})`;
    const why = verdict.detail.map((d) => `${d.job}: ${d.why}`).join('; ') || verdict.reason;
    if (!verdict.infra) {
      console.log(`NOT INFRA ${label}: ${why}`);
      if (!dryRun) {
        gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'],
          `<!-- infra-rearm-notinfra head=${head} at=${ej.at} -->\n**Merge queue ejection, not re-armed (t/387):** the merge-group run ${shown ? shown.html_url : '(not found)'} failed for a reason that is not infra: ${why}. Fix it and re-arm with \`node operations/devops/enqueue-pr.mjs ${repo} ${n}\`.`);
      }
      continue;
    }
    if (dryRun) { console.log(`WOULD RE-ARM ${label} (attempt ${done + 1}/${MAX_PER_HEAD}): ${why}`); continue; }
    try {
      const out = enqueue(repo, n);
      console.log(`RE-ARMED ${label}: ${out.trim().split('\n').at(-1)}`);
      gh(['pr', 'comment', String(n), '--repo', repo, '--body-file', '-'],
        `<!-- infra-rearm head=${head} n=${done + 1} -->\n**Re-armed after an infra ejection (t/387), attempt ${done + 1}/${MAX_PER_HEAD} at this head:** ${why}. Run: ${shown?.html_url ?? '(not found)'}`);
    } catch (e) {
      // enqueue-pr refused (approvals, tier guard, draft) or failed: report, never force.
      console.log(`::warning::infra-rearm: enqueue-pr refused or failed for ${label}: ${String(e.stdout ?? '').trim().split('\n').slice(-2).join(' ') || e.message}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.log(`::error::infra-rearm: ${e.message}`); process.exit(1); });
}
