// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Enqueue T0 PRs that are green and idle but were never put in the merge queue.
//
// WHY: AGENTS.md asks authors to arm T0 PRs at creation, and they often don't. Over the
// five days after the merge queue launched, 9 T0 PRs waited 1-14h (about 35h in total)
// with green checks and nothing enqueued (e.g. #4077-#4084, ~3h each). This sweep does
// the arming: it runs as the GitHub App (GITHUB_TOKEN-initiated auto-merge never entered
// the queue, see dependabot-enqueue-sweep.mjs) and enqueues through enqueue-pr.mjs,
// which pins the head and verifies queue entry.
//
// A PR is enqueued only when ALL of these hold (PI decision, 2026-11-02):
//   - the body's first non-empty line declares `Tier: T0`, base is main, not a draft,
//     not already queued, not authored by Dependabot (that flow has its own sweep);
//   - no hold or opt-out label: consult-hold, joint-gv, no-auto-enqueue;
//   - not dequeued by hand at this head: when the most recent queue event is a manual
//     removal and nothing has been pushed since, someone pulled it out on purpose (usually
//     to push a fix). Re-enqueueing it merged #4561 with its old head 29s after the
//     dequeue (t/4879);
//   - no merge conflict, and every REQUIRED_GREEN context passed on the head;
//   - a `docker/base-repin-*` head is STILL a pure base-pin bump (t/309): the drift workflow
//     classifies the tier once, at PR creation, so a later push to that branch would otherwise
//     merge as T0. The head must change only taxonomy-editor/Dockerfile, and Docker's own
//     classifyRepinTier must say T0 on merge-base vs head. Anything else, or facts we can't
//     read, skips with a WARN and one comment asking for T1 review;
//   - IDLE: nothing pushed for IDLE_MINUTES. Pushing to a queued PR is refused, so an
//     author still adding commits must not be cut off. The push time is taken as the
//     earliest check-run start on the head (CI starts within seconds of a push; GitHub's
//     commit pushedDate is deprecated and usually null).
//
// Pure core (`selectT0Candidates`) is unit-tested in t0-enqueue-sweep.test.mjs.
//
//   GH_TOKEN=<app token> node operations/devops/t0-enqueue-sweep.mjs <owner>/<repo> [--dry-run]

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { enqueuePR } from './enqueue-pr.mjs';
import { checkVerdict, classifyEnqueueFailure, disarmViaGraphql, pendingCheckNames } from './dependabot-enqueue-sweep.mjs';
// t/602, kept for t/656: the refusals that mean "land it on the right vehicle" are the policy working,
// logged as skips, never a failed sweep (landing-vehicle.mjs ROUTE_REASONS, the set enqueue-pr pings).
import { classifyBranch, readMergeApprovalRuns, trainArea, ROUTE_REASONS as BUDGET_SKIP_REASONS } from './landing-vehicle.mjs';
import { liftDiagLine, trainWindowSkipReason } from './train-window.mjs';
import { liveEnqueueVerdict, readLivePR, skippedByDequeue } from './live-pr-state.mjs';
import { ejectedBatchVerdict, listMergeGroupRuns, listRunJobs, readJobLog } from './ejected-batch.mjs';
import { allContextsFor } from './pr-contexts.mjs';
import { designGateVerdict } from './design-gate.mjs';
import { latestRoleVerdicts, requiresRefusalText, requiresVerdict } from './role-review-verdicts.mjs';
import { BRANCH_PREFIX as REPIN_BRANCH_PREFIX, classifyRepinTier } from './docker/repin-tier.mjs';

// t/309: the one file a re-pin PR may touch (check-base-pin-drift.yml's DOCKERFILE).
export const REPIN_DOCKERFILE = 'taxonomy-editor/Dockerfile';
export const REPIN_COMMENT_MARKER = '<!-- t0-sweep-repin-not-t0:';

export function isRepinBranch(headRefName) {
  return typeof headRefName === 'string' && headRefName.startsWith(REPIN_BRANCH_PREFIX);
}

/**
 * PURE (t/309). Is a re-pin PR's CURRENT head still a pure base-pin bump? `files` is the PR's
 * changed-file list; `beforeText`/`afterText` are REPIN_DOCKERFILE at the merge base and at the
 * head. Docker's classifyRepinTier only sees the Dockerfile, so an extra changed file (a script,
 * a workflow) is checked here first. Never duplicates classifyRepinTier's line rules.
 * @returns {{tier:'T0'|'T1', reason:string}}
 */
export function repinTierCheck({ files, beforeText, afterText }) {
  const list = files ?? [];
  if (list.length !== 1 || list[0] !== REPIN_DOCKERFILE) {
    return { tier: 'T1', reason: `changes ${list.length} file(s) (${list.slice(0, 5).join(', ')}${list.length > 5 ? ', ...' : ''}), want only ${REPIN_DOCKERFILE}` };
  }
  if (typeof beforeText !== 'string' || typeof afterText !== 'string') {
    return { tier: 'T1', reason: `could not read ${REPIN_DOCKERFILE} at both merge base and head` };
  }
  return classifyRepinTier(beforeText, afterText);
}

export const IDLE_MINUTES = 15;
export const REQUIRED_CONTEXTS = ['ci-gate', 'CodeQL Analysis', 'joint-gv-guard', 'consult-hold-guard'];
// Same shared reviewer App account every other review-reading guard uses (ci.yml,
// t1-approval-guard.yml, tier-check.yml use REST and see 'ai-triad-reviewer-jpsnover[bot]') --
// every role reviews through this one GitHub account (t/4952 gap 2). This sweep reads reviews
// and comments through GraphQL, not REST, and GraphQL's `author.login` omits the `[bot]` suffix
// entirely (confirmed live: a REST login of 'ai-triad-reviewer-jpsnover[bot]' comes back from
// GraphQL as plain 'ai-triad-reviewer-jpsnover') -- using the REST-style constant here would
// silently match nothing and disable both new skips with no error.
export const REVIEWER_APP_LOGIN = 'ai-triad-reviewer-jpsnover';
export const BLOCKING_LABELS = ['consult-hold', 'joint-gv', 'no-auto-enqueue'];

