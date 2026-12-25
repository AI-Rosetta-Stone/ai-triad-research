// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4740: wraps `gh pr merge --auto --squash --match-head-commit` with a read-back
// verification and a GraphQL fallback. The CLI form has been observed (t/4731#1, t/4740#1,
// two independent agents, two different failure shapes) to report "armed" while the PR
// never actually enters the merge queue, with no confirmed trigger condition yet. Rather
// than trust the CLI's own report, this always reads back `isInMergeQueue` /
// `mergeQueueEntry` over GraphQL, falls back to the `enablePullRequestAutoMerge` mutation
// (the one remedy confirmed to work directly) on a miss, and logs a WARN with enough detail
// to pin the trigger condition next time it happens.
//
// Pure core (`classifyEnqueueOutcome`) is unit-tested; the gh CLI / GraphQL calls are the
// impure shim, same split as merge-guard-reconcile.mjs.
//
// t/4768: while required checks are still running, GitHub keeps a PR armed
// (autoMergeRequest set) but not yet in the queue — it enters the queue once checks pass.
// That is a legitimate "armed and waiting" state, not a silent miss: it must not trigger the
// silent-miss WARN, the GraphQL fallback, or the "still not enqueued" error. Only the
// genuine absence of an autoMergeRequest after the CLI arm is the t/4731#1/t/4740#1 class
// this wrapper exists to catch.
//
//   node operations/devops/enqueue-pr.mjs <owner>/<repo> <prNumber> [--gate-change-review=<review id>]
//        [--budget-exempt-review=<review id>] [--by=<collaborator id>] [--override-hold]
//
// t/132: a PR carrying `no-auto-enqueue` is refused unless --override-hold is given; an override is
// WARNed. Unreadable labels refuse.
// t/944 (TL policy call): an override is a triage decision and stands. When --override-hold armed the
// PR (it is queued, or armed and waiting), the label is REMOVED in the same run, AFTER the arm
// succeeded, and a PR comment names the --by id and the head SHA ('hold overridden by <id> at <sha>').
// If the arm fails, the label stays. Removing the label or posting the comment is best effort: a
// failure WARNs and never undoes the arm. The sweeps are unchanged: they still disarm a PR that carries the label.
//
// t/556: before anything else, the wrapper refuses unless its running copy (this file,
// gate-file-change.mjs and every local module they import) is origin/main's
// (running-copy-current.mjs). A stale copy can lack a refusal entirely (t/537#40). Fail closed.
//
// t/656 (t/655, PI 2026-11-25; replaces t/564's daily count): right after the currency check, the
// landing vehicle (landing-vehicle.mjs): an area train, a feature PR spanning 3+ tickets or 2+
// owners, an open INCIDENT's PR, Dependabot, or an automated base re-pin. Anything else is refused,
// except PRs opened before the cutover (48 h grandfather, WARN). --budget-exempt-review is accepted
// for incident PRs only (logged as BUDGET-EXEMPT). Unreadable facts refuse. The CLI (never a library
// caller) pings the PR's owner once on a wrong-vehicle refusal (pr-budget-notify.mjs).
//
// t/537: a PR that changes a workflow or a gate script is refused at every tier unless a
// reviewer-App `Approved (Tech Lead):` or `Approved (Security):` review bound to the current head is
// named with --gate-change-review (gate-file-change.mjs), or, t/2864, found: with --by and no
// named review, the approval at the exact head is looked up (pickGateReview). The sweeps pass
// neither, so they skip such PRs. Each use is logged as a GATE-CHANGE-OVERRIDE line.
//
// t/4939 (interim refusal, Quality-approved design + 3 should-fixes): #4648 merged with no
// approval and CHANGES_REQUESTED still active, because `t1-approval-guard` isn't a required
// status check yet (promotion is a separate T2 change, step 3 of t/4939). Until then, this
// wrapper refuses to arm/enqueue a T1 PR whose guard verdict isn't a clean `success` at the
// head, refuses any draft outright, and refuses on the guard's own `failure` verdict
// regardless of declared tier. It does NOT cover a direct `gh pr merge --auto` call -- the
// required-context promotion is the real fix for that. The sweeps (t0-, t1- and
// dependabot-enqueue-sweep) DO get this refusal, because they all enqueue through
// `enqueuePR()`, which runs it on every call (t/73 corrected this comment).
//
// t/73 (Orca t/4820): the approval-at-head check (`fetchGuardRun` + `approvalAtHeadVerdict` /
// `classifyT1GuardForEnqueue` + `pickAuthoritativeGuardRun`) moved unchanged to
// t1-approval-at-head.mjs so the T1 enqueue sweep imports the same code. It is re-exported
// below. `enqueuePR` also takes an optional `expectedHeadOid`: when set, it refuses unless the
// PR's head is still that SHA, so a sweep that checked the approval at one head never arms a
// newer one.
//
// t/534 part A (supersedes the check-run reading above): the T1 refusal no longer reads the
// `t1-approval-guard` check run, which a PR-side workflow can forge. enqueuePR reads the PR's
// commits, comments and reviews from the API at the head and runs the guard's predicate on them
// (t1-approval-at-head.mjs: fetchApprovalInputs, approvalFromApiVerdict). An approval counts only
// from a reviewer-App REVIEW bound to the head (commit_id); no comment ever approves, and the
// `t1-approval-guard` row is never read (Security t/534#16). Every read fails closed.

