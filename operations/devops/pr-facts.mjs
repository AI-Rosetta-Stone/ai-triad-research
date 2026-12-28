// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1497 (PR doctor 1/3, design t/1495#2): the fact fetch behind classifyBlocker, OUTSIDE Actions, with `gh` instead of octokit.
// It builds the SAME `pr` facts object that the github-script step "Stuck-PR SLA + sweep-signature alert" in
// .github/workflows/pr-triage.yml builds (lines ~609-869 at the time of writing), so the PR doctor classifies exactly as the
// workflow does. pr-triage.yml is NOT edited (a workflow is a gate file); extracting the step into this module is a later ticket.
//
// FIELD SEMANTICS copied from the workflow: runs (newest run per watched workflow PATH, pull_request-event runs for THIS PR
// preferred, any event only as a fallback, t/4322), mergeableState (re-read once when null/'unknown'), mergeableStateRecheck
// (re-read after 5 s when armed-but-blocked looks likely), isConflicting (mergeable === false OR state 'dirty'), autoMergeEnabled /
// autoMergeEnabledAt / inMergeQueue / mergeQueueEnqueuedAt (GraphQL, t/4660, t/4730), labels, lastActivityAt (newest of the head commit
// date and the latest NON-bot comment or review), consultHoldAppliedAt (FIRST `labeled` consult-hold event, fetched only when the label
// is present), soClearanceDetected, hasApproval (any review in state APPROVED), roleReview (reviews + comments in role-review-verdicts
// shape, reviewer App login, lastPushAt), body, isDependabotAuthor, mergeRefusalText (derived, as in the workflow), and `files` only
// when the first classification is approved-not-armed (the Design-gate re-classify, t/535).
//
// WHERE THIS DIFFERS FROM THE WORKFLOW (named, not hidden):
//  1. FAIL CLOSED PER PR. The workflow tolerates a failed read of the runs list, the head commit date, the issue events, the merge-queue
//     GraphQL and the changed-files list (it falls back to [] / null / "not queued" and goes on). Here ANY failed read makes the PR
//     `facts-failed` with the reason; it is never classified from partial facts (Lead, t/1497#1).
//  2. Drafts are skipped when listing (as the workflow's filter does) and `isDraft` is also carried in the facts.
//  3. Comments and reviews are read as ONE page of 100, exactly like the workflow (no pagination); a PR with more is truncated the same
//     way. Events and files are paginated, as in the workflow.
//  4. The 5 s and 3 s re-read waits go through an injectable `sleep` (tests pass a no-op).
//  5. No stuck-pr-alert comments or labels are read or written here; that is the doctor sweep's job (t/1498), not the fact fetch's.
//  6. The workflow logs a core.warning when mergeable_state is STILL unknown after its re-read ("approved-not-armed/armed classes suppressed for this scan");
//     this module has no logger, so that warning is gone (the facts carry the unknown state and the classifier suppresses the same classes).  (Quality, p/119#229)
//  7. classifyPr puts `files` on the facts object (for an approved-not-armed first result) BEFORE classifyHealLiveness runs; the workflow classifies
//     the heal finding from facts without `files`. classifyHealLiveness does not read `files`, so the result is the same.  (Quality, p/119#229)
// The GitHub App token to use is the caller's business (pass a `gh` that carries it).
//
// Tests: pr-facts.test.mjs with fixtures under operations/devops/fixtures/pr-facts/ (stub gh, no network).
// Run: node --test operations/devops/pr-facts.test.mjs

import { execFileSync } from 'node:child_process';
import {
  classifyBlocker, classifyHealLiveness, HEAL_WORKFLOW_PATH, REQUIRED_CONTEXTS, REQUIRED_CONTEXT_PATHS,
} from './stuck-pr-classifier.mjs';
import { SO_CLEARED_RE, soRepliedAtHead } from './fleet-delivery-metrics.mjs';
import { carryApprovalsAsync, commitListOf, compareShape, COMPARE_PAGE_SIZE } from './approval-carry-over.mjs';
import { ghLimitOptions, runDeadlineMs, RUN_BUDGET_MIN } from './pr-doctor-limits.mjs';
import { mergeApprovalSuccessAtHead, MERGE_APPROVAL_CHECK, MERGE_APPROVAL_APP_ID } from './landing-vehicle.mjs';