/** PURE. True when the first non-empty line of a PR body declares Tier: T0 (AGENTS.md format). */
export function declaresT0(body) {
  const first = String(body ?? '').split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  return /^\s*Tier:\s*T0\b/i.test(first);
}

// t/440: a PR with no `Tier:` line at all is skipped by every tier sweep, and nothing told its
// author (seen on #5168, #5167, #5166, #5116, #5147, #5150). The sweep now posts one comment per
// head asking for the line. A PR that declares T1 or T2 is not missing anything: no comment.
export const TIER_NUDGE_MARKER = '<!-- t0-sweep-missing-tier:';

/** PURE. True when the first non-empty line declares any tier (`Tier: T0`, `T1` or `T2`). */
export function declaresAnyTier(body) {
  const first = String(body ?? '').split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  return /^\s*Tier:\s*T[012]\b/i.test(first);
}

/**
 * PURE. Whether the sweep should ask this PR's author for a Tier line. Only same-repo,
 * non-draft, non-Dependabot PRs on main with no Tier line on line 1. Forks fail closed (no
 * comment), the same way sharedSkipReason treats an unknown fork status.
 */
export function needsTierNudge(pr) {
  if (pr.isCrossRepository !== false) return false;
  if (pr.isDraft) return false;
  if (/dependabot/i.test(pr.author ?? '')) return false;
  if (pr.baseRefName !== 'main') return false;
  return !declaresAnyTier(pr.body);
}

/** PURE. The once-per-head marker for the missing-Tier comment. */
export function tierNudgeMarker(headRefOid) {
  return `${TIER_NUDGE_MARKER}${headRefOid} -->`;
}

/** PURE. Earliest check-run start on the head, as a push-time proxy; null when unknown. */
export function headPushedAt(contexts) {
  const starts = (contexts ?? []).map((c) => Date.parse(c.startedAt ?? '')).filter((t) => !Number.isNaN(t));
  return starts.length ? Math.min(...starts) : null;
}

/**
 * PURE. The manual dequeue still holding this PR out of the queue, or null. `queueEvents` are
 * the PR's Added/RemovedFromMergeQueue timeline events, oldest first. Only the most recent
 * one counts: a later re-add (by a human) ends the hold. A push after the removal ends it too,
 * since the author has delivered the fix. Push time unknown counts as no push (fails closed).
 */
export function manualDequeueHold(queueEvents, pushedMs) {
  const h = queueRemovalHold(queueEvents, pushedMs);
  return h && h.kind === 'dequeued' ? { removedAt: h.removedAt, actor: h.actor } : null;
}

/**
 * PURE (t/2096, TL p/9#1727). The same hold, widened: a PR removed from the queue by a person (kind 'dequeued', reason manual) OR by
 * github-merge-queue[bot] (kind 'ejected': failed_checks, a merge conflict, ... any reason but 'merged') stays out until a NEW HEAD is
 * pushed. An ejection at the same head would fail the same way on the next try (#6822: removed 05:19:42Z for failed_checks, re-enqueued
 * 53 s later at the same head). `queueEvents` is the PR's Added/RemovedFromMergeQueue timeline, oldest first; only the latest event
 * counts, a push after the removal ends the hold, an unknown push time counts as no push (fails closed). Returns
 * { kind, removedAt, actor, reason } or null.
 */
export function queueRemovalHold(queueEvents, pushedMs) {
  const last = (queueEvents ?? []).at(-1);
  if (!last || last.type !== 'RemovedFromMergeQueueEvent') return null;
  const reason = String(last.reason ?? '').toLowerCase();
  if (reason === 'merged') return null;
  const removedMs = Date.parse(last.createdAt ?? '');
  // An unparsable removal time cannot be compared with a push, so it holds (fails closed, as the doc says); it is not "no removal".
  if (!Number.isNaN(removedMs) && pushedMs != null && pushedMs > removedMs) return null;
  return { kind: reason === 'manual' ? 'dequeued' : 'ejected', removedAt: last.createdAt, actor: last.actor ?? 'unknown', reason: last.reason ?? 'unknown' };
}

/**
 * PURE (t/2405, TL p/9#2042). The DISARM still holding this PR out of the queue, or null. #7749 was disarmed by its owner (disarm-pr.mjs) on the TL's hold; with no label on it, the sweep saw
 * an approved, green PR and enqueued it 21 minutes later. `autoMergeEvents` are the PR's AutoMergeEnabled/AutoMergeDisabled timeline events, oldest first. Only the LAST one counts:
 *   - an AutoMergeDisabled by a PERSON (disarm-pr.mjs, or the button) holds, until a later AutoMergeEnabled (an explicit re-arm: enqueue-pr.mjs) or a push after it (the author delivered a new head);
 *   - an AutoMergeDisabled by a bot (the sweeps' own disarm-then-enqueue, the merge queue) never holds: the sweeps disarm on purpose, and a PR left unarmed after a refusal must be picked up again once a
 *     person clears the refusal.
 * An unparsable time holds (fails closed); an unknown push time counts as no push. Returns { disabledAt, actor, reason } or null.
 */
export function autoMergeDisarmHold(autoMergeEvents, pushedMs) {
  const last = (autoMergeEvents ?? []).at(-1);
  if (!last || last.type !== 'AutoMergeDisabledEvent') return null;
  const actor = String(last.actor ?? '').replace(/\[bot\]$/i, '');
  if (!actor || /^ai-triad-dependabot-merge$|^github-merge-queue$|^dependabot$|^github-actions$/i.test(actor)) return null;
  const at = Date.parse(last.createdAt ?? '');
  if (!Number.isNaN(at) && pushedMs != null && pushedMs > at) return null;
  return { disabledAt: last.createdAt, actor: last.actor, reason: last.reason ?? 'unknown' };
}