import { skippedByDequeue } from './live-pr-state.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractTier } from './tier-check-predicate.mjs';
import { REVIEWER_APP_REST_LOGIN, fetchChangedFiles, fetchReview, fetchScriptsGatePaths, fetchGateReviewInputs, pickGateReview, approvalWithdrawn, gateFileChangeVerdict, gateFileRefusalMessage } from './gate-file-change.mjs';
import { carryApprovals, carryRecordLines, compareViaGh, readPrCommitsViaGh } from './approval-carry-over.mjs';
import { checkRunningCopy, currencyOkLine, currencyRefusalMessage } from './running-copy-current.mjs';
import { checkLandingVehicle, vehicleOkLine, vehicleRefusalMessage } from './landing-vehicle.mjs';
import { pingVehicleRefusal } from './pr-budget-notify.mjs';
import { readFileCounts, readWasQueued, smallTrainWait } from './small-train.mjs';
import { recordEnqueueRun } from './enqueue-audit.mjs';
import { designGateVerdict, shownPaths } from './design-gate.mjs';
import { fetchDesignGateInputs } from './design-gate-fetch.mjs';
import {
  approvalAtHeadVerdict, approvalFromApiVerdict, classifyT1GuardForEnqueue, fetchApprovalInputs, fetchGuardRun, pickAuthoritativeGuardRun, BLOCKING_REVIEW_ASSOCIATIONS, FAR_FUTURE_PUSH,
} from './t1-approval-at-head.mjs';

// The row helpers are re-exported for their existing callers and tests only; enqueuePR decides with
// fetchApprovalInputs + approvalFromApiVerdict and never reads a check run (t/534 part A).
export { approvalAtHeadVerdict, approvalFromApiVerdict, classifyT1GuardForEnqueue, fetchApprovalInputs, fetchGuardRun, pickAuthoritativeGuardRun };

export const NO_AUTO_ENQUEUE_LABEL = 'no-auto-enqueue';

/**
 * PURE (t/132). Decides whether the `no-auto-enqueue` label stops this enqueue. The label is a HOLD:
 * the author intends to push more (docs/pr-landing.md tells authors to add it before dequeuing to push
 * a fix), or, for a Dependabot PR, which opens with it, the PR is held until a person has read the
 * commits (dependabot-auto-merge.yml, t/797, t/753). The sweeps skip a labelled PR. Arming one by hand would land the old head.
 *  - labels not an array (unreadable)       -> refuse ('labels_unreadable'); fail closed.
 *  - label present, no --override-hold      -> refuse ('no_auto_enqueue').
 *  - label present, --override-hold         -> allow, with a WARN naming the label and the caller.
 *  - label absent                           -> allow.
 */
export function holdLabelVerdict({ labels, overrideHold = false }) {
  if (!Array.isArray(labels)) return { allow: false, reason: 'labels_unreadable' };
  const names = labels.map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
  if (!names.includes(NO_AUTO_ENQUEUE_LABEL)) return { allow: true, reason: 'no_hold_label' };
  if (overrideHold) {
    return { allow: true, reason: 'hold_overridden', warn: `the PR carries \`${NO_AUTO_ENQUEUE_LABEL}\`; --override-hold was given, so it is being armed anyway` };
  }
  return { allow: false, reason: 'no_auto_enqueue' };
}

/**
 * PURE. Classifies a queue-state read into one of five outcomes:
 *  - 'merged'         — the PR is MERGED now but was not before this run's merge call. On a repo
 *                       with no merge queue and allow_auto_merge=false, `gh pr merge --auto`
 *                       merges at once (t/4889, data#79/#80); that is success, not a silent miss.
 *  - 'already_merged' — MERGED, and it already was before this run (or the prior state is
 *                       unknown), so this run did not merge it (TL t/4889#3).
 *  - 'queued'        — genuinely in the merge queue.
 *  - 'armed_waiting' — auto-merge is armed (autoMergeRequest set) but the PR hasn't entered
 *                       the queue yet, because required checks on the head are still
 *                       pending (mergeStateStatus is typically BLOCKED or UNSTABLE here).
 *                       This is the normal "will queue once checks pass" state, not a miss.
 *  - 'not_armed'      — no autoMergeRequest recorded; the arm attempt genuinely did not take.
 * `before` is the read taken just before the merge call. Comparing states, not mergedAt against
 * the local clock, keeps clock skew from turning this run's merge into 'already_merged'.
 */
export function classifyEnqueueOutcome({ state, isInMergeQueue, mergeQueueEntry, autoMergeRequest }, { before } = {}) {
  if (state === 'MERGED') return { state: before && before.state !== 'MERGED' ? 'merged' : 'already_merged' };
  if (isInMergeQueue === true && mergeQueueEntry != null) return { state: 'queued' };
  if (autoMergeRequest != null) return { state: 'armed_waiting' };
  return { state: 'not_armed' };
}

/** PURE. Formats the WARN logged on a silent CLI miss, so the message shape is testable. */
export function formatSilentMissWarning({ repo, prNumber, cliOutput, priorAutoMergeRequest }) {
  return (
    `WARN: gh pr merge --auto --squash --match-head-commit silently failed to enqueue ` +
    `#${prNumber} on ${repo}. CLI output: ${JSON.stringify(cliOutput)}. ` +
    `Prior autoMergeRequest: ${JSON.stringify(priorAutoMergeRequest ?? null)}. ` +
    `Falling back to the enablePullRequestAutoMerge GraphQL mutation (t/4731#1, t/4740).`
  );
}

// t/4939 (Quality, p/780#25): `gh` is a module-level default so `enqueuePR`'s shim can be
// exercised with a fake CLI in tests -- a real `gh` call in a unit test is itself the bug
// class this file exists to prevent, and (as Quality demonstrated) moving the refusal check
// below `gh pr merge` would otherwise leave every existing test green. Every internal helper
// takes `ghFn` as its last parameter, defaulting to the real `gh`, and `enqueuePR` threads one
// override through all of them.
// t/2024 (TL p/9#1649): execFileSync's default maxBuffer is 1 MiB, and fetchApprovalInputs reads a PR's changed files WITH patches (3,685,357 bytes for #6770's 496 files), so the
// enqueue refused it with `spawnSync gh ENOBUFS`. 64 MiB, the same as t1-approval-at-head.mjs. `exec` is injectable for the test.
export const GH_MAX_BUFFER = 64 * 1024 * 1024;
export function gh(args, options = {}, exec = execFileSync) {
  return exec('gh', args, { encoding: 'utf8', maxBuffer: GH_MAX_BUFFER, ...options });
}