/**
 * PURE (t/2352; t/2191#2,#3,#5). The merge-approval check at `headSha`, the same function enqueue-pr uses for success (App id, exact head, newest run wins):
 * { readable: true, success, state, failedRules }. `state`: 'missing' (no run by the App at this head), 'pending' (not completed), else the run's conclusion.
 * `failedRules`: only the rule letter and name of lines like `  B t1-approval: FAIL`, never the free text after them (it can quote reviews and files).
 */
export function mergeApprovalFact(checkRuns, headSha) {
  const success = mergeApprovalSuccessAtHead(checkRuns, headSha);
  const mine = (Array.isArray(checkRuns) ? checkRuns : []).filter((c) => c && c.name === MERGE_APPROVAL_CHECK && c.head_sha === headSha && c.app?.id === MERGE_APPROVAL_APP_ID);
  if (!mine.length) return { readable: true, success: false, state: 'missing', failedRules: [] };
  const newest = mine.reduce((a, b) => (Number(b.id) > Number(a.id) ? b : a));
  const state = newest.status !== 'completed' ? 'pending' : String(newest.conclusion ?? 'unknown').toLowerCase().replace(/[^a-z_]/g, '').slice(0, 24) || 'unknown';
  const failedRules = [...String(newest.output?.summary ?? '').matchAll(/^[ \t]+([A-Z]) ([a-z0-9-]{2,30}): FAIL\b/gm)].map((m) => `${m[1]} ${m[2]}`).slice(0, 6);
  return { readable: true, success, state, failedRules };
}

export const DEFAULT_REPO = 'AI-Rosetta-Stone/ai-triad-research';
export const REVIEWER_APP_LOGIN = 'ai-triad-reviewer-jpsnover[bot]';
const LOCATION = 'operations/devops/pr-facts.mjs';

const MERGE_QUEUE_QUERY = `query($owner:String!,$repo:String!,$number:Int!){
  repository(owner:$owner,name:$repo){ pullRequest(number:$number){
    isInMergeQueue mergeQueueEntry { state position enqueuedAt }
    autoMergeRequest { enabledAt } } } }`;

export function actionableError({ goal, problem, location = LOCATION, nextSteps }) {
  const err = new Error(`  Goal:       ${goal}\n  Problem:    ${problem}\n  Location:   ${location}\n  Next Steps: ${nextSteps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`);
  return Object.assign(err, { name: 'ActionableError', goal, problem, location, nextSteps });
}

/** The default `gh`: runs the CLI and returns stdout. Tests inject their own. */
export function defaultGh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...ghLimitOptions() });   // t/1740: a call that runs past the limit is killed
}