/**
 * PURE (t/2405). One search node's auto-merge timeline (AutoMergeEnabled / AutoMergeDisabled) as autoMergeEvents, oldest first, from the SAME timeline read as queueEventsOf. Kept apart from queueEvents on
 * purpose: queueRemovalHold looks at the LAST queue event, which a mixed list would break. null when the timeline was not read (never []), as for queueEventsOf.
 */
export function autoMergeEventsOf(node) {
  const nodes = node?.timelineItems?.nodes;
  if (!Array.isArray(nodes)) return null;
  return nodes.filter((e) => e.__typename === 'AutoMergeEnabledEvent' || e.__typename === 'AutoMergeDisabledEvent')
    .map((e) => ({ type: e.__typename, createdAt: e.createdAt, reason: e.reason ?? null, actor: e.actor?.login ?? null }));
}

/**
 * PURE (t/2096). One search node's merge-queue timeline as queueEvents, oldest first. A timeline that did not come back (no
 * `timelineItems.nodes` array) is null, which the sweeps skip with a WARN; it is NEVER [] (an empty list reads as 'clear', the
 * #6822 failure mode). A real, empty timeline is [].
 */
export function queueEventsOf(node) {
  const nodes = node?.timelineItems?.nodes;
  if (!Array.isArray(nodes)) return null;
  return nodes.filter((e) => e.__typename === 'AddedToMergeQueueEvent' || e.__typename === 'RemovedFromMergeQueueEvent')
    .map((e) => ({ type: e.__typename, createdAt: e.createdAt, reason: e.reason ?? null, actor: e.actor?.login ?? null }));
}

/**
 * PURE (t/2096). The queue-history verdict for one candidate, as one log fragment: clear | dequeued | ejected | unknown, and the timeline
 * event it relied on. 'unknown' (queueEvents === null: the timeline was not read) is a skip, never 'clear'.
 */
export function queueVerdict(pr) {
  if (pr.queueEvents === null) return { verdict: 'unknown', event: 'timeline not read' };
  const last = (pr.queueEvents ?? []).at(-1);
  const event = last ? `${last.type.replace('MergeQueueEvent', '')} ${last.createdAt}${last.reason ? ` reason=${last.reason}` : ''}${last.actor ? ` by ${last.actor}` : ''}` : 'none';
  const hold = queueRemovalHold(pr.queueEvents, headPushedAt(pr.contexts));
  return { verdict: hold ? hold.kind : 'clear', event, hold };
}

/**
 * PURE. The skip reason shared by every tier-gated enqueue sweep (T0 here, T1 in
 * t1-enqueue-sweep.mjs), or null when none applies. It covers everything except the tier's own
 * extra rule (T0: the idle window; T1: the approval at the head). `declares(body)` says whether
 * the PR declares the sweep's tier, and `tierName` names it in the skip reason. Factored out of
 * selectT0Candidates unchanged (t/73), so both sweeps apply the same fork, draft, queue, label
 * (consult-hold, joint-gv, no-auto-enqueue), manual-dequeue, conflict, review-block, Design-gate,
 * required-check and wait-for-every-check (t/403) rules. `afterConflict(pr)` is an optional
 * per-sweep rule evaluated right after the conflict check, returning a skip reason or null; the
 * T0 sweep passes its t/309 re-pin re-check there so the rule order is the same as before.
 */
