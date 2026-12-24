// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Enqueue policy-armed Dependabot PRs that are green but stuck outside the merge queue.
//
// WHY: since the merge queue launched (2026-10-28), every Dependabot PR armed by
// dependabot-auto-merge.yml sat 16-41h outside the queue until a human re-armed it
// (#4262, #4263, #4280, #4282). That workflow arms with the built-in GITHUB_TOKEN, and an
// auto-merge armed by GITHUB_TOKEN was never followed by queue entry, while the same PRs
// entered the queue within seconds when re-armed by a person. Dependabot-triggered
// workflows cannot read Actions secrets, so the fix runs here, on a schedule, as a GitHub
// App: dependabot-auto-merge.yml still applies the minor/patch policy by arming; this sweep
// takes every armed, green, unqueued Dependabot PR, disarms it, and enqueues it as the App
// through enqueue-pr.mjs (which verifies the queue entry and fails loudly on a miss).
//
// Pure core (`selectSweepCandidates`) is unit-tested in dependabot-enqueue-sweep.test.mjs;
// the gh calls are the impure shim.
//
//   GH_TOKEN=<app token> node operations/devops/dependabot-enqueue-sweep.mjs <owner>/<repo> [--dry-run]

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { enqueuePR } from './enqueue-pr.mjs';
import { liveEnqueueVerdict, readLivePR, skippedByDequeue } from './live-pr-state.mjs';
import { allContextsFor } from './pr-contexts.mjs';

/** Required contexts that must have passed before a PR is enqueued (root AGENTS.md). */
export const REQUIRED_GREEN = ['ci-gate', 'CodeQL Analysis'];

/**
 * PURE. Reduces a PR's check contexts to a per-name verdict: 'success' when at least one
 * run of that name succeeded and none is still pending, 'pending' when any run is not yet
 * complete, otherwise 'failed'; 'missing' when no run of that name exists.
 */
export function checkVerdict(contexts, name) {
  const runs = (contexts ?? []).filter((c) => (c.name ?? c.context) === name);
  if (runs.length === 0) return 'missing';
  const result = (c) => (c.conclusion ?? c.state ?? '').toUpperCase();
  if (runs.some((c) => c.status && c.status.toUpperCase() !== 'COMPLETED')) return 'pending';
  if (runs.some((c) => result(c) === 'PENDING' || result(c) === 'EXPECTED')) return 'pending';
  return runs.some((c) => result(c) === 'SUCCESS') ? 'success' : 'failed';
}

/**
 * PURE. Names of the check runs on a head that have not finished yet (any context, required or
 * not). A sweep waits for this to be empty before it arms, so a slow non-required check is not
 * raced past (TL p/9#101, t/403). A commit status counts as pending while its state is PENDING or
 * EXPECTED; a check run counts as pending until its status is COMPLETED.
 */
export function pendingCheckNames(contexts) {
  const names = [];
  for (const c of contexts ?? []) {
    const state = (c.conclusion ?? c.state ?? '').toUpperCase();
    const running = c.status !== undefined ? c.status.toUpperCase() !== 'COMPLETED' : false;
    if (running || state === 'PENDING' || state === 'EXPECTED') names.push(c.name ?? c.context);
  }
  return names;
}

/**
 * PURE. Splits open Dependabot PRs into those to enqueue now and those to skip (with the
 * reason). A PR is enqueued only when the auto-merge workflow armed it (the minor/patch
 * policy marker), it is not a draft, not already queued, has no merge conflict, and every
 * REQUIRED_GREEN context passed.
 */