// t/1836 (Security p/275#97): a JSON or single-quoted form is covered too: an optional quote between the word and the separator ("token":"abc", 'token': 'abc'), and a QUOTED value is taken whole, spaces
// included ("Authorization": "Bearer abc def"); an escaped quote inside the value (\") does not end it; an unterminated quote takes the rest of the line. The unquoted forms are unchanged (token abc, token=abc, Authorization: Bearer abc).
const SECRET_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|(?:authorization|bearer|token)["']?[:=\s]+(?:(?:bearer|token|basic)\s+)?(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|\S+)/gi;
const MAX_LINE = 2000;   // a stderr line is cut here BEFORE any regex runs on it (SIGNAL_RE is quadratic on a very long line)
const SIGNAL_RE = /\bHTTP\s*\d{3}\b|\b\d{3}\b.*\b(?:rate limit|abuse|secondary|forbidden|not found|unauthorized|bad gateway|unavailable|timeout)|x-ratelimit[^\s:]*:?\s*\S+|retry-after:?\s*\S+|rate limit|secondary rate|timed? ?out|could not resolve|connection (?:reset|refused)|EOF|TLS/i;

/**
 * t/1495: WHY a gh call failed, on one line. execFileSync's message is `Command failed: <command>` plus the stderr, and the old reason kept only the
 * first line, so the log said nothing about the cause. This adds the first stderr line, the first line that names a status / rate limit / network
 * problem, and a kill (timeout or signal). Anything that looks like a token or an Authorization value is cut out first.
 */
export function whyOf(e, max = 400) {
  const clean = (s) => String(s ?? '').replace(SECRET_RE, '[redacted]').replace(/\s+/g, ' ').trim();
  const message = String(e?.message ?? e);
  const msgLines = message.split('\n');
  const head = clean(msgLines[0]).slice(0, 160);
  const err = e?.stderr == null ? msgLines.slice(1).join('\n') : String(e.stderr);
  const lines = err.split('\n').map((l) => clean(l.slice(0, MAX_LINE))).filter(Boolean);
  const parts = [head];
  if (lines[0]) parts.push(`stderr: ${lines[0].slice(0, 160)}`);
  const sig = lines.find((l, i) => i > 0 && SIGNAL_RE.test(l));
  if (sig) parts.push(`also: ${sig.slice(0, 120)}`);
  const kill = [e?.code && typeof e.code === 'string' ? `code ${e.code}` : null, e?.signal ? `signal ${e.signal}` : null, e?.killed ? 'killed' : null, Number.isInteger(e?.status) ? `exit ${e.status}` : null].filter(Boolean);
  if (kill.length) parts.push(kill.join(', '));
  if (!lines.length && !kill.length) parts.push('no stderr, no exit code or signal in the error');
  return parts.join(' | ').slice(0, max);
}

const sleepReal =(ms) => new Promise((r) => setTimeout(r, ms));
const ticketHintFromBranch = (ref) => { const m = (ref || '').match(/t(\d{3,5})/i); return m ? `t/${m[1]}` : null; };

/** Counts every gh call, so a sweep can report calls per PR (t/563 spend accounting). */
function makeClient(gh, repo) {
  const [owner, name] = repo.split('/');
  const state = { calls: 0 };
  const run = (args) => { state.calls += 1; return gh(args); };
  const json = (args) => JSON.parse(run(args));
  return {
    state,
    owner,
    name,
    get: (path) => json(['api', `repos/${repo}/${path}`]),
    // --paginate --slurp wraps the pages in an array; flatten them.
    paginate: (path) => json(['api', '--paginate', '--slurp', `repos/${repo}/${path}`]).flat(),
    graphql: (number) => json(['api', 'graphql', '-f', `query=${MERGE_QUEUE_QUERY}`, '-F', `owner=${owner}`, '-F', `repo=${name}`, '-F', `number=${number}`]),
  };
}

/** Open, non-draft PR numbers with their heads (one paginated call). `includeDrafts` (t/2999, the stalled list only) keeps drafts, marked `draft`. */
export function listOpenPrs(repo, { gh = defaultGh, includeDrafts = false } = {}) {
  const c = makeClient(gh, repo);
  let all;
  // t/1831 (Lead p/233#955): the list call is the FIRST gh call of a run; its failure names the stage and the cause (stderr line, status or rate-limit text, exit, redacted, capped by whyOf),
  // not just 'Command failed: gh api ...' (12-10 13:40Z: REFUSED in 0.6 s with calls=0 and no reason).
  try { all = c.paginate('pulls?state=open&per_page=100'); } catch (e) { throw Object.assign(new Error(`list open PRs: ${whyOf(e)}`), { cause: e }); }
  return { prs: all.filter((p) => includeDrafts || !p.draft).map((p) => ({ number: p.number, headSha: p.head?.sha, headRef: p.head?.ref, ...(includeDrafts ? { draft: !!p.draft, headRepo: p.head?.repo?.full_name ?? null, labels: (p.labels ?? []).map((l) => (typeof l === 'string' ? l : l.name)) } : {}) })), calls: c.state.calls };
}

/**
 * Reads every fact classifyBlocker needs for ONE PR. Returns
 *   { ok: true, number, facts, meta: { headSha, headRef, baseRef, ticketHint, authorLogin, labels, createdAt, calls } }
 *   { ok: false, number, status: 'facts-failed', reason, calls }
 * and never throws for a failed read (a failed read IS the facts-failed result).
 */
export async function fetchPrFacts(repo, number, { gh = defaultGh, sleep = sleepReal, now = Date.now } = {}) {
  const c = makeClient(gh, repo);
  let step = 'start';
  try {
    step = `pulls/${number}`;
    const full = c.get(`pulls/${number}`);
    const sha = full.head?.sha;
    if (!sha) throw new Error('the PR has no head sha');

    step = 'merge queue (graphql)';
    const gq = c.graphql(number);
    const gqPr = gq?.data?.repository?.pullRequest ?? gq?.repository?.pullRequest ?? { isInMergeQueue: false, mergeQueueEntry: null };
    const mergeQueue = { isInMergeQueue: gqPr.isInMergeQueue, mergeQueueEntry: gqPr.mergeQueueEntry };
    const autoMergeEnabledAt = gqPr.autoMergeRequest?.enabledAt ?? null;

    step = 'workflow runs for the head';
    const runsResp = c.get(`actions/runs?head_sha=${sha}&per_page=100`);

    // Newest run per watched workflow PATH on this head; pull_request-event runs for THIS PR win, any event only as a fallback (t/4322).
    const watchedPaths = new Set([...Object.values(REQUIRED_CONTEXT_PATHS), HEAL_WORKFLOW_PATH]);
    const isPrEventRunForThisPr = (run) => run.event === 'pull_request' && (run.pull_requests ?? []).some((p) => p.number === number);
    const byPath = new Map();
    const byPathAnyEvent = new Map();
    for (const run of runsResp.workflow_runs ?? []) {
      if (!watchedPaths.has(run.path)) continue;
      const entry = { path: run.path, status: run.status, conclusion: run.conclusion, createdAt: run.created_at, startedAt: run.run_started_at, runAttempt: run.run_attempt, id: run.id };
      const prevAny = byPathAnyEvent.get(run.path);
      if (!prevAny || new Date(run.created_at) > new Date(prevAny.createdAt)) byPathAnyEvent.set(run.path, entry);
      if (!isPrEventRunForThisPr(run)) continue;
      const prev = byPath.get(run.path);
      if (!prev || new Date(run.created_at) > new Date(prev.createdAt)) byPath.set(run.path, entry);
    }
    for (const [p, entry] of byPathAnyEvent) if (!byPath.has(p)) byPath.set(p, entry);

    // t/3646: a run ends `cancelled` or `failure` when ANY of its jobs does, required or not (#8955: a hung advisory job, `ci-gate` green). So when a
    // required context's run did not succeed, the job NAMED for the context decides. No such job, or a failed read: the run's conclusion stands.
    for (const name of REQUIRED_CONTEXTS) {
      const run = byPath.get(REQUIRED_CONTEXT_PATHS[name]);
      if (!run || run.status !== 'completed' || run.conclusion === 'success') continue;
      try {
        const job = c.get(`actions/runs/${run.id}/jobs?per_page=100`).jobs.find((j) => j.name === name);
        if (job?.conclusion === 'success') byPath.set(run.path, { ...run, conclusion: 'success', runConclusion: run.conclusion });
      } catch (e) {
        console.warn(`WARN: pr-facts: #${number}: could not read the jobs of run ${run.id}; '${name}' is judged by the run's conclusion (${run.conclusion}). ${whyOf(e)}`);
      }
    }

    const looksArmedButBlocked = (!!full.auto_merge || mergeQueue.isInMergeQueue) && full.mergeable_state === 'blocked'
      && REQUIRED_CONTEXTS.every((n) => {
        const run = byPath.get(REQUIRED_CONTEXT_PATHS[n]);
        return run && run.status === 'completed' && run.conclusion === 'success';
      });
    let mergeableStateRecheck;
    if (looksArmedButBlocked) {
      step = `pulls/${number} (armed-but-blocked re-read)`;
      await sleep(5000);
      mergeableStateRecheck = c.get(`pulls/${number}`).mergeable_state;
    }
    let effectiveMergeableState = full.mergeable_state;
    if (effectiveMergeableState == null || effectiveMergeableState === 'unknown') {
      step = `pulls/${number} (unknown mergeability re-read)`;
      await sleep(3000);
      effectiveMergeableState = c.get(`pulls/${number}`).mergeable_state;
    }

    const labels = (full.labels || []).map((l) => (typeof l === 'string' ? l : l.name));

    step = 'comments and reviews';
    const comments = c.get(`issues/${number}/comments?per_page=100`);
    const rawReviews = c.get(`pulls/${number}/reviews?per_page=100`);
    // t/2058: the doctor must not call a CARRIED stamp stale: the same shared function the gate uses (approval-carry-over.mjs; no request unless a review is a real candidate; unreadable carries nothing).
    const carry = await carryApprovalsAsync({
      reviews: rawReviews, headSha: sha, reviewerLogin: REVIEWER_APP_LOGIN,
      readCommits: async () => commitListOf(c.paginate(`pulls/${number}/commits?per_page=100`)),
      readCompare: async (base, head) => compareShape(c.get(`compare/${base}...${head}?per_page=${COMPARE_PAGE_SIZE}`)),
    });
    const reviews = carry.reviews;
    step = 'head commit';
    const headCommit = c.get(`git/commits/${sha}`);
    const headCommitAt = headCommit.committer?.date ?? headCommit.author?.date ?? null;

    const times = [];
    let soClearanceDetected = soRepliedAtHead(comments, sha);
    for (const cm of comments) {
      if (SO_CLEARED_RE.test(cm.body ?? '')) soClearanceDetected = true;
      if (cm.user?.type === 'Bot') continue;
      times.push(cm.created_at);
    }
    let hasApproval = false;
    for (const r of reviews) {
      if (r.state === 'APPROVED') hasApproval = true;
      if (r.user?.type === 'Bot') continue;
      times.push(r.submitted_at);
    }
    times.push(headCommitAt ?? full.created_at);
    const roleReview = {
      reviewerAppLogin: REVIEWER_APP_LOGIN,
      headSha: sha,
      lastPushAt: headCommitAt,
      reviews: reviews.map((r) => ({ body: r.body, login: r.user?.login, commitId: r.commit_id, submittedAt: r.submitted_at, state: r.state, authorAssociation: r.author_association })),
      comments: comments.map((cm) => ({ body: cm.body, login: cm.user?.login, createdAt: cm.created_at, updatedAt: cm.updated_at, authorAssociation: cm.author_association })),
    };
    const lastActivityAt = times.filter(Boolean).sort().at(-1);

    // t/2352: the doctor's "approved, green" must agree with the merge-approval check. A read failure is NOT a facts failure (the sweep still does its other work): it is recorded as unreadable and the ready ping is withheld.
    step = 'merge-approval check runs';
    let mergeApproval;
    try { mergeApproval = mergeApprovalFact(c.get(`commits/${sha}/check-runs?check_name=${MERGE_APPROVAL_CHECK}&per_page=100`)?.check_runs, sha); }
    catch (e) { mergeApproval = { readable: false, reason: whyOf(e, 120) }; }

    let consultHoldAppliedAt = null;
    if (labels.includes('consult-hold')) {
      step = 'issue events (consult-hold)';
      const events = c.paginate(`issues/${number}/events?per_page=100`);
      consultHoldAppliedAt = events.find((e) => e.event === 'labeled' && e.label?.name === 'consult-hold')?.created_at ?? null;
    }

    const facts = {
      isDraft: !!full.draft,
      mergeableState: effectiveMergeableState,
      mergeableStateRecheck,
      isConflicting: full.mergeable === false || effectiveMergeableState === 'dirty',
      autoMergeEnabled: !!full.auto_merge,
      autoMergeEnabledAt,
      inMergeQueue: !!mergeQueue.isInMergeQueue,
      mergeQueueEnqueuedAt: mergeQueue.mergeQueueEntry?.enqueuedAt ?? null,
      labels,
      runs: [...byPath.values()],
      mergeRefusalText: effectiveMergeableState === 'blocked'
        ? `Derived (not a live REST attempt): mergeable_state=blocked with required contexts ${JSON.stringify([...byPath.entries()].map(([p, r]) => `${p}:${r.status}/${r.conclusion}`))}`
        : null,
      lastActivityAt,
      consultHoldAppliedAt,
      soClearanceDetected,
      hasApproval,
      roleReview,
      mergeApproval,
      body: full.body,
      isDependabotAuthor: /dependabot/i.test(full.user?.login ?? ''),
    };
    return {
      ok: true,
      number,
      facts,
      meta: { headSha: sha, headRef: full.head?.ref, baseRef: full.base?.ref, title: full.title ?? null, ticketHint: ticketHintFromBranch(full.head?.ref), authorLogin: full.user?.login ?? null, labels, createdAt: full.created_at, calls: c.state.calls },
    };
  } catch (e) {
    return { ok: false, number, status: 'facts-failed', reason: `${step}: ${whyOf(e)}`, calls: c.state.calls };
  }
}

/**
 * t/2999: what only the stalled list needs, on top of one PR's facts. Returns { pushedAt, holdSince, stallHistory, historyIncomplete, stallWarnings }.
 * holdSince is when the CURRENT `consult-hold` was applied (the last `labeled` event not followed by an `unlabeled`), read only for a PR
 * that carries the label; facts.consultHoldAppliedAt is the first ever and is not it. No such event, or a failed read, leaves it null.
 * pushedAt is GitHub's own record of the branch moving to this head (repository activity, newest first), never a commit date or a workflow
 * run. A fork, a failed read or a newest entry that is not this head leaves it null, which the list reports as unknown. When the one page
 * of reviews or comments that every rule reads is full, all pages are read into stallHistory. This module has no logger: the caller
 * writes stallWarnings as WARN lines.
 */
export async function stalledExtras(repo, { number, headRef, headRepo, labels }, facts, { gh = defaultGh } = {}) {
  const c = makeClient(gh, repo);
  const sha = facts.roleReview?.headSha;
  const out = { pushedAt: null, holdSince: null, stallHistory: null, historyIncomplete: false, stallWarnings: [] };
  if ((labels ?? []).includes('consult-hold')) {
    try {
      const moves = c.paginate(`issues/${number}/events?per_page=100`)
        .filter((e) => (e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name === 'consult-hold')
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
      const last = moves.at(-1);
      if (last?.event === 'labeled') out.holdSince = last.created_at ?? null;
      else out.stallWarnings.push('consult-hold start unknown: no event for the current hold');
    } catch (e) { out.stallWarnings.push(`consult-hold start unknown, events not read: ${whyOf(e, 120)}`); }
  }
  if (headRepo === repo && headRef) {
    try {
      const moves = c.get(`activity?ref=${encodeURIComponent(`refs/heads/${headRef}`)}&per_page=1`);
      if (moves?.[0]?.after === sha) out.pushedAt = moves[0].timestamp ?? null;
      if (!out.pushedAt) out.stallWarnings.push('push time unknown: the newest branch activity is not this head');
    } catch (e) { out.stallWarnings.push(`push time unknown, branch activity not read: ${whyOf(e, 120)}`); }
  } else out.stallWarnings.push('push time unknown: the head branch is not in this repository');
  if ((facts.roleReview?.comments?.length ?? 0) >= 100 || (facts.roleReview?.reviews?.length ?? 0) >= 100) {
    try {
      const carried = await carryApprovalsAsync({
        reviews: c.paginate(`pulls/${number}/reviews?per_page=100`), headSha: sha, reviewerLogin: REVIEWER_APP_LOGIN,
        readCommits: async () => commitListOf(c.paginate(`pulls/${number}/commits?per_page=100`)),
        readCompare: async (base, head) => compareShape(c.get(`compare/${base}...${head}?per_page=${COMPARE_PAGE_SIZE}`)),
      });
      out.stallHistory = {
        reviews: carried.reviews.map((r) => ({ body: r.body, login: r.user?.login, commitId: r.commit_id, submittedAt: r.submitted_at, state: r.state, authorAssociation: r.author_association })),
        comments: c.paginate(`issues/${number}/comments?per_page=100`).map((cm) => ({ body: cm.body, login: cm.user?.login, createdAt: cm.created_at, updatedAt: cm.updated_at, authorAssociation: cm.author_association })),
      };
    } catch (e) { out.historyIncomplete = true; out.stallWarnings.push(`review history incomplete: ${whyOf(e, 120)}`); }
  }
  return out;
}

/**
 * Facts, then classifyBlocker, as the workflow does. Only an approved-not-armed first result reads the changed files once and
 * re-classifies (the Design gate, t/535); a failure of that read is `facts-failed` here (the workflow only warned).
 * Returns { ok: true, number, blocker, healFinding, facts, meta } or the facts-failed result.
 */
export async function classifyPr(repo, number, opts = {}) {
  const { gh = defaultGh, now = Date.now } = opts;
  const r = await fetchPrFacts(repo, number, opts);
  if (!r.ok) return r;
  const nowMs = now();
  let blocker = classifyBlocker(r.facts, nowMs);
  let calls = r.meta.calls;
  if (blocker?.class === 'approved-not-armed') {
    try {
      const c = makeClient(gh, repo);
      const files = c.paginate(`pulls/${number}/files?per_page=100`);
      calls += c.state.calls;
      r.facts.files = files.map((f) => f.filename);
      blocker = classifyBlocker(r.facts, nowMs);
    } catch (e) {
      return { ok: false, number, status: 'facts-failed', reason: `changed files (Design-gate check): ${String(e.message).split('\n')[0].slice(0, 300)}`, calls: calls + 1 };
    }
  }
  const healFinding = classifyHealLiveness(r.facts);
  return { ok: true, number, blocker, healFinding, facts: r.facts, meta: { ...r.meta, calls } };
}

/**
 * Every open, non-draft PR: classify each, report facts-failed ones with the reason. Calls per PR are recorded.
 * `budget` (optional async function (need) => void) is called once with the estimated call count and may throw to refuse.
 */
export async function sweepFacts(repo, opts = {}) {
  const { gh = defaultGh, budget = null, estimatePerPr = 12, now = Date.now, runBudgetMin = RUN_BUDGET_MIN } = opts;
  const deadline = runDeadlineMs(now(), runBudgetMin);   // t/1740: validated here, before any call
  const listed = listOpenPrs(repo, { gh });
  if (budget) await budget(listed.calls + listed.prs.length * estimatePerPr);
  const results = [];
  const unread = [];
  for (const p of listed.prs) {
    if (now() >= deadline) { unread.push(p.number); continue; }   // the run budget is spent: this PR is NOT read
    results.push(await classifyPr(repo, p.number, opts));
  }
  const total = results.reduce((a, r) => a + (r.ok ? r.meta.calls : r.calls), listed.calls);
  return { results, unread, calls: { list: listed.calls, perPr: Object.fromEntries(results.map((r) => [r.number, r.ok ? r.meta.calls : r.calls])), total } };
}