export function sharedSkipReason(pr, { declares, tierName, afterConflict = null }) {
  const labels = pr.labels ?? [];
  const blocking = BLOCKING_LABELS.find((l) => labels.includes(l));
  let reason = null;
  let hold = null;
  let extra = null;
  // Security: the repo is public and `main` requires checks, not a review. A fork PR that
  // writes `Tier: T0` and goes green must never be merged with no human looking at it.
  // Same-repo branches need write access. Fails closed: an unknown value counts as a fork.
  if (pr.isCrossRepository !== false) reason = 'fork PR (never auto-enqueued; a maintainer must review and enqueue it)';
  else if (!declares(pr.body)) reason = `not declared Tier: ${tierName}`;
  else if (pr.baseRefName !== 'main') reason = `base is ${pr.baseRefName}, not main`;
  else if (pr.isDraft) reason = 'draft';
  else if (pr.isInMergeQueue) reason = 'already in merge queue';
  else if (/dependabot/i.test(pr.author ?? '')) reason = 'Dependabot PR (handled by dependabot-enqueue-sweep)';
  else if (blocking) reason = `label ${blocking}`;
  else if (pr.queueEvents === null) {
    // t/2096: an unread timeline is a skip with a WARN, never 'clear' (listOpenPRs sets null when the search returned no timeline).
    reason = 'WARN: could not read the merge-queue timeline (verdict=unknown) -- failing closed; the next pass reads it again';
  }
  else if ((hold = queueRemovalHold(pr.queueEvents, headPushedAt(pr.contexts)))) {
    reason = hold.kind === 'dequeued'
      ? `WARN: manually dequeued by ${hold.actor} at ${hold.removedAt} and nothing pushed since (push a new head, or enqueue it by hand, to release it)`
      : `WARN: removed from the merge queue by ${hold.actor} (${hold.reason}) at ${hold.removedAt} and nothing pushed since (verdict=ejected; the same head would fail the same way: push a new head, or enqueue it by hand, to release it)`;
  }
  else if ((hold = autoMergeDisarmHold(pr.autoMergeEvents, headPushedAt(pr.contexts)))) {
    reason = `WARN: auto-merge was disarmed by ${hold.actor} at ${hold.disabledAt} (${hold.reason}) and nothing pushed since (a disarm is a hold: re-arm it with enqueue-pr.mjs, or push a new head, to release it)`;
  }
  else if (pr.mergeStateStatus === 'DIRTY') reason = 'merge conflict';
  // A sweep's own rule that must run at this point in the order (T0: the t/309 re-pin re-check).
  else if (afterConflict && (extra = afterConflict(pr))) reason = extra;
  // t/4952(a): the Design gate and an active changes-request both read role-tagged review/
  // comment BODIES (role-review-verdicts.mjs), never GitHub's review `state` or
  // `reviewDecision` -- gap 2 (#4686: Design's CHANGES_REQUESTED and Quality's APPROVED, same
  // reviewer-App login, same head, GitHub kept only the latest-per-user and silently dropped
  // Design's block). Fails closed on a fetch problem, per the ticket's ask.
  else if (pr.reviewDataError) reason = 'WARN: could not fetch files/reviews/comments (or the files list was truncated) -- failing closed';
  else {
    const verdicts = latestRoleVerdicts({
      reviews: pr.reviews, comments: pr.comments, reviewerAppLogin: REVIEWER_APP_LOGIN,
      headSha: pr.headRefOid, lastPushAt: headPushedAt(pr.contexts),
    });
    const changesRequestedBy = [...verdicts.entries()].find(([, v]) => v.kind === 'changes_requested');
    // t/752: the Design gate is one helper (design-gate.mjs), shared with enqueue-pr and merge-approval.
    const design = designGateVerdict({
      files: pr.files ?? [], reviews: pr.reviews, comments: pr.comments, reviewerAppLogin: REVIEWER_APP_LOGIN,
      headSha: pr.headRefOid, pushedAtMs: headPushedAt(pr.contexts),
    });
    if (changesRequestedBy) {
      const [role, v] = changesRequestedBy;
      // Quality, p/780#46: a reviewer-App body that says "changes requested" but doesn't match
      // the strict grammar still blocks (role-review-verdicts.mjs's fail-closed backstop) --
      // flagged with a WARN here so a human notices the unrecognized shape, instead of it
      // quietly looking like an ordinary, well-formed block.
      reason = v.unparsed
        ? `WARN: changes requested by ${role} (unparsed reviewer-App body -- check its exact wording against the grammar)`
        : `changes requested by ${role}`;
    }
    else if (design.applies && !design.pass) reason = 'awaiting Design gate';
    else {
      // t/2257: a `Requires: <role>` line in the PR description (or a Tech Lead approval's) that is not met yet holds the PR at any tier, as merge-approval does: skip it here instead of enqueueing a PR the queue would refuse.
      const rq = requiresVerdict({ reviews: pr.reviews, headSha: pr.headRefOid, reviewerAppLogin: REVIEWER_APP_LOGIN, description: pr.body, includeApprovals: tierName !== 'T0' });   // same as merge-approval: at T0 only the description's own line holds the PR
      if (!rq.ok) reason = `awaiting Requires: ${requiresRefusalText(rq, pr.headRefOid)}`;
    }
  }
  if (!reason) {
    for (const name of REQUIRED_CONTEXTS) {
      const v = checkVerdict(pr.contexts, name);
      if (v !== 'success') { reason = `${name} is ${v}`; break; }
    }
    // t/403: wait for every check on the head to finish, required or not.
    const running = pendingCheckNames(pr.contexts);
    if (!reason && running.length > 0) reason = `${running.length} check(s) still running (${running.join(', ')})`;
  }
  return reason;
}

/**
 * PURE. Splits open PRs into those to enqueue now and those to skip (with the reason).
 * `waiting` lists the skipped PRs whose ONLY blocker is the idle window, with the time
 * (ms) they become eligible, so an event-triggered run can wait for them (planNextWake).
 */
export function selectT0Candidates(prs, nowMs = Date.now(), { idleMinutes = IDLE_MINUTES } = {}) {
  const enqueue = [];
  const skip = [];
  const waiting = [];
  for (const pr of prs) {
    let needsRepinComment = false;
    // t/309: re-check a re-pin branch's head, not the tier the drift workflow declared at
    // creation. No result (fetch failed, or the caller skipped it) fails closed. T0 only: a
    // re-pin PR that became T1 is exactly what the comment asks for, so the T1 sweep skips this.
    const repinSkip = (p) => {
      if (!isRepinBranch(p.headRefName) || p.repinCheck?.tier === 'T0') return null;
      if (!p.repinCheck) return `WARN: ${p.headRefName} head could not be re-classified (re-pin facts unavailable) -- failing closed`;
      needsRepinComment = true;
      return `WARN: ${p.headRefName} head is not a pure base-pin bump (${p.repinCheck.reason}); needs T1 review, not auto-enqueued`;
    };
    let reason = sharedSkipReason(pr, { declares: declaresT0, tierName: 'T0', afterConflict: repinSkip });
    if (!reason) {
      const pushed = headPushedAt(pr.contexts);
      if (pushed == null) reason = 'push time unknown (no check runs with a start time)';
      else {
        const idle = (nowMs - pushed) / 60000;
        if (idle < idleMinutes) {
          reason = `idle ${Math.floor(idle)}m < ${idleMinutes}m since last push`;
          waiting.push({ number: pr.number, eligibleAt: pushed + idleMinutes * 60000 });
        }
      }
    }
    if (!reason) reason = trainWindowSkipReason(pr, nowMs);   // t/1149: the LAST gate (same window as the T1 sweep, t/1139), so a window skip means eligible but for the window
    const tierNudge = reason && needsTierNudge(pr)
      ? { tierNudge: { headRefOid: pr.headRefOid, knownCommentBodies: (pr.comments ?? []).map((c) => c.body ?? '') } }
      : {};
    if (reason) skip.push({ number: pr.number, reason, ...(needsRepinComment ? { repinComment: { headRefOid: pr.headRefOid, reason: pr.repinCheck.reason } } : {}), ...tierNudge });
    else enqueue.push({ number: pr.number, headRefOid: pr.headRefOid, armed: pr.autoMergeRequest != null });
  }
  return { enqueue, skip, waiting };
}

/**
 * PURE. When should a run wake to sweep again? The earliest `eligibleAt` plus a small
 * margin, if that is no later than `deadlineMs`; otherwise null (stop, and leave the PR to
 * the next CI-completion trigger or the schedule).
 */