export function selectSweepCandidates(prs) {
  const enqueue = [];
  const skip = [];
  for (const pr of prs) {
    let reason = null;
    // Security (t/4779, TL p/331#2578): Dependabot's author is { __typename: "Bot", login: "dependabot" }
    // (verified live on #4280–4282). Exact-match only — reject lookalike accounts (e.g. dependabot-helper).
    if (pr.author?.typename !== 'Bot' || pr.author?.login !== 'dependabot') reason = `author is not Bot/dependabot (was ${JSON.stringify(pr.author)})`;
    // isCrossRepository fails closed: any fork PR is rejected (defense-in-depth). GitHub's current behavior
    // never produces fork PRs from Dependabot, but this must not rely on that forever.
    else if (pr.isCrossRepository !== false) reason = 'fork PR (never auto-enqueued; a maintainer must review and enqueue it)';
    else if (pr.isInMergeQueue) reason = 'already in merge queue';
    else if (pr.isDraft) reason = 'draft';
    else if (!pr.autoMergeRequest) reason = 'not armed by dependabot-auto-merge (outside minor/patch policy)';
    else if (pr.mergeStateStatus === 'DIRTY') reason = 'merge conflict';
    else {
      for (const name of REQUIRED_GREEN) {
        const v = checkVerdict(pr.contexts, name);
        if (v !== 'success') { reason = `${name} is ${v}`; break; }
      }
      const running = pendingCheckNames(pr.contexts);
      if (!reason && running.length > 0) reason = `${running.length} check(s) still running (${running.join(', ')})`;
    }
    if (reason) skip.push({ number: pr.number, reason });
    else enqueue.push({ number: pr.number, headRefOid: pr.headRefOid });
  }
  return { enqueue, skip };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

export function normalizePR(n) {
  return {
    number: n.number,
    headRefOid: n.headRefOid,
    isDraft: n.isDraft,
    isInMergeQueue: n.isInMergeQueue,
    mergeStateStatus: n.mergeStateStatus,
    autoMergeRequest: n.autoMergeRequest,
    isCrossRepository: n.isCrossRepository,
    author: n.author ? { typename: n.author.__typename, login: n.author.login } : {},
    contexts: n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [],
  };
}

// A full-suite PR has more than 100 contexts; allContextsFor reads past the first page (#4475).
const CONTEXT_FIELDS = '... on CheckRun{name status conclusion} ... on StatusContext{context state}';

function listOpenDependabotPRs(repo) {
  const query = `query($q:String!){search(query:$q,type:ISSUE,first:50){nodes{... on PullRequest{
    number headRefOid isDraft isInMergeQueue mergeStateStatus autoMergeRequest{enabledAt} isCrossRepository
    author{__typename login}
    commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage endCursor} nodes{
      ${CONTEXT_FIELDS}}}}}}}}}}}`;
  const out = JSON.parse(gh(['api', 'graphql', '-f', `query=${query}`,
    '-f', `q=repo:${repo} is:pr is:open author:app/dependabot`]));
  return out.data.search.nodes.map((n) => ({
    ...normalizePR(n),
    contexts: allContextsFor(repo, n.number, n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts, CONTEXT_FIELDS),
  }));
}

/**
 * PURE (t/600). A refusal from enqueue-pr.mjs is a POLICY decision (gate files, budget, approval, hold
 * label, stale copy...) and must never be retried or worked around; anything else (an API error, a
 * queue entry that didn't appear) is TRANSIENT and may be retried once. enqueue-pr.mjs words every
 * refusal 'refusing to arm/enqueue #N on <repo> (<reason>)'.
 */
export function classifyEnqueueFailure(err) {
  const m = /refusing to arm\/enqueue #\d+ on \S+ \(([a-z0-9_]+)\)/.exec(String(err?.message ?? err ?? ''));
  return m ? { kind: 'policy', reason: m[1] } : { kind: 'transient', reason: null };
}

/**
 * t/944 (TL p/9#1026, the same idea as t/907 for the T1 sweep): the enqueue-pr refusals that only a PERSON can clear. A refusal of one of
 * these is the sweep working as designed, not a failure, so it is a ::notice:: and the run stays green. EVERY other refusal and every
 * other failure (an API error, unreadable labels or state, a vehicle read failure, a budget or approval refusal) still fails the run.
 * Keep this equal to t1-enqueue-sweep.mjs's HUMAN_REFUSAL_REASONS (a test pins that).
 */
export const HUMAN_CLEARABLE_REFUSALS = Object.freeze(['gate_files_no_override', 'no_auto_enqueue', 'pr_conflicting']);

/** PURE (t/944). The PR comment for a refusal a person must clear. The PR was disarmed and stays unarmed (t/600). */
export function needsPersonComment({ reason, headSha }) {
  const head = `dependabot-enqueue-sweep: enqueue-pr refused this PR at ${String(headSha)} (${reason}), so the sweep left it UNARMED for a person.`;
  if (reason === 'no_auto_enqueue') {
    // Dependabot PRs OPEN with this label so nothing arms them until a person has read the commits (dependabot-auto-merge.yml header, t/797, t/753).
    return `${head} It carries \`no-auto-enqueue\`: a hold (Dependabot PRs open with it until a person has read the commits). ` +
      'A person releases it by removing the label, or arms deliberately with `enqueue-pr.mjs --override-hold`, which removes it once the arm succeeds (t/944). ' +
      'This sweep still disarms a PR that carries the label.';
  }
  if (reason === 'pr_conflicting') {
    return `${head} It is CONFLICTING with its base, so reviews cannot re-trigger merge-approval: merge main into it (or rebase) and push (t/2086).`;
  }
  return `${head} It changes a workflow or a gate script, so it needs a Tech Lead or Security reviewer-App approval at this head: ` +
    '`node operations/devops/enqueue-pr.mjs <owner>/<repo> <pr> --gate-change-review=<review id> --by=<your collaborator id>`.';
}

/**
 * The login this sweep comments as: enqueue-sweep.yml mints the token from vars.DEPENDABOT_MERGE_APP_CLIENT_ID (the `ai-triad-dependabot-merge` App)
 * for this step and the T1 step alike. Equal to t1-enqueue-sweep.mjs's SWEEP_APP_LOGIN (a test pins that); not imported, because t1 imports t0, which imports this file.
 */
export const SWEEP_APP_LOGIN = 'ai-triad-dependabot-merge[bot]';
export const NEEDS_PERSON_MARKER = '<!-- dependabot-sweep-needs-person:';

/** PURE (t/944). The hidden marker for one head and one refusal reason: the comment is posted once per (head SHA, reason). */
export function needsPersonMarker(headSha, reason) {
  return `${NEEDS_PERSON_MARKER}${headSha}:${reason} -->`;
}

/**
 * PURE (t/944). True when `comments` ([{ login, body }]) already hold this head's and this reason's marker, posted by the sweep App.
 * Only the App's own comment counts, so a person (or another bot) pasting the marker cannot silence the comment.
 */
export function alreadyAnnounced(comments, headSha, reason) {
  const marker = needsPersonMarker(headSha, reason);
  return (Array.isArray(comments) ? comments : []).some((c) => c?.login === SWEEP_APP_LOGIN && String(c?.body ?? '').includes(marker));
}

/**
 * Best effort (t/944): say why the PR was left unarmed, ONCE per (head SHA, reason). The sweep runs on every CI and t1-approval-guard
 * completion plus the cron, so a PR refused again at the same head (a re-arm, or a disarm that did not take) must not collect a comment per run.
 * ONE comments read (--paginate --slurp: one request per 100 comments), made ONLY on this refusal path; the sweep fetches no comments otherwise.
 * If that read fails or is unreadable it WARNs and posts NOTHING: not knowing whether the marker is there, a repeat comment on every run during a
 * persistent read failure is worse than a missing one, and the notice (every run) names the PR. The next run reads again. A post failure only WARNs.
 */
function commentNeedsPerson(repo, number, { reason, headSha }, ghFn) {
  let existing;
  try {
    const pages = JSON.parse(ghFn(['api', '--paginate', '--slurp', `repos/${repo}/issues/${number}/comments?per_page=100`]));
    existing = pages.flat().map((c) => ({ login: c?.user?.login, body: c?.body }));
  } catch (err) {
    console.warn(`WARN: #${number}: could not read the PR's comments (${String(err?.message ?? err).split('\n')[0]}), so I cannot tell whether the 'left unarmed' comment for ${reason} at ${String(headSha).slice(0, 9)} is already there; not posting it this run (the notice names the PR; the next run reads again).`);
    return false;
  }
  if (alreadyAnnounced(existing, headSha, reason)) {
    console.log(`#${number}: the 'left unarmed for a person' comment for ${reason} at ${String(headSha).slice(0, 9)} is already on the PR; not posting it again.`);
    return false;
  }
  try {
    ghFn(['pr', 'comment', String(number), '-R', repo, '--body', `${needsPersonComment({ reason, headSha })}\n\n${needsPersonMarker(headSha, reason)}`]);
    return true;
  } catch (err) {
    console.warn(`WARN: #${number}: could not post the 'left unarmed for a person' comment (${String(err?.message ?? err).split('\n')[0]}); the notice above names it.`);
    return false;
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** Disarms with the GraphQL mutation (t/600: no `gh pr merge` in this file; arming is enqueue-pr.mjs's alone). */
export function disarmViaGraphql(repo, number, ghFn) {
  const [owner, name] = repo.split('/');
  const id = JSON.parse(ghFn(['api', 'graphql', '-f', 'query=query($o:String!,$n:String!,$p:Int!){repository(owner:$o,name:$n){pullRequest(number:$p){id autoMergeRequest{enabledAt}}}}',
    '-f', `o=${owner}`, '-f', `n=${name}`, '-F', `p=${number}`]))?.data?.repository?.pullRequest;
  if (!id?.id) throw new Error(`could not read #${number}'s node id to disarm it`);
  if (!id.autoMergeRequest) return;
  ghFn(['api', 'graphql', '-f', 'query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}', '-f', `id=${id.id}`]);
}

export async function sweep(repo, { dryRun = false, deps = {} } = {}) {
  const { gh: ghFn = gh, enqueue: enqueueFn = enqueuePR, readLive = readLivePR, list = listOpenDependabotPRs, sleep = sleepMs, retryDelayMs = 10000 } = deps;
  const { enqueue, skip } = selectSweepCandidates(list(repo));
  for (const s of skip) console.log(`skip #${s.number}: ${s.reason}`);
  if (enqueue.length === 0) { console.log('No Dependabot PRs to enqueue.'); return { enqueued: 0, failed: 0, refused: [] }; }

  let enqueued = 0;
  const failures = [];
  const refused = [];
  const needsPerson = []; // t/944: refusals only a person can clear; not failures
  for (const pr of enqueue) {
    if (dryRun) { console.log(`[dry-run] would enqueue #${pr.number} at ${pr.headRefOid}`); continue; }
    if (skippedByDequeue(pr.number)) { console.log(`skip #${pr.number}: the dequeue step could not check it this run (t/3285)`); continue; }
    // Search results lag: re-read the PR directly before touching it (see live-pr-state.mjs).
    // Checked BEFORE the disarm, so a PR that has moved on keeps its policy arm.
    const before = liveEnqueueVerdict(readLive(repo, pr.number), pr.headRefOid);
    if (!before.ok) {
      console.log(`skip #${pr.number} at enqueue time: ${before.reason}` +
        (before.raced ? '' : ' (WARN: will retry on the next sweep)'));
      continue;
    }
    try {
      // Disarm first: the GITHUB_TOKEN policy arm never enqueues, and enqueue-pr.mjs's own arm is a
      // no-op while it stands.
      disarmViaGraphql(repo, pr.number, ghFn);
      let result;
      try {
        result = await enqueueFn(repo, pr.number);
      } catch (err) {
        const c = classifyEnqueueFailure(err);
        if (c.kind === 'policy') throw err;
        // t/600 (TL p/9#577): only a TRANSIENT failure may retry, once, through enqueue-pr.mjs.
        console.warn(`WARN: #${pr.number}: transient enqueue failure (${String(err?.message ?? err).split('\n')[0]}); retrying once in ${retryDelayMs / 1000}s.`);
        await sleep(retryDelayMs);
        result = await enqueueFn(repo, pr.number);
      }
      console.log(`enqueued #${pr.number} (usedFallback=${result.usedFallback})`);
      enqueued++;
    } catch (err) {
      // The PR may have moved on in the seconds since the check above (merged or queued, or
      // Dependabot rebased it). That is a race, not a failure.
      const after = liveEnqueueVerdict(readLive(repo, pr.number), pr.headRefOid);
      if (after.raced) {
        console.log(`skip #${pr.number}: ${after.reason} while enqueuing (race, not a failure): ${err.message ?? err}`);
        continue;
      }
      const c = classifyEnqueueFailure(err);
      // t/944: a refusal only a person can clear (the hold label, a gate-file change without a review) is the sweep
      // working as designed: a notice, one PR comment, and the run stays green. It is still left UNARMED (t/600).
      // The sweep still DISARMS anything that carries the label (t/944#2: unchanged). Everything else fails the run below.
      if (c.kind === 'policy' && HUMAN_CLEARABLE_REFUSALS.includes(c.reason)) {
        needsPerson.push({ number: pr.number, reason: c.reason });
        console.log(`::notice::#${pr.number}: enqueue-pr refused (${c.reason}), which only a person can clear; left UNARMED for a person (t/600, t/944).`);
        commentNeedsPerson(repo, pr.number, { reason: c.reason, headSha: pr.headRefOid }, ghFn);
        continue;
      }
      console.error(`::error::#${pr.number}: ${err.message ?? err}`);
      // t/600: NEVER re-arm. The old 'restore the policy marker' re-arm used this App's token, which
      // enters the merge queue, so every refusal (gate files, budget, approval) landed the PR anyway
      // (#5509). A refused or failed PR stays unarmed and is left for a person.
      if (c.kind === 'policy') {
        refused.push({ number: pr.number, reason: c.reason });
        console.warn(`WARN: #${pr.number} refused by enqueue-pr.mjs (${c.reason}); left UNARMED for a person (t/600).`);
      } else {
        failures.push(pr.number);
        console.warn(`WARN: #${pr.number} failed to enqueue twice; left UNARMED, enqueue it by hand with enqueue-pr.mjs (t/600).`);
      }
    }
  }
  console.log(`Enqueued ${enqueued}/${enqueue.length}.`);
  if (refused.length) console.warn(`WARN: refused, left unarmed for a person: ${refused.map((r) => `#${r.number} (${r.reason})`).join(', ')}.`);
  if (failures.length || refused.length) {
    throw new Error(
      `dependabot-enqueue-sweep: did not enqueue ${[...failures, ...refused.map((r) => r.number)].map((n) => `#${n}`).join(', ')} on ${repo}.\n` +
      '  Goal:       land green, policy-armed Dependabot PRs through the merge queue.\n' +
      '  Problem:    enqueue-pr.mjs could not get these PRs into the queue as the App.\n' +
      '  Location:   operations/devops/dependabot-enqueue-sweep.mjs (see the ::error:: lines above).\n' +
      '  Next steps: check each PR\'s mergeStateStatus and the App\'s permissions (contents, ' +
      'pull requests and, for workflow-file bumps, workflows: write).',
    );
  }
  return { enqueued, failed: 0, refused, needsPerson };
}

const isCliEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCliEntry) {
  const repo = process.argv[2];
  if (!repo) {
    console.error('Usage: node operations/devops/dependabot-enqueue-sweep.mjs <owner>/<repo> [--dry-run]');
    process.exit(1);
  }
  sweep(repo, { dryRun: process.argv.includes('--dry-run') }).then(
    () => {},
    (err) => { console.error(err.message ?? err); process.exit(1); },
  );
}