function queryQueueState(repo, prNumber, ghFn = gh) {
  const [owner, name] = repo.split('/');
  const query =
    'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){' +
    'pullRequest(number:$number){state mergedAt mergeCommit{oid} isInMergeQueue mergeQueueEntry{position state} headRefOid ' +
    'mergeStateStatus autoMergeRequest{mergeMethod enabledAt enabledBy{login}}}}}';
  const out = JSON.parse(
    ghFn(['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${prNumber}`]),
  );
  return out.data.repository.pullRequest;
}

/**
 * PURE. Classifies a `gh api` failure so a live test (or a future caller) can tell a transient
 * platform blip from a real regression. TL condition (p/648#363, t/4939):
 *  - 'network_error' / 'server_error' (5xx): skip, don't fail -- a GitHub-side blip must never
 *    turn a CI gate red.
 *  - 'not_found' (404) / 'unknown' (anything else, including an unparseable response shape):
 *    fail -- this is exactly the class of regression that shipped silently (t/4939 incident).
 */
export function classifyGhApiError(err) {
  const msg = String(err?.stderr ?? err?.message ?? err ?? '');
  if (/HTTP 404/.test(msg)) return 'not_found';
  if (/HTTP 5\d\d/.test(msg)) return 'server_error';
  if (/could not resolve host|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(msg)) return 'network_error';
  return 'unknown';
}

/**
 * Best-effort, never throws. `disagrees` is true when `tier-check`'s latest NON-SKIPPED completed run at
 * `headSha` concluded `failure` (t/877: a skipped run carries no verdict, so a later skipped run, such as a label event the job-level
 * filter of #5691 skips, must never hide an earlier failure; same preference as pickAuthoritativeGuardRun, which this reuses. When every
 * run is skipped, the latest skipped one decides and a skipped run is not a `failure`, so there is no disagreement.) Mirrors `fetchGuardRun`'s `{ run, lookupError, error }` shape:
 * a failed lookup (network, 5xx, 404, bad JSON) returns `{ disagrees: false, lookupError: true,
 * error }` and logs a WARN, so a dead check is distinguishable from "tier-check agrees" (t/4950).
 * Non-blocking either way: this only feeds the T0 WARN-only arm of classifyT1GuardForEnqueue.
 */
export function tierCheckDisagreesAt(repo, headSha, ghFn = gh) {
  try {
    // t/4939: same -F-forces-POST trap as fetchGuardRun (t1-approval-at-head.mjs) -- needs -X GET.
    const out = JSON.parse(ghFn(['api', '-X', 'GET', `repos/${repo}/commits/${headSha}/check-runs`, '-F', 'check_name=tier-check']));
    const runs = (out.check_runs ?? []).filter((r) => r.app?.slug === 'github-actions' && r.status === 'completed');
    if (!runs.length) return { disagrees: false, lookupError: false };
    return { disagrees: pickAuthoritativeGuardRun(runs)?.conclusion === 'failure', lookupError: false };
  } catch (err) {
    console.warn(
      `WARN: enqueue-pr could not look up tier-check's check run on ${repo} at ${headSha} ` +
      `(${err?.message ?? 'API error'}). Treating tier-check as unknown, not as agreeing; continuing (WARN-only arm).`,
    );
    return { disagrees: false, lookupError: true, error: err };
  }
}

function enqueueViaMutation(repo, prNumber, headSha, ghFn = gh) {
  const nodeId = ghFn(['pr', 'view', String(prNumber), '-R', repo, '--json', 'id', '-q', '.id']).trim();
  const mutation =
    'mutation($pullRequestId:ID!,$headSha:GitObjectID!){enablePullRequestAutoMerge(input:{' +
    'pullRequestId:$pullRequestId,mergeMethod:SQUASH,expectedHeadOid:$headSha}){pullRequest{autoMergeRequest{mergeMethod}}}}';
  ghFn(['api', 'graphql', '-f', `query=${mutation}`, '-f', `pullRequestId=${nodeId}`, '-f', `headSha=${headSha}`]);
}

/**
 * PURE. The one-line PR comment that attributes a hand enqueue, or null when --by was not given
 * (the sweeps pass none: their actor is the bot). `by` is a collaborator id, printed as written.
 */
export function attributionComment({ by, headSha, state, at = new Date().toISOString() }) {
  const who = typeof by === 'string' ? by.trim() : '';
  if (!who) return null;
  return `enqueue-pr: run by ${who} at ${at} on head ${String(headSha).slice(0, 9)} (${state}).`;
}

/** Posts attributionComment on the PR. Best effort: a failure WARNs and never undoes the enqueue. */
export function postAttributionComment(repo, prNumber, { by, headSha, state }, ghFn = gh) {
  const body = attributionComment({ by, headSha, state });
  if (!body) return false;
  try {
    ghFn(['pr', 'comment', String(prNumber), '-R', repo, '--body', body]);
    return true;
  } catch (err) {
    console.warn(`WARN: enqueue-pr could not post the attribution comment on #${prNumber} on ${repo} (${err?.message ?? err}); the enqueue itself stands. Say who ran it on the ticket.`);
    return false;
  }
}

/**
 * PURE (t/944). The PR comment that records a hold override. `by` is a collaborator id, printed as written;
 * without one it says so. `labelOutcome`: 'removed' | 'already_gone' | { failed: <short reason> }.
 */
export function holdOverrideComment({ by, headSha, state, labelOutcome }) {
  const who = typeof by === 'string' && by.trim() ? by.trim() : 'unknown (--by was not given)';
  const head = `enqueue-pr: hold overridden by ${who} at ${String(headSha)}.`;
  if (labelOutcome === 'removed') return `${head} The arm succeeded (${state}), so \`${NO_AUTO_ENQUEUE_LABEL}\` was removed in the same run.`;
  if (labelOutcome === 'already_gone') return `${head} The arm succeeded (${state}); \`${NO_AUTO_ENQUEUE_LABEL}\` was already gone.`;
  const why = String(labelOutcome?.failed ?? 'unknown error').split('\n')[0].slice(0, 160);
  return `${head} The arm succeeded (${state}), but \`${NO_AUTO_ENQUEUE_LABEL}\` could NOT be removed (${why}). Remove it by hand: a sweep disarms a PR that still carries it.`;
}

/**
 * t/944: after --override-hold armed a PR (state 'queued' or 'armed_waiting'), remove the label and say so on the PR.
 * Called ONLY after the arm was read back as successful, so a failed arm leaves the label. Best effort throughout: the arm already
 * happened, so a failed label removal or comment WARNs and never throws or undoes it. A 404 on the removal means the
 * label was already gone (the author removed it meanwhile), which is fine. Returns { labelOutcome, commented }.
 */
export function releaseHold(repo, prNumber, { by, headSha, state }, ghFn = gh) {
  let labelOutcome = 'removed';
  try {
    ghFn(['api', '-X', 'DELETE', `repos/${repo}/issues/${prNumber}/labels/${NO_AUTO_ENQUEUE_LABEL}`]);
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err);
    if (/HTTP 404|Label does not exist|Not Found/i.test(msg)) {
      labelOutcome = 'already_gone';
    } else {
      labelOutcome = { failed: msg };
      console.warn(`WARN: enqueue-pr armed #${prNumber} on ${repo} under --override-hold but could not remove \`${NO_AUTO_ENQUEUE_LABEL}\` (${msg.split('\n')[0]}); the arm stands. Remove the label by hand, or a sweep will disarm the PR.`);
    }
  }
  if (!(typeof by === 'string' && by.trim())) {
    console.warn(`WARN: enqueue-pr: --override-hold was used on #${prNumber} on ${repo} without --by, so the override is not attributed to a collaborator id on the PR.`);
  }
  let commented = false;
  try {
    ghFn(['pr', 'comment', String(prNumber), '-R', repo, '--body', holdOverrideComment({ by, headSha, state, labelOutcome })]);
    commented = true;
  } catch (err) {
    console.warn(`WARN: enqueue-pr could not post the hold-override comment on #${prNumber} on ${repo} (${err?.message ?? err}); the arm stands. Say who overrode the hold on the ticket.`);
  }
  return { labelOutcome, commented };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Arms auto-merge on a PR and verifies it actually took — either by entering the queue
 * directly, or by leaving autoMergeRequest set so it enters once required checks pass
 * (t/4768). Falls back to the direct GraphQL mutation only on a genuine silent miss (no
 * autoMergeRequest at all). Throws (never silently returns ok:false) if even the fallback
 * doesn't result in the PR being queued or armed.
 */
/** t/2086: the text of the refusal, and the reason code the sweeps list as one only a person can clear. */
export const CONFLICTING_TEXT = 'PR is CONFLICTING: reviews cannot re-trigger merge-approval; merge main and push';

/**
 * t/2086 PURE. GitHub starts no pull_request-family workflow on a PR that conflicts with its base, so a review posted on one never
 * re-triggers merge-approval and the check stays at its last (failed) run; the window refusal that followed said the wrong thing.
 * CONFLICTING refuses. MERGEABLE, UNKNOWN (GitHub has not computed it yet) and anything unreadable do not: the later checks decide.
 */
export function conflictVerdict(mergeable) {
  return String(mergeable ?? '').toUpperCase() === 'CONFLICTING'
    ? { allow: false, reason: 'pr_conflicting', detail: CONFLICTING_TEXT }
    : { allow: true, reason: String(mergeable ?? '').toUpperCase() === 'MERGEABLE' ? 'mergeable' : 'unknown' };
}

/** t/2086: one read of the PR's mergeable state; UNKNOWN is read once more after `sleepMs`. A failed read WARNs and returns null (proceed as before). */
export async function readMergeable(repo, prNumber, { gh: ghFn = gh, sleepMs = 5000, wait = sleep } = {}) {
  const read = () => JSON.parse(ghFn(['pr', 'view', String(prNumber), '-R', repo, '--json', 'mergeable'])).mergeable ?? null;
  try {
    let m = read();
    if (String(m ?? '').toUpperCase() === 'UNKNOWN') { await wait(sleepMs); m = read(); }
    return m;
  } catch (err) {
    const why = String(err?.message ?? err).split(/\r?\n/)[0];
    console.warn(`WARN: enqueue-pr could not read the mergeable state of #${prNumber} on ${repo} (${why}); the conflict check is skipped and the later checks decide (t/2086).`);
    return null;
  }
}

export async function enqueuePR(repo, prNumber, { sleepMs = 5000, gh: ghFn = gh, expectedHeadOid = null, gateChangeReviewId = null, by = null, overrideHold = false, currency = checkRunningCopy, vehicle = checkLandingVehicle, budgetExemptReviewId = null, now = Date.now } = {}) {
  // t/3285: refused first, before any read: a refusal needs no current copy of anything.
  if (skippedByDequeue(prNumber)) {
    throw Object.assign(new Error(
      `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (dequeue_skipped).\n` +
      '  Goal:       never enqueue a PR with a change request, or one whose requests could not be checked, in this sweep.\n' +
      '  Problem:    the dequeue step found a change request on it, or could not read or remove it (DEQUEUE_SKIP_PRS).\n' +
      '  Location:   operations/devops/enqueue-pr.mjs (t/3285).\n' +
      "  Next Steps: read the dequeue step's line for this PR; the next sweep reads it again."), { name: 'ActionableError', reason: 'dequeue_skipped' });
  }
  // t/556: BEFORE ANY OTHER CHECK, refuse unless this running copy (this file, gate-file-change.mjs
  // and every local module they import) is origin/main's. A stale copy can lack a refusal entirely
  // (t/537#40). Fail closed: a failed fetch or read refuses. `currency` is injectable for tests only.
  const current = currency();
  if (!current?.ok) {
    throw Object.assign(new Error(currencyRefusalMessage(current ?? { reason: 'no_result', detail: 'the check returned nothing' })), {
      name: 'ActionableError', reason: current?.reason ?? 'no_result',
    });
  }
  console.log(currencyOkLine(current));

  // t/2086: a CONFLICTING PR is refused first, ahead of the vehicle and window rules, because no review can re-trigger merge-approval on it.
  const conflict = conflictVerdict(await readMergeable(repo, prNumber, { gh: ghFn, sleepMs }));
  if (!conflict.allow) {
    throw Object.assign(new Error(
      `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (${conflict.reason}).\n` +
      `  Goal:       land #${prNumber} via the merge queue.\n` +
      `  Problem:    ${conflict.detail}.\n` +
      '  Location:   operations/devops/enqueue-pr.mjs (conflictVerdict, t/2086).\n' +
      '  Next steps: merge origin/main into the branch and push (a head move voids stamps: ask the reviewers to re-approve), then rerun.'),
    { name: 'ActionableError', reason: conflict.reason });
  }

  // t/656 (replaces t/564's daily count): the landing vehicle, before the gate-file check and any
  // other PR read. Fail closed: a check that throws or returns nothing refuses. `vehicle` is
  // injectable for tests only.
  let bv;
  try {
    bv = await vehicle(repo, prNumber, { gh: ghFn, exemptReviewId: budgetExemptReviewId, by });
  } catch (err) {
    bv = { allow: false, reason: 'vehicle_read_failed', detail: `the vehicle check threw: ${err?.message ?? err}` };
  }
  if (!bv?.allow) {
    const verdict = bv ?? { allow: false, reason: 'vehicle_read_failed', detail: 'the vehicle check returned nothing' };
    throw Object.assign(new Error(vehicleRefusalMessage({ repo, prNumber, verdict })), {
      name: 'ActionableError', reason: verdict.reason, vehicle: verdict,
    });
  }
  console.log(vehicleOkLine({ repo, prNumber, verdict: bv }));

  const prMeta = JSON.parse(ghFn(['pr', 'view', String(prNumber), '-R', repo, '--json', 'headRefOid,body,isDraft,labels,baseRefName']));
  const headSha = prMeta.headRefOid;
  const tier = extractTier(prMeta.body);
  // t/564 (Second Opinion on #5473, C), kept for t/656: the vehicle (and any budget-exempt review) was
  // judged on the head the vehicle check read. Refuse if the head this enqueue pins is a different one.
  if (bv.pr && bv.pr.headRefOid !== headSha) {
    const verdict = { allow: false, reason: 'vehicle_read_failed',
      detail: `the head moved between the vehicle check (${String(bv.pr.headRefOid).slice(0, 9)}) and the enqueue read (${String(headSha).slice(0, 9)}); rerun` };
    throw Object.assign(new Error(vehicleRefusalMessage({ repo, prNumber, verdict })), { name: 'ActionableError', reason: verdict.reason, vehicle: verdict });
  }

  // t/73: a caller that verified the approval at a specific head pins the enqueue to it. Both
  // arming paths below already pass `headSha` (`--match-head-commit`, `expectedHeadOid`), so
  // refusing here when the head moved keeps them pinned to the APPROVED head, not just the
  // current one.
  if (expectedHeadOid && headSha !== expectedHeadOid) {
    throw new Error(
      `enqueue-pr: refusing #${prNumber} on ${repo} -- head moved from ${expectedHeadOid} to ${headSha}.\n` +
      '  Goal:       enqueue the PR at the head its approval and checks were verified on.\n' +
      '  Problem:    a new commit was pushed after the caller checked the PR.\n' +
      '  Location:   operations/devops/enqueue-pr.mjs (expectedHeadOid pin, t/73).\n' +
      '  Next steps: none for a sweep (the next run re-checks the new head); by hand, rerun after re-approval.',
    );
  }

  // t/132: `no-auto-enqueue` is a hold (the author will push more, or a Dependabot PR is held until a person has read the commits). Refuse unless --override-hold; an
  // override is WARNed. Before any other read, so a held PR costs no further API calls.
  const hold = holdLabelVerdict({ labels: prMeta.labels, overrideHold });
  if (hold.reason === 'labels_unreadable') {
    console.warn(`WARN: enqueue-pr could not read the labels of #${prNumber} on ${repo}; refusing rather than risk arming a held PR.`);
  }
  if (!hold.allow) {
    throw new Error(
      `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (${hold.reason}).\n` +
      `  Goal:       land #${prNumber} via the merge queue.\n` +
      `  Problem:    ${hold.reason === 'labels_unreadable'
        ? 'the PR\'s labels could not be read, so a `no-auto-enqueue` hold cannot be ruled out.'
        : `the PR carries \`${NO_AUTO_ENQUEUE_LABEL}\`: it is a hold. Its author intends to push more, or (a Dependabot PR) it is held until a person has read the commits.`}\n` +
      '  Location:   operations/devops/enqueue-pr.mjs (holdLabelVerdict, t/132).\n' +
      `  Next steps: ask the author whether the head is final (for a Dependabot PR, read its commits); whoever has done so removes the label. Only if they confirm and cannot, rerun with --override-hold.`,
    );
  }
  if (hold.warn) console.warn(`WARN: ${hold.warn} (#${prNumber} on ${repo}, head ${headSha})`);

  // t/3162 (PI D-259): a young, one-ticket, small area train waits up to 2 hours so a second small ticket can join. An approval does not lift it.
  const wait = smallTrainWait({ pr: bv.pr, nowMs: now(), readFiles: () => readFileCounts(repo, prNumber, ghFn), wasQueued: () => readWasQueued(repo, prNumber, ghFn) });
  for (const line of wait.warns) console.warn(`WARN: enqueue-pr: #${prNumber} on ${repo}: ${line}.`);
  for (const line of wait.logs) console.log(`enqueue-pr: #${prNumber} on ${repo}: ${line}`);
  if (wait.hold) {
    throw new Error(
      `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (small_single_ticket_train).\n` +
      `  Goal:       land #${prNumber} via the merge queue.\n` +
      `  Problem:    this area train carries one ticket (${wait.ticket}) and ${wait.lines} changed lines, and was opened less than 2 hours ago (D-259: small changes wait to be grouped).\n` +
      '  Location:   operations/devops/enqueue-pr.mjs (smallTrainWait, t/3162).\n' +
      `  Next steps: it may enqueue at ${wait.untilText}; until then another small ticket can join this train. If it cannot wait, add an \`Urgency: <why>\` line to the PR body.`,
    );
  }

  // t/537: a PR that changes a workflow or a gate script is refused, at every tier, unless a
  // Tech Lead or Security reviewer-App approval bound to this head is named. Read from the API;
  // unreadable is a refusal. Before any guard read, so nothing the PR's own checks say matters.
  const changed = fetchChangedFiles(repo, prNumber, ghFn);
  if (changed.error) console.warn(`WARN: enqueue-pr could not read the changed files of #${prNumber} on ${repo} (${changed.error.message ?? changed.error}); refusing.`);
  const override = gateChangeReviewId == null ? null : fetchReview(repo, prNumber, gateChangeReviewId, ghFn);
  if (override?.error) console.warn(`WARN: enqueue-pr could not read review ${gateChangeReviewId} on #${prNumber} (${override.error.message ?? override.error}); refusing.`);
  // t/2058: a named gate-change review at an EARLIER head counts at this head when the delta since it is PROVEN test-only and gate-free (approval-carry-over.mjs; unreadable = not carried).
  if (override?.review && override.review.commit_id && override.review.commit_id !== headSha) {
    const c = carryApprovals({ reviews: [override.review], headSha, prCommits: readPrCommitsViaGh(repo, prNumber, ghFn)?.shas ?? null, mergeShas: readPrCommitsViaGh(repo, prNumber, ghFn)?.mergeShas ?? null, compareFn: (base, head) => compareViaGh(repo, base, head, ghFn), reviewerLogin: REVIEWER_APP_REST_LOGIN });
    override.review = c.reviews[0];
    for (const line of carryRecordLines(c.carried)) console.log(`enqueue-pr: #${prNumber} on ${repo}: ${line}`);
    for (const r of c.refused) console.warn(`WARN: enqueue-pr: the named review ${r.id} at ${String(r.from).slice(0, 9)} was not carried to ${headSha.slice(0, 9)}: ${r.why}`);
  }
  // t/559: a package.json whose `scripts` changed (or could not be read) at the PR's merge base or head is a gate change too.
  // enqueue-pr and merge-approval feed the same gateFileChangeVerdict from the same scriptsGatePaths helper.
  const scripts = changed.error ? { paths: [], error: null } : fetchScriptsGatePaths(repo, prMeta.baseRefName ?? 'main', headSha, changed.entries, ghFn);
  if (scripts.error) console.warn(`WARN: enqueue-pr could not read a package.json of #${prNumber} on ${repo} (${scripts.error.message ?? scripts.error}); treating every changed package.json as a scripts change.`);
  let gateVerdict = gateFileChangeVerdict({ files: changed, headSha, override, scriptsPaths: scripts.paths });
  // t/2864: no review named, so look for the TL or Security gate approval at this exact head. Only for a hand enqueue (--by): the sweeps pass no --by and keep skipping gate files.
  let found = null;
  if (gateVerdict.reason === 'gate_files_no_override' && typeof by === 'string' && by.trim()) {
    const listed = fetchGateReviewInputs(repo, prNumber, ghFn);
    if (listed.error) console.warn(`WARN: enqueue-pr could not list the reviews and comments of #${prNumber} on ${repo} to find a gate review (${listed.error.message ?? listed.error}); refusing.`);
    const pick = listed.error ? null : pickGateReview({ reviews: listed.reviews, comments: listed.comments, headSha, blockingAssociations: BLOCKING_REVIEW_ASSOCIATIONS, farFuturePush: FAR_FUTURE_PUSH });
    found = pick?.review ?? null;
    const none = !pick ? 'The reviews or comments could not be listed to find a gate review.'
      : pick.outstanding.length ? `No review is looked up while a change request is outstanding, from: ${pick.outstanding.join(', ')}.`
        : `No usable "Approved (Tech Lead):" or "Approved (Security):" review was found at ${String(headSha).slice(0, 9)} (one withdrawn by a later review or comment is not usable; do not pass its id either).`;
    gateVerdict = found
      ? gateFileChangeVerdict({ files: changed, headSha, override: { review: found, error: null }, scriptsPaths: scripts.paths })
      : { ...gateVerdict, detail: none };
  }
  // t/3118: a NAMED review releases nothing while any role's change request is outstanding, at every tier, or once it has been withdrawn (the lookup's rules;
  // at T0 nothing later checks either). The named review is judged itself: no other review is put in its place.
  if (gateChangeReviewId != null && gateVerdict.reason === 'gate_files_overridden') {
    const listed = fetchGateReviewInputs(repo, prNumber, ghFn);
    if (listed.error) console.warn(`WARN: enqueue-pr could not list the reviews and comments of #${prNumber} on ${repo} to check the named review (${listed.error.message ?? listed.error}); refusing.`);
    const why = listed.error ? 'the reviews and comments could not be listed to check for change requests and withdrawals' : (() => {
      const { outstanding } = pickGateReview({ reviews: listed.reviews, comments: listed.comments, headSha, blockingAssociations: BLOCKING_REVIEW_ASSOCIATIONS, farFuturePush: FAR_FUTURE_PUSH });
      if (outstanding.length) return `a change request is outstanding, from: ${outstanding.join(', ')}`;
      return approvalWithdrawn(override.review, { reviews: listed.reviews, comments: listed.comments }) ? 'a later review or comment naming its role withdraws it' : null;
    })();
    if (why) gateVerdict = { ...gateVerdict, allow: false, reason: 'override_invalid', detail: why };
  }
  if (gateVerdict.allow && gateVerdict.reason === 'gate_files_overridden' && !(typeof by === 'string' && by.trim())) {
    throw new Error(
      `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (override_without_by).\n` +
      `  Goal:       land #${prNumber} via the merge queue.\n` +
      '  Problem:    --gate-change-review was given without --by, so the override cannot be attributed.\n' +
      '  Location:   operations/devops/enqueue-pr.mjs (t/537).\n' +
      '  Next steps: rerun with --by=<your collaborator id>.',
    );
  }
  if (!gateVerdict.allow) throw new Error(gateFileRefusalMessage({ repo, prNumber, headSha, verdict: gateVerdict }));
  if (gateVerdict.reason === 'gate_files_overridden') {
    console.log(`GATE-CHANGE-OVERRIDE repo=${repo} pr=${prNumber} head=${headSha} review=${found ? found.id : gateChangeReviewId} approver="${gateVerdict.role}" by=${by.trim()} source=${found ? 'discovered' : 'named'} ` +
      `at=${new Date().toISOString()} files=${gateVerdict.gateFiles.join(',')}`);
  }

  // t/534 part A: the approval is decided HERE, from the PR's reviews and comments read from the
  // API at this head, by the guard's own predicate (approvalFromApiVerdict). No check run is read
  // for the decision: the `t1-approval-guard` row on the PR is display only (Security condition 3).
  // T0 is exempt, so nothing is read for it. T2 needs the same reviewer-App review as T1 (TL ruling,
  // Lead t/534; merge-approval does the same).
  const needsApproval = !prMeta.isDraft && tier !== 'T0';
  const inputs = needsApproval ? fetchApprovalInputs(repo, prNumber, headSha, ghFn) : null;
  // A tier-check lookup error is non-blocking: tierCheckDisagreesAt already WARNed (t/4950).
  const tierCheckDisagreesOnT0 = tier === 'T0' ? tierCheckDisagreesAt(repo, headSha, ghFn).disagrees : false;
  const verdict = approvalFromApiVerdict({ tier, isDraft: prMeta.isDraft, headSha, inputs, tierCheckDisagreesOnT0 });

  if (verdict.reason === 'approval_lookup_error') {
    console.warn(
      `WARN: enqueue-pr could not read the reviews, comments or commits of #${prNumber} on ${repo} ` +
      `at ${headSha} (${verdict.detail}). Refusing rather than risk arming an unapproved T1 PR.`,
    );
    throw new Error(
      `enqueue-pr: refusing #${prNumber} on ${repo} -- could not verify the approval at ${headSha}.\n` +
      '  Goal:       land the PR only once an approval at this head is confirmed from the API.\n' +
      `  Problem:    ${verdict.detail}.\n` +
      '  Location:   operations/devops/enqueue-pr.mjs (fetchApprovalInputs, t/534).\n' +
      '  Next steps: check gh auth / API rate limits, then rerun.',
    );
  }

  if (verdict.warn) console.warn(`WARN: ${verdict.warn} (#${prNumber} on ${repo}, head ${headSha})`);
  if (!verdict.allow) {
    throw new Error(
      `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (${verdict.reason}).\n` +
      `  Goal:       land #${prNumber} via the merge queue.\n` +
      `  Problem:    ${verdict.reason === 'draft'
        ? 'the PR is still a draft.'
        : verdict.reason === 'no_tier_line'
        ? `the PR body has no \`Tier:\` first line, so it is not enqueued (${verdict.detail}).`
        : `the approval read from the API at ${headSha} is ${verdict.reason}${verdict.detail ? ` (${verdict.detail})` : ''}, ` +
          `and the declared tier (${tier ?? 'none'}) requires one.`}\n` +
      '  Location:   operations/devops/enqueue-pr.mjs (approvalFromApiVerdict, t/534).\n' +
      '  Next steps: get a reviewer-App `Approved (<role>):` review on this exact head from a role ' +
      'other than the branch owner, resolve any changes-request, then rerun. This is the same incident class as #4648/#3343/#3364.',
    );
  }

  // t/752: the Design gate, at every tier: a user-facing PR arms only after Design passes it
  // (docs/review-routing.md). The same helper the sweeps and merge-approval call (design-gate.mjs).
  // Read from the API at this head; an unreadable input refuses (fail closed).
  const filesTruncated = changed.listedCount !== changed.expectedCount;
  const mayBeUserFacing = designGateVerdict({ files: changed.paths, filesTruncated, reviews: [], comments: [], reviewerAppLogin: REVIEWER_APP_REST_LOGIN, headSha });
  if (mayBeUserFacing.applies) {
    const di = mayBeUserFacing.paths.length === 0 ? { error: null, reviews: [], comments: [], pushedAtMs: null } : fetchDesignGateInputs(repo, prNumber, headSha, ghFn);
    if (di.error) console.warn(`WARN: enqueue-pr could not read the Design gate inputs of #${prNumber} on ${repo} at ${headSha} (${di.error.message ?? di.error}); refusing.`);
    const design = di.error
      ? { applies: true, pass: false, reason: `the reviews, comments or check runs could not be read (${di.error.message ?? di.error})`, paths: mayBeUserFacing.paths }
      : designGateVerdict({ files: changed.paths, filesTruncated, reviews: di.reviews, comments: di.comments, reviewerAppLogin: REVIEWER_APP_REST_LOGIN, headSha, pushedAtMs: di.pushedAtMs });
    if (!design.pass) {
      throw new Error(
        `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (design_gate).\n` +
        `  Goal:       land #${prNumber} via the merge queue.\n` +
        `  Problem:    the PR changes user-facing files${design.paths.length ? ` (${shownPaths(design.paths)})` : ''} and the Design gate is not passed: ${design.reason}.\n` +
        '  Location:   operations/devops/enqueue-pr.mjs (designGateVerdict, t/752; docs/review-routing.md).\n' +
        `  Next steps: Design posts a reviewer-App review at ${headSha.slice(0, 9)} starting \`Approved (Design):\` or \`Design-exempt (Design): <reason>\`; a Design comment counts only after the head's push. Then rerun.`,
      );
    }
    if (design.applies) console.log(`enqueue-pr: Design gate OK for #${prNumber}: Design ${design.kind} (${shownPaths(design.paths)}).`);
  }

  // t/739 (t/739#8 gap, #5599): the one shared login arms every PR, so a hand enqueue cannot be told
  // from a raw arm on GitHub. With --by, say who ran this on the PR itself, after the arm is read back.
  const attribute = (state) => {
    // t/944: the label comes off only AFTER the arm is read back as successful, and first, so the window in which a
    // sweep could still disarm a PR that carries it is as short as possible. A merged PR has nothing left to release.
    if (hold.reason === 'hold_overridden' && (state === 'queued' || state === 'armed_waiting')) {
      releaseHold(repo, prNumber, { by, headSha, state }, ghFn);
    }
    return postAttributionComment(repo, prNumber, { by, headSha, state }, ghFn);
  };

  const before = queryQueueState(repo, prNumber, ghFn);

  let cliOutput = '';
  try {
    cliOutput = ghFn(['pr', 'merge', String(prNumber), '-R', repo, '--auto', '--squash', '--match-head-commit', headSha]);
  } catch (err) {
    cliOutput = String(err.stdout || err.message || err);
  }

  await sleep(sleepMs);
  const after = queryQueueState(repo, prNumber, ghFn);
  const afterOutcome = classifyEnqueueOutcome(after, { before });
  if (afterOutcome.state === 'merged' || afterOutcome.state === 'already_merged') {
    const sha = after.mergeCommit?.oid ?? 'unknown';
    console.log(afterOutcome.state === 'merged'
      ? `enqueue-pr: #${prNumber} on ${repo} merged directly as ${sha} (no merge queue or auto-merge on this repo).`
      : `enqueue-pr: #${prNumber} on ${repo} was already merged (${sha} at ${after.mergedAt}) before this run; nothing to do.`);
    attribute(afterOutcome.state);
    return { ok: true, usedFallback: false, state: afterOutcome.state, mergeCommit: sha, headSha };
  }
  if (afterOutcome.state === 'queued') {
    attribute('queued');
    return { ok: true, usedFallback: false, state: 'queued', headSha };
  }
  if (afterOutcome.state === 'armed_waiting') {
    console.log(
      `enqueue-pr: #${prNumber} on ${repo} is armed (mergeStateStatus: ${after.mergeStateStatus}); ` +
      'will enter the queue once required checks pass.',
    );
    attribute('armed_waiting');
    return { ok: true, usedFallback: false, state: 'armed_waiting', headSha };
  }

  console.warn(formatSilentMissWarning({ repo, prNumber, cliOutput, priorAutoMergeRequest: before.autoMergeRequest }));

  enqueueViaMutation(repo, prNumber, headSha, ghFn);
  await sleep(sleepMs);
  const afterFallback = queryQueueState(repo, prNumber, ghFn);
  const fallbackOutcome = classifyEnqueueOutcome(afterFallback);
  if (fallbackOutcome.state === 'not_armed') {
    throw new Error(
      `enqueue-pr: #${prNumber} on ${repo} is still not enqueued or armed after the GraphQL fallback.\n` +
      '  Goal:       land the PR via the merge queue.\n' +
      '  Problem:    neither the CLI arm nor the direct enablePullRequestAutoMerge mutation ' +
      'resulted in isInMergeQueue=true or a recorded autoMergeRequest.\n' +
      '  Location:   operations/devops/enqueue-pr.mjs.\n' +
      '  Next steps: check mergeStateStatus/mergeable by hand; this may be a real block ' +
      '(failing required check, conflict), not the silent-miss class.',
    );
  }

  attribute(fallbackOutcome.state);
  return { ok: true, usedFallback: true, state: fallbackOutcome.state, headSha };
}

const isCliEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCliEntry) {
  const [repo, prNumberArg, ...flags] = process.argv.slice(2);
  const flag = (name) => flags.map((f) => new RegExp(`^--${name}=(.+)$`).exec(f)).find(Boolean)?.[1] ?? null;
  const unknown = flags.filter((f) => !/^--(gate-change-review|budget-exempt-review|by)=.+$/.test(f) && f !== '--override-hold');
  if (!repo || !prNumberArg || unknown.length) {
    console.error('Usage: node operations/devops/enqueue-pr.mjs <owner>/<repo> <prNumber> [--gate-change-review=<review id>] [--budget-exempt-review=<review id>] [--by=<collaborator id>] [--override-hold]');
    process.exit(1);
  }
  runCli(repo, Number(prNumberArg), { gateChangeReviewId: flag('gate-change-review'), budgetExemptReviewId: flag('budget-exempt-review'), by: flag('by'), overrideHold: flags.includes('--override-hold') }).then(
    (code) => { process.exitCode = code; },
  );
}

/**
 * The CLI: enqueuePR, and on a wrong-vehicle refusal ONE ping to the PR's owner (t/656; library callers
 * such as the sweeps never ping). Returns the exit code. `deps` ({ enqueue, ping, log, error }) is for tests.
 */
export async function runCli(repo, prNumber, opts, deps = {}) {
  const { enqueue = enqueuePR, ping = pingVehicleRefusal, log = console.log, error = console.error, audit: auditRun = recordEnqueueRun } = deps;
  const audit = (rec) => { try { auditRun(rec); } catch (e) { error(`WARN: enqueue-pr's audit step threw (${String(e?.message ?? e).split(/\r?\n/)[0]}); the enqueue's own result stands (t/1916).`); } };
  // t/1916: one audit line per run (who ran it, at which head, with what result); a failed write only WARNs and never changes the exit code.
  try {
    const result = await enqueue(repo, prNumber, opts);
    log(JSON.stringify(result));
    audit({ repo, prNumber, result, err: null, opts, warn: error });
    return 0;
  } catch (err) {
    error(err?.message ?? err);
    if (err?.vehicle) await ping({ repo, pr: err.vehicle.pr, reason: err.reason, message: err.message, by: opts.by });
    audit({ repo, prNumber, result: null, err, opts, warn: error });
    return 1;
  }
}