export function planNextWake(waiting, nowMs, deadlineMs, { marginMs = 20000 } = {}) {
  if (!waiting?.length) return null;
  const wake = Math.max(nowMs, Math.min(...waiting.map((w) => w.eligibleAt)) + marginMs);
  return wake <= deadlineMs ? wake : null;
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

// t/316: the open-PR search is a heavy nested query (contexts, files, reviews, comments per PR).
// At 50 PRs a page, GitHub's GraphQL gateway timed out on it as the open-PR count grew: HTTP
// 502/504 on 11 of 13 sweep runs in one hour (t/313#14). Smaller pages cut the per-request cost;
// SEARCH_MAX_PAGES keeps the same reach (300 PRs vs the old 10 x 50 = 500, far above real counts).
export const SEARCH_PAGE_SIZE = 15;
export const SEARCH_MAX_PAGES = 20;

/** PURE (t/316). True for a GitHub gateway error worth retrying: HTTP 502, 503 or 504. */
export function isTransientGatewayError(message) {
  return /\bHTTP 50[234]\b/.test(String(message ?? ''));
}

/**
 * t/316. Runs `fn`; on a transient gateway error, waits and retries, up to `delaysMs.length`
 * extra tries. Anything else, or a gateway error that outlasts the retries, is rethrown, so the
 * sweep still fails closed. `sleep` and `log` are injectable for tests.
 */
export function withGatewayRetry(fn, { delaysMs = [5000, 15000], sleep = sleepSync, log = console.log, label = 'request' } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      const msg = `${err?.message ?? err}\n${err?.stderr ?? ''}`;
      if (!isTransientGatewayError(msg) || attempt >= delaysMs.length) throw err;
      log(`WARN: ${label} hit a GitHub gateway error (${msg.match(/HTTP 50[234]/)[0]}); retrying in ${delaysMs[attempt] / 1000}s (attempt ${attempt + 2} of ${delaysMs.length + 1}). Transient, not a sweep failure.`);
      sleep(delaysMs[attempt]);
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * PURE (should-fix, t/4952#5). True when the raw GraphQL `files`/`reviews`/`comments`
 * sub-objects for one PR node are missing or truncated. `files` pages forward (first:100):
 * truncation there (`hasNextPage`) could hide the one relevant renderer file past page 1,
 * silently misreporting a user-facing PR as not user-facing. `reviews`/`comments` page
 * BACKWARD from the end (last:50): truncation there (`hasPreviousPage`) means 50+ later,
 * unrelated items could have pushed a role's still-active `Changes requested` out of the kept
 * window -- a PR with a genuine unaddressed block would then look like it has no verdict at all
 * and get enqueued. Either direction fails closed (skip with a WARN), never silently proceeds.
 */
export function hasReviewDataError({ files, reviews, comments }) {
  if (files == null || reviews == null || comments == null) return true;
  if (files.pageInfo?.hasNextPage === true) return true;
  if (reviews.pageInfo?.hasPreviousPage === true) return true;
  if (comments.pageInfo?.hasPreviousPage === true) return true;
  return false;
}

// A full-suite PR has more than 100 contexts; allContextsFor reads past the first page (#4475).
// t/2057: checkSuite{app{databaseId}} is the poster of a check run; train-window.mjs lifts the pre-close window only for a merge-approval run posted by the merge-approval App.
const CONTEXT_FIELDS = '... on CheckRun{name status conclusion startedAt checkSuite{app{databaseId}}} ... on StatusContext{context state}';

// Exported for t1-enqueue-sweep.mjs (t/73); `headRefName` is read only by the T1 self-approval check.
export function listOpenPRs(repo) {
  // t/2405: the timeline mixes queue events and auto-merge events and only the LAST of each kind counts, so `last:30` (was 10 for queue events alone): a PR would need more than 30 arm, disarm,
  // queue and dequeue events AFTER its last queue event to push that event out; the normal count is under 10. A PR that did overflow reads as 'clear' of queue history, the same as a PR with none.
  const query = `query($q:String!,$cursor:String){search(query:$q,type:ISSUE,first:${SEARCH_PAGE_SIZE},after:$cursor){
    pageInfo{hasNextPage endCursor}
    nodes{... on PullRequest{
      number body headRefOid headRefName baseRefName isDraft isInMergeQueue mergeStateStatus isCrossRepository
      author{login} labels(first:30){nodes{name}} autoMergeRequest{enabledAt}
      timelineItems(last:30,itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT,AUTO_MERGE_ENABLED_EVENT,AUTO_MERGE_DISABLED_EVENT]){nodes{
        __typename ... on RemovedFromMergeQueueEvent{createdAt reason actor{login}}
        ... on AddedToMergeQueueEvent{createdAt actor{login}}
        ... on AutoMergeEnabledEvent{createdAt actor{login}}
        ... on AutoMergeDisabledEvent{createdAt reason actor{login}}}}
      commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){pageInfo{hasNextPage endCursor} nodes{
        ${CONTEXT_FIELDS}}}}}}}
      files(first:100){pageInfo{hasNextPage} nodes{path}}
      reviews(last:50){pageInfo{hasPreviousPage} nodes{body state author{login} commit{oid} submittedAt}}
      comments(last:50){pageInfo{hasPreviousPage} nodes{body author{login} createdAt lastEditedAt}}}}}}`;
  const prs = [];
  let cursor = null;
  for (let page = 0; page < SEARCH_MAX_PAGES; page++) {
    const args = ['api', 'graphql', '-f', `query=${query}`, '-f', `q=repo:${repo} is:pr is:open base:main`];
    if (cursor) args.push('-f', `cursor=${cursor}`);
    const r = JSON.parse(withGatewayRetry(() => gh(args), { label: `open-PR search page ${page + 1}` })).data.search;
    for (const n of r.nodes) {
      const reviewDataError = hasReviewDataError(n);
      prs.push({
        number: n.number, body: n.body, headRefOid: n.headRefOid, headRefName: n.headRefName, baseRefName: n.baseRefName,
        isDraft: n.isDraft, isInMergeQueue: n.isInMergeQueue, mergeStateStatus: n.mergeStateStatus,
        isCrossRepository: n.isCrossRepository,
        author: n.author?.login ?? '', labels: n.labels.nodes.map((l) => l.name),
        autoMergeRequest: n.autoMergeRequest,
        reviewDataError,
        files: (n.files?.nodes ?? []).map((f) => f.path),
        reviews: (n.reviews?.nodes ?? []).map((rv) => ({
          body: rv.body, state: rv.state ?? null, login: rv.author?.login ?? null, commitId: rv.commit?.oid ?? null, submittedAt: rv.submittedAt,
        })),
        comments: (n.comments?.nodes ?? []).map((c) => ({
          body: c.body, login: c.author?.login ?? null, createdAt: c.createdAt, updatedAt: c.lastEditedAt ?? null,
        })),
        queueEvents: queueEventsOf(n),
        autoMergeEvents: autoMergeEventsOf(n),
        contexts: allContextsFor(repo, n.number, n.commits.nodes[0]?.commit.statusCheckRollup?.contexts, CONTEXT_FIELDS),
      });
    }
    if (!r.pageInfo.hasNextPage) break;
    cursor = r.pageInfo.endCursor;
    const warn = pageCapWarning(page + 1, r.pageInfo.hasNextPage);
    if (warn) console.log(warn);
  }
  return withMergeApprovalRuns(repo, prs);
}

/**
 * t/2259 (TL p/9#1928): for each OPEN, non-draft, same-repo area-train PR (not train/security) read the merge-approval check runs at its head over REST (one call per train, not per PR) into `pr.mergeApprovalRuns`
 * (null when the read failed: fail closed, no lift), and log one `lift-diag` line per train PR per run. The poster of the run comes from REST because GraphQL's checkSuite.app is null under an App installation token.
 * `deps` replaces the REST read and the logger in tests.
 */
export function withMergeApprovalRuns(repo, prs, { readRuns = (sha) => readMergeApprovalRuns(repo, sha, gh), log = console.log } = {}) {
  for (const pr of prs) {
    const area = trainArea(pr.headRefName);
    if (!area || area === 'security' || pr.isDraft || pr.isCrossRepository !== false || !pr.headRefOid) continue;
    try { pr.mergeApprovalRuns = readRuns(pr.headRefOid); } catch (err) {
      pr.mergeApprovalRuns = null;
      log(`WARN t/2259: could not read the merge-approval check runs of #${pr.number} over REST (${String(err?.message ?? err).split(String.fromCharCode(10))[0].slice(0, 120)}); no any-time lift for it this pass (fail closed)`);
    }
    const line = liftDiagLine(pr);
    if (line) log(line);
  }
  return prs;
}

/**
 * PURE (t/316, Quality's #5030 note). A WARN when the search stopped at SEARCH_MAX_PAGES with
 * results still unread, else null. Stopping is the safe direction (the unread PRs just aren't
 * enqueued this pass), but it must be visible rather than silent.
 */
export function pageCapWarning(pagesRead, hasNextPage, maxPages = SEARCH_MAX_PAGES, pageSize = SEARCH_PAGE_SIZE) {
  if (!hasNextPage || pagesRead < maxPages) return null;
  return `WARN: open-PR search stopped at its ${maxPages}-page cap (${maxPages * pageSize} PRs) with more results unread; PRs past the cap are not considered this pass (raise SEARCH_MAX_PAGES if open PRs really exceed it).`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// t/309: REPIN_DOCKERFILE at the merge base and at the head, for repinTierCheck. Any failure
// returns null, which selectT0Candidates turns into a fail-closed skip.
function readRepinCheck(repo, pr) {
  try {
    const mergeBase = JSON.parse(gh(['api', `repos/${repo}/compare/main...${pr.headRefOid}`, '--jq', '{sha: .merge_base_commit.sha}'])).sha;
    const read = (ref) => gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${REPIN_DOCKERFILE}?ref=${ref}`]);
    return repinTierCheck({ files: pr.files, beforeText: read(mergeBase), afterText: read(pr.headRefOid) });
  } catch (err) {
    console.log(`WARN: #${pr.number}: could not read re-pin facts (${err.message ?? err}); it will be skipped, failing closed`);
    return null;
  }
}

// t/309: one comment per head asking for T1 review. Best-effort: a failed post only WARNs,
// since the skip itself already kept the PR out of the queue.
function postRepinComment(repo, number, { headRefOid, reason }) {
  const marker = `${REPIN_COMMENT_MARKER}${headRefOid} -->`;
  try {
    const bodies = JSON.parse(gh(['api', `repos/${repo}/issues/${number}/comments?per_page=100`, '--jq', '[.[].body]']));
    if (bodies.some((b) => (b ?? '').includes(marker))) return;
    const body = [
      `**T0 sweep: not auto-enqueuing this re-pin PR (t/309).** Its head \`${headRefOid.slice(0, 9)}\` is no longer a pure base-pin bump: ${reason}.`,
      '',
      '`Tier: T0` was set when the drift workflow opened this PR. A later push changed more than the runtime `FROM` pin, so it needs a T1 review: change line 1 to `Tier: T1`, get the review, and enqueue it as usual. (Or restore the head to a pure pin bump.)',
      marker,
    ].join('\n');
    gh(['api', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]);
    console.log(`commented on #${number}: re-pin head not T0`);
  } catch (err) {
    console.log(`WARN: #${number}: could not post the re-pin T1 comment (${err.message ?? err}); the PR is still skipped`);
  }
}

/**
 * t/440: asks the author to add the missing `Tier:` line, at most once per head (found by its
 * marker), the way postGuardNudge works in t1-enqueue-sweep.mjs. `knownCommentBodies` are the
 * comments the open-PR search already fetched; when the marker is there no API call is made.
 * Otherwise it reads up to 100 comments before posting. Best-effort: a failed read or post only
 * WARNs, since the PR is skipped either way and the next sweep tries again. Returns 'posted',
 * 'already' or 'failed'.
 */
export function postTierNudge(repo, number, { headRefOid, knownCommentBodies = [] }, { ghFn = gh } = {}) {
  const marker = tierNudgeMarker(headRefOid);
  try {
    if (knownCommentBodies.some((b) => (b ?? '').includes(marker))) return 'already';
    const bodies = JSON.parse(ghFn(['api', `repos/${repo}/issues/${number}/comments?per_page=100`, '--jq', '[.[].body]']));
    if (bodies.some((b) => (b ?? '').includes(marker))) return 'already';
    const body = [
      `**Enqueue sweep (t/440): this PR has no \`Tier:\` line, so no sweep will enqueue it.** The first line of the PR body must be \`Tier: T0\`, \`Tier: T1\` or \`Tier: T2\` (AGENTS.md; the tiers are in docs/change-tiers.md).`,
      '',
      `Edit the PR description and put the tier on line 1. This is posted once per head (\`${headRefOid.slice(0, 9)}\`); nothing else is needed from you once the line is there.`,
      marker,
    ].join('\n');
    ghFn(['api', `repos/${repo}/issues/${number}/comments`, '-f', `body=${body}`]);
    console.log(`commented on #${number}: asked for a Tier line at ${headRefOid.slice(0, 9)}`);
    return 'posted';
  } catch (err) {
    console.log(`WARN: #${number}: could not post the missing-Tier comment (${err.message ?? err}); the PR is still skipped`);
    return 'failed';
  }
}

// Fetch re-pin facts only where they can change the verdict: same-repo T0 re-pin PRs whose
// review data loaded (the earlier skips in selectT0Candidates would fire first otherwise).
function withRepinChecks(repo, prs) {
  for (const pr of prs) {
    if (isRepinBranch(pr.headRefName) && pr.isCrossRepository === false && declaresT0(pr.body) && !pr.reviewDataError) {
      pr.repinCheck = readRepinCheck(repo, pr);
    }
  }
  return prs;
}

/**
 * Enqueues one selected PR (`{ number, headRefOid, armed }`) and reports what happened:
 * 'enqueued', 'skipped' (the live re-read said no, or enqueue-pr refused its landing vehicle, t/602/t/656), 'raced' (the PR moved on by itself while
 * enqueuing) or 'failed'. Shared by the T0 and T1 sweeps (t/73); moved out of `sweep` unchanged.
 * `enqueueOpts` is passed to enqueuePR (the T1 sweep pins `expectedHeadOid`). `deps` replaces the
 * live read, the enqueue call and `gh` in tests.
 */
export async function enqueueOne(repo, pr, { enqueueOpts, deps = {}, humanReasons = [] } = {}) {
  const { readLive = readLivePR, enqueue = enqueuePR, ghFn = gh } = deps;
  // t/656 (SO p/136#75): an incident PR's vehicle check reads its ticket from the local Interweave
  // daemon, which an Actions runner doesn't have, so the sweep would fail it as vehicle_read_failed on
  // every run. Incident PRs are enqueued by hand with enqueue-pr.mjs; the sweeps skip them.
  if (classifyBranch(pr.headRefName).kind === 'incident') {
    console.log(`skip #${pr.number}: an incident PR (${pr.headRefName}) is enqueued by hand with enqueue-pr.mjs, never by a sweep (t/656)`);
    return 'skipped';
  }
  // t/3285: before the disarm, so it keeps whatever state it has.
  if (skippedByDequeue(pr.number)) {
    console.log(`skip #${pr.number}: the dequeue step could not check it this run (t/3285)`);
    return 'skipped';
  }
  // Search results lag: re-read the PR directly right before acting (see live-pr-state.mjs).
  const before = liveEnqueueVerdict(readLive(repo, pr.number), pr.headRefOid);
  if (!before.ok) {
    console.log(`skip #${pr.number} at enqueue time: ${before.reason}` +
      (before.raced ? '' : ' (WARN: will retry on the next sweep)'));
    return 'skipped';
  }
  try {
    // An arm that never reached the queue (the silent-miss class, t/4740) is a no-op to
    // re-arm, so clear it first.
    // t/600: disarm through GraphQL; no `gh pr merge` outside enqueue-pr.mjs (Security p/131#66).
    if (pr.armed) disarmViaGraphql(repo, pr.number, ghFn);
    const result = enqueueOpts ? await enqueue(repo, pr.number, enqueueOpts) : await enqueue(repo, pr.number);
    console.log(`enqueued #${pr.number} (${JSON.stringify(result)})`);
    return 'enqueued';
  } catch (err) {
    // The PR may have moved on in the seconds since the check above (merged by the queue,
    // queued by its author, closed). That is a race, not a failure.
    const after = liveEnqueueVerdict(readLive(repo, pr.number), pr.headRefOid);
    if (after.raced) {
      console.log(`skip #${pr.number}: ${after.reason} while enqueuing (race, not a failure): ${err.message ?? err}`);
      return 'raced';
    }
    // t/602: a budget refusal is the budget working, not a failed sweep. The PR waits for the next
    // day's slots (the 12:00Z/18:00Z budget report already names it to its owner) and stays unarmed
    // (t/600: never re-arm). Every other refusal and failure still fails the job.
    const c = classifyEnqueueFailure(err);
    // t/3162: the small-change wait ends by itself (2 hours from the PR being opened), so a later sweep enqueues it.
    if (c.kind === 'policy' && c.reason === 'small_single_ticket_train') {
      console.log(`skip #${pr.number}: waiting to be grouped (${c.reason}); a later sweep enqueues it`);
      return 'skipped';
    }
    if (c.kind === 'policy' && BUDGET_SKIP_REASONS.includes(c.reason)) {
      console.log(`skip #${pr.number}: not on a landing vehicle (${c.reason}); land it on an area train (t/656)`);
      return 'skipped';
    }
    // t/907: a refusal only a person can clear (the caller lists the reasons, e.g. gate_files_no_override,
    // which needs a TL/Security --gate-change-review) is a per-PR skip, not a failed sweep. Opt-in:
    // a caller that passes no humanReasons keeps the old behaviour.
    if (c.kind === 'policy' && humanReasons.includes(c.reason)) {
      console.log(`::notice::#${pr.number}: needs a person (${c.reason}); not a sweep failure: ${String(err.message ?? err).split('\n')[0]}`);
      return `needs_human:${c.reason}`;
    }
    console.error(`::error::#${pr.number}: ${err.message ?? err}`);
    return 'failed';
  }
}

/**
 * One or more passes. With waitMaxMinutes > 0 (the event-triggered mode), a PR blocked only
 * by the idle window makes this run sleep until it qualifies and sweep again, for up to
 * waitMaxMinutes in total. GitHub's scheduler runs this repo's crons hours late (#4389), so
 * without waiting, a PR that goes green right after a CI-completion trigger could sit until
 * the next unrelated CI run.
 */
export async function sweep(repo, { dryRun = false, waitMaxMinutes = 0 } = {}) {
  const deadline = Date.now() + waitMaxMinutes * 60000;
  const failures = new Set();
  const tierNudged = new Set(); // `${number}@${head}` handled this run, so later passes don't re-read comments
  for (let pass = 1; ; pass++) {
    const { enqueue, skip, waiting } = selectT0Candidates(withRepinChecks(repo, listOpenPRs(repo)), Date.now());
    for (const s of skip) {
      console.log(`skip #${s.number}: ${s.reason}`);
      if (s.repinComment) {
        if (dryRun) console.log(`[dry-run] would comment on #${s.number}: re-pin head not T0`);
        else postRepinComment(repo, s.number, s.repinComment);
      }
      if (s.tierNudge) {
        const key = `${s.number}@${s.tierNudge.headRefOid}`;
        if (tierNudged.has(key)) continue;
        tierNudged.add(key);
        if (dryRun) console.log(`[dry-run] would ask #${s.number} for a Tier line (unless already asked at this head)`);
        else postTierNudge(repo, s.number, s.tierNudge);
      }
    }
    if (enqueue.length === 0) console.log(`pass ${pass}: no T0 PRs to enqueue.`);

    // t/423: one read of the merge_group runs per pass. A failed read is kept, not thrown, so
    // every PR below fails open to 'unknown' (WARN, not skipped).
    let mergeGroupRuns;
    try { mergeGroupRuns = { runs: listMergeGroupRuns(repo, gh) }; } catch (err) { mergeGroupRuns = { error: err }; }
    const ejectedCheck = (prNumber, prContexts) => {
      if (mergeGroupRuns.error) return { verdict: 'unknown', reason: `could not list merge_group runs: ${mergeGroupRuns.error.message ?? mergeGroupRuns.error}` };
      return ejectedBatchVerdict({ prNumber, runs: mergeGroupRuns.runs, pushedAt: headPushedAt(prContexts), readJobs: (id) => listRunJobs(repo, id, gh), readLog: (id) => readJobLog(repo, id, gh) });
    };

    for (const pr of enqueue) {
      if (dryRun) { console.log(`[dry-run] would enqueue #${pr.number} at ${pr.headRefOid}`); continue; }
      // t/423: skip only a confirmed exit-3 (EJECTED) on this PR's latest queue run. Anything else
      // proceeds as before, with a WARN when the state could not be read (fail open).
      const eject = ejectedCheck(pr.number, pr.contexts);
      const qv = queueVerdict(pr);
      console.log(`verdict #${pr.number}: queue-history=${qv.verdict} (last event: ${qv.event}); ejected-batch=${eject.verdict}${eject.runId ? ` run=${eject.runId}` : ''}${eject.reason ? ` (${eject.reason})` : ''}`);
      if (eject.verdict === 'ejected') {
        console.log(`skip #${pr.number}: its merge-queue batch was ejected (run ${eject.runId}, t/423); not enqueuing`);
        continue;
      }
      if (eject.verdict === 'unknown') console.log(`WARN t/423: could not confirm the merge-queue state of #${pr.number} (${eject.reason}); not skipping (fail open)`);
      const outcome = await enqueueOne(repo, pr);
      if (outcome === 'enqueued') failures.delete(pr.number);
      else if (outcome === 'failed') failures.add(pr.number);
    }

    if (dryRun) break;
    const wake = planNextWake(waiting, Date.now(), deadline);
    if (wake == null) break;
    const ids = waiting.map((w) => `#${w.number}`).join(', ');
    console.log(`waiting ${Math.round((wake - Date.now()) / 1000)}s for ${ids} to pass the ${IDLE_MINUTES}-minute idle window`);
    await sleep(wake - Date.now());
  }
  if (failures.size) {
    throw new Error(
      `t0-enqueue-sweep: failed to enqueue ${[...failures].map((n) => `#${n}`).join(', ')} on ${repo}.\n` +
      '  Goal:       land green, idle T0 PRs through the merge queue.\n' +
      '  Problem:    enqueue-pr.mjs could not get these PRs into the queue as the App.\n' +
      '  Location:   operations/devops/t0-enqueue-sweep.mjs (see the ::error:: lines above).\n' +
      "  Next steps: check each PR's mergeStateStatus; the next sweep retries automatically.",
    );
  }
}

const isCliEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCliEntry) {
  const repo = process.argv[2];
  if (!repo) {
    console.error('Usage: node operations/devops/t0-enqueue-sweep.mjs <owner>/<repo> [--dry-run] [--wait-max-minutes=N]');
    process.exit(1);
  }
  const waitArg = process.argv.find((a) => a.startsWith('--wait-max-minutes='));
  const waitMaxMinutes = waitArg ? Number(waitArg.split('=')[1]) || 0 : 0;
  sweep(repo, { dryRun: process.argv.includes('--dry-run'), waitMaxMinutes }).then(
    () => {},
    (err) => { console.error(err.message ?? err); process.exit(1); },
  );
}
