// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// All-arms proof for the t/4115 stuck-PR classifier. Run:
//   node --test operations/devops/stuck-pr-classifier.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  classifyBlocker, escalationLevel, detectSweepSignature, classifySweepHits, ARM_EVENT_RE, designGatePending,
  REQUIRED_CONTEXTS, REQUIRED_CONTEXT_PATHS, QUEUED_STUCK_MINUTES, IN_PROGRESS_STUCK_MINUTES,
  OWNER_SLA_HOURS, TL_SLA_HOURS, APPROVED_NOT_ARMED_SLA_HOURS, SWEEP_WINDOW_SECONDS, SWEEP_BURST_SECONDS,
  MERGE_EQUIVALENT_WINDOW_SECONDS, SO_TIMEBOX_HOURS, MERGE_QUEUE_STUCK_MINUTES,
  classifyHealLiveness, HEAL_WORKFLOW_PATH, findStaleChangesRequest, CHANGES_REQUESTED_STALE_HOURS, ENQUEUE_REMEDY,
} from './stuck-pr-classifier.mjs';

const NOW = Date.parse('2026-10-08T12:00:00Z');
const minsAgo = (m) => new Date(NOW - m * 60000).toISOString();
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();

function allGreenRuns(overrides = {}) {
  return REQUIRED_CONTEXTS.map((name) => ({
    path: REQUIRED_CONTEXT_PATHS[name], status: 'completed', conclusion: 'success',
    createdAt: hoursAgo(1), startedAt: hoursAgo(1), runAttempt: 1, id: 1,
    ...(overrides[name] ?? {}),
  }));
}

function basePr(overrides = {}) {
  return {
    mergeableState: 'clean',
    isConflicting: false,
    autoMergeEnabled: false,
    labels: [],
    runs: allGreenRuns(),
    mergeRefusalText: null,
    lastActivityAt: minsAgo(5),
    ...overrides,
  };
}

// ── draft (t/4599) ──
test('draft: isDraft true short-circuits before any other classification, even one that would otherwise fire', () => {
  const pr = basePr({ isDraft: true, isConflicting: true, labels: ['consult-hold'] });
  assert.equal(classifyBlocker(pr, NOW), null);
});
test('draft: a real required-check failure is NOT classified while isDraft is true', () => {
  const pr = basePr({ isDraft: true, runs: allGreenRuns({ 'ci-gate': { status: 'completed', conclusion: 'failure' } }) });
  assert.equal(classifyBlocker(pr, NOW), null);
});
test('draft: false (or absent) does not change any existing classification', () => {
  const pr = basePr({ isDraft: false, isConflicting: true });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'merge-conflict');
});

// ── held ──
test('held: consult-hold label never escalates, reports age only', () => {
  const pr = basePr({ labels: ['consult-hold'], isConflicting: true /* would otherwise be merge-conflict */ });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'held');
  assert.equal(escalationLevel(v.class, 100), 'none'); // even at 100h, never escalates
});
test('held: joint-gv label also never escalates', () => {
  const pr = basePr({ labels: ['joint-gv'] });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

// ── consult-hold-aged (t/4533) ──
test('consult-hold-aged: consult-hold past SO_TIMEBOX_HOURS with no SO reply detected escalates', () => {
  const pr = basePr({
    labels: ['consult-hold'],
    consultHoldAppliedAt: hoursAgo(SO_TIMEBOX_HOURS + 1),
    soClearanceDetected: false,
  });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'consult-hold-aged');
  assert.ok(v.detail.holdAgeHours > SO_TIMEBOX_HOURS);
  assert.equal(escalationLevel(v.class, 0), 'owner'); // escalates immediately, not after another OWNER_SLA_HOURS
});

test('consult-hold-aged: NOT fired when under the time-box (ordinary held)', () => {
  const pr = basePr({
    labels: ['consult-hold'],
    consultHoldAppliedAt: hoursAgo(SO_TIMEBOX_HOURS - 0.5),
    soClearanceDetected: false,
  });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

test('consult-hold-aged: NOT fired when an SO has already replied, even well past the time-box (ordinary held, waiting on PI/TL)', () => {
  const pr = basePr({
    labels: ['consult-hold'],
    consultHoldAppliedAt: hoursAgo(SO_TIMEBOX_HOURS + 10),
    soClearanceDetected: true,
  });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

test('consult-hold-aged: NOT fired without a known consultHoldAppliedAt -- never guessed, stays ordinary held', () => {
  const pr = basePr({ labels: ['consult-hold'], soClearanceDetected: false });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

test('consult-hold-aged: joint-gv-held PRs are exempt (no SO time-box applies to them)', () => {
  const pr = basePr({
    labels: ['joint-gv'],
    consultHoldAppliedAt: hoursAgo(SO_TIMEBOX_HOURS + 5),
    soClearanceDetected: false,
  });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

test('consult-hold-aged: a PR with BOTH consult-hold and joint-gv is exempt from aging (still just held)', () => {
  const pr = basePr({
    labels: ['consult-hold', 'joint-gv'],
    consultHoldAppliedAt: hoursAgo(SO_TIMEBOX_HOURS + 5),
    soClearanceDetected: false,
  });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

// ── merge-conflict ──
test('merge-conflict: isConflicting true, no hold label', () => {
  const pr = basePr({ isConflicting: true });
  assert.equal(classifyBlocker(pr, NOW).class, 'merge-conflict');
});

// ── stuck-required-run (the #3062 class) — queued arm ──
test('stuck-required-run: queued past the 30-min threshold (using startedAt)', () => {
  const pr = basePr({ runs: allGreenRuns({ 'joint-gv-guard': { status: 'queued', conclusion: null, createdAt: minsAgo(QUEUED_STUCK_MINUTES + 1), startedAt: null, id: 999 } }) });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'stuck-required-run');
  assert.equal(v.detail.context, 'joint-gv-guard');
  assert.equal(v.detail.runId, 999);
  assert.equal(v.detail.stuckKind, 'queued');
  assert.match(v.detail.remedy, /re-trigger/i);
});
test('BOUNDARY: queued exactly at 30 min is NOT yet stuck', () => {
  const pr = basePr({ runs: allGreenRuns({ 'ci-gate': { status: 'queued', conclusion: null, createdAt: minsAgo(QUEUED_STUCK_MINUTES), startedAt: null, id: 1 } }) });
  const v = classifyBlocker(pr, NOW);
  assert.notEqual(v?.class, 'stuck-required-run');
});
test('BOUNDARY: queued at 30 min + 1 second IS stuck', () => {
  const createdAt = new Date(NOW - (QUEUED_STUCK_MINUTES * 60 + 1) * 1000).toISOString();
  const pr = basePr({ runs: allGreenRuns({ 'ci-gate': { status: 'queued', conclusion: null, createdAt, startedAt: null, id: 1 } }) });
  assert.equal(classifyBlocker(pr, NOW).class, 'stuck-required-run');
});
test('an older green run does NOT mask a stuck queued run (#3062 blind spot)', () => {
  const pr = basePr({ runs: allGreenRuns({ 'joint-gv-guard': { status: 'queued', conclusion: null, createdAt: minsAgo(40), startedAt: null, id: 2 } }) });
  assert.equal(classifyBlocker(pr, NOW).class, 'stuck-required-run');
});

// ── stuck-required-run — in_progress arm, PER-WORKFLOW threshold (MUST-fix) ──
test('in_progress: ci-gate (35min threshold) at 20min is NOT stuck -- a slow but normal CI run', () => {
  const pr = basePr({ runs: allGreenRuns({ 'ci-gate': { status: 'in_progress', conclusion: null, createdAt: minsAgo(20), startedAt: minsAgo(20), id: 1 } }) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'stuck-required-run');
});
test('in_progress: ci-gate past its own 35min threshold IS stuck', () => {
  const pr = basePr({ runs: allGreenRuns({ 'ci-gate': { status: 'in_progress', conclusion: null, createdAt: minsAgo(36), startedAt: minsAgo(36), id: 1 } }) });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'stuck-required-run');
  assert.equal(v.detail.stuckKind, 'in_progress');
});
test('in_progress: joint-gv-guard (10min floor) at 20min IS stuck, even though it would NOT be at ci-gate\'s threshold', () => {
  const pr = basePr({ runs: allGreenRuns({ 'joint-gv-guard': { status: 'in_progress', conclusion: null, createdAt: minsAgo(20), startedAt: minsAgo(20), id: 1 } }) });
  assert.equal(classifyBlocker(pr, NOW).class, 'stuck-required-run');
});

// ── re-run handling (MUST-fix): createdAt keeps the ORIGINAL run's time; startedAt must be used ──
test('a re-run (runAttempt>1) uses startedAt, not the stale original createdAt, for stuck math', () => {
  // The run was first attempted 2 hours ago (would read as very stuck on createdAt alone),
  // but re-run 5 minutes ago and is legitimately still queued since then.
  const pr = basePr({ runs: allGreenRuns({ 'ci-gate': { status: 'queued', conclusion: null, createdAt: hoursAgo(2), startedAt: null, runAttempt: 2, id: 1 } }) });
  // queued uses createdAt as fallback when startedAt is null (still queued, never started) --
  // this specific case is ambiguous by design (a queued re-run has no startedAt yet), so the
  // real re-run protection is for IN_PROGRESS re-runs, tested next.
  const inProgressRerun = basePr({ runs: allGreenRuns({ 'ci-gate': { status: 'in_progress', conclusion: null, createdAt: hoursAgo(2), startedAt: minsAgo(5), runAttempt: 2, id: 1 } }) });
  assert.notEqual(classifyBlocker(inProgressRerun, NOW)?.class, 'stuck-required-run', 'startedAt (5min ago) must win over stale createdAt (2h ago)');
});

// ── REAL RECORDED PAYLOAD SHAPE (Lead review: "the test that fails today" before the fix) ──
test('REAL SHAPE: a queued "CI" workflow run (name=CI, path=ci.yml) classifies as stuck-required-run/ci-gate', () => {
  // This fixture is the actual actions/runs shape GitHub returns -- `name` is the workflow's
  // display name ('CI'), never the required-context name ('ci-gate'). Before the path-matching
  // fix, REQUIRED_CONTEXTS.includes('CI') was always false, so this never classified at all.
  const realRun = {
    name: 'CI', // <- present in the real payload but DELIBERATELY unused by the classifier
    path: '.github/workflows/ci.yml',
    status: 'queued',
    conclusion: null,
    createdAt: minsAgo(45),
    startedAt: null,
    runAttempt: 1,
    id: 37762036293,
  };
  const pr = basePr({ runs: [realRun, ...allGreenRuns().filter((r) => r.path !== REQUIRED_CONTEXT_PATHS['ci-gate'])] });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'stuck-required-run');
  assert.equal(v.detail.context, 'ci-gate');
});
test('REAL SHAPE: "CodeQL SAST" workflow run (name != CodeQL, path=codeql.yml) is matched for armed-but-blocked', () => {
  const runs = REQUIRED_CONTEXTS.map((name) => {
    if (name === 'CodeQL') {
      return { name: 'CodeQL SAST', path: REQUIRED_CONTEXT_PATHS.CodeQL, status: 'completed', conclusion: 'success', createdAt: hoursAgo(1), startedAt: hoursAgo(1), runAttempt: 1, id: 2 };
    }
    return { name, path: REQUIRED_CONTEXT_PATHS[name], status: 'completed', conclusion: 'success', createdAt: hoursAgo(1), startedAt: hoursAgo(1), runAttempt: 1, id: 1 };
  });
  const pr = basePr({ runs, autoMergeEnabled: true, mergeableState: 'blocked', mergeableStateRecheck: 'blocked' });
  assert.equal(classifyBlocker(pr, NOW).class, 'armed-but-blocked');
});

// ── required-check-failed ──
test('required-check-failed: a required context concluded failure', () => {
  const pr = basePr({ runs: allGreenRuns({ CodeQL: { status: 'completed', conclusion: 'failure', createdAt: minsAgo(10), startedAt: minsAgo(10), id: 5 } }) });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'required-check-failed');
  assert.equal(v.detail.context, 'CodeQL');
});

// ── armed-but-blocked ──
test('armed-but-blocked: auto-merge armed, everything green, still BLOCKED on both reads', () => {
  const pr = basePr({ autoMergeEnabled: true, mergeableState: 'blocked', mergeableStateRecheck: 'blocked', mergeRefusalText: 'Required status check "joint-gv-guard" is expected' });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'armed-but-blocked');
  assert.match(v.detail.mergeRefusalText, /joint-gv-guard/);
});
test('NOT armed-but-blocked: armed and green but mergeableState is clean (normal in-flight merge)', () => {
  const pr = basePr({ autoMergeEnabled: true, mergeableState: 'clean' });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-but-blocked');
});
test('NOT armed-but-blocked: ci-gate missing entirely (even with everything else green and armed)', () => {
  const pr = basePr({ runs: allGreenRuns().filter((r) => r.path !== REQUIRED_CONTEXT_PATHS['ci-gate']), autoMergeEnabled: true, mergeableState: 'blocked', mergeableStateRecheck: 'blocked' });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-but-blocked');
});
test('t/4096 arm 1: FIRE ARM -- stale-then-clean sequence does NOT escalate (first read blocked, recheck clean)', () => {
  const pr = basePr({ autoMergeEnabled: true, mergeableState: 'blocked', mergeableStateRecheck: 'clean' });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-but-blocked');
});
test('t/4096 arm 1: a recheck the caller never performed (undefined) does NOT escalate on a single blocked read', () => {
  const pr = basePr({ autoMergeEnabled: true, mergeableState: 'blocked' });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-but-blocked');
});

// ── armed-not-queued (t/4730) ──
test('armed-not-queued: armed 3h, all green, NOT in queue, fires', () => {
  const pr = basePr({
    autoMergeEnabled: true,
    autoMergeEnabledAt: hoursAgo(3),
    inMergeQueue: false,
    mergeableState: 'clean',
  });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'armed-not-queued');
  assert.ok(v.detail.armedHours > 2);
});

test('armed-not-queued: NOT fired when armed less than 2h (under threshold)', () => {
  const pr = basePr({
    autoMergeEnabled: true,
    autoMergeEnabledAt: hoursAgo(1),
    inMergeQueue: false,
    mergeableState: 'clean',
  });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-not-queued');
});

test('armed-not-queued: NOT fired when PR is in merge queue, even if armed-like conditions (guard t/4730#1)', () => {
  // armed 3h, all checks green, but IS in queue -> should NOT fire armed-not-queued
  // (falls to queued-stuck logic instead, if applicable)
  const pr = basePr({
    autoMergeEnabled: true,
    autoMergeEnabledAt: hoursAgo(3),
    inMergeQueue: true,
    mergeQueueEnqueuedAt: hoursAgo(1),
    mergeableState: 'clean',
  });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-not-queued');
});

test('armed-not-queued: NOT fired when not all required contexts are green', () => {
  const pr = basePr({
    autoMergeEnabled: true,
    autoMergeEnabledAt: hoursAgo(3),
    inMergeQueue: false,
    runs: allGreenRuns({ 'joint-gv-guard': { status: 'in_progress', conclusion: null, createdAt: minsAgo(5), startedAt: minsAgo(5), id: 1 } }),
    mergeableState: 'clean',
  });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-not-queued');
});

test('armed-not-queued: NOT fired when no autoMergeEnabledAt timestamp (no evidence)', () => {
  const pr = basePr({
    autoMergeEnabled: true,
    // autoMergeEnabledAt is undefined/null
    inMergeQueue: false,
    mergeableState: 'clean',
  });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'armed-not-queued');
});

test('armed-not-queued escalation: escalates to owner at exactly the OWNER_SLA_HOURS threshold (2h)', () => {
  // At exactly 2h, escalationLevel should return 'owner' (not 'none')
  assert.equal(escalationLevel('armed-not-queued', OWNER_SLA_HOURS), 'owner');
  // Under the threshold, no escalation yet
  assert.equal(escalationLevel('armed-not-queued', OWNER_SLA_HOURS - 0.1), 'none');
  // Past TL threshold, escalate to TL
  assert.equal(escalationLevel('armed-not-queued', TL_SLA_HOURS), 'tl');
});

// ── approved-not-armed (t/4557) ──
test('approved-not-armed: approved, every required context green, NOT armed -> fires; follow-up starts after one hour', () => {
  const pr = basePr({ hasApproval: true, autoMergeEnabled: false, lastActivityAt: hoursAgo(5) /* would otherwise be idle */ });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'approved-not-armed');
  assert.equal(escalationLevel(v.class, 0), 'none');
  assert.equal(escalationLevel(v.class, APPROVED_NOT_ARMED_SLA_HOURS), 'conductor');
});
test('NOT approved-not-armed: approved and green, but ALREADY armed -> falls through (not this class)', () => {
  const pr = basePr({ hasApproval: true, autoMergeEnabled: true, lastActivityAt: minsAgo(5) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'approved-not-armed');
});
test('NOT approved-not-armed: a T1/T2 PR not yet approved, even though green and unarmed -> correctly NOT ready yet (falls through to idle/null)', () => {
  const pr = basePr({ hasApproval: false, autoMergeEnabled: false, lastActivityAt: minsAgo(5), body: 'Tier: T1\n...' });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'approved-not-armed');
});

test('approved-not-armed: a T0 PR with NO review at all still fires -- T0 needs no approval (real shape, PR #3926)', () => {
  const pr = basePr({ hasApproval: false, autoMergeEnabled: false, body: 'Tier: T0\n...' });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'approved-not-armed');
});

// REAL INCIDENT #4695 (TL review, p/702#140): a genuinely CONFLICTING T0 PR (base PR #4698
// merged 31min before the scan) still fired approved-not-armed via the T0-exemption branch,
// because `mergeable_state` read 'unknown' at the single scan-time `pulls.get` call --
// GitHub computes it asynchronously, and a not-yet-finished computation is NOT the same as
// "not conflicting." Case 2's `isConflicting` check only catches a DEFINITE 'dirty'/false
// read, so the ambiguous 'unknown' read fell all the way through to the T0 exemption, which
// (wrongly) treats "no outstanding review required" as "ready to arm" even though arming it
// would have tried to merge an actually-conflicting PR.
test('REAL INCIDENT #4695: mergeableState "unknown" makes NO claim at all, even though every other condition matches approved-not-armed/T0', () => {
  const pr = basePr({ hasApproval: false, autoMergeEnabled: false, body: 'Tier: T0\n...', mergeableState: 'unknown', isConflicting: false });
  assert.equal(classifyBlocker(pr, NOW), null);
});

test('mergeableState null (REST sometimes omits mergeable entirely) also makes NO claim', () => {
  const pr = basePr({ hasApproval: true, autoMergeEnabled: false, mergeableState: null, isConflicting: false });
  assert.equal(classifyBlocker(pr, NOW), null);
});

test('mergeableState "unknown" does NOT suppress a genuinely held PR -- held is checked first and is independent of mergeability', () => {
  const pr = basePr({ labels: ['consult-hold'], mergeableState: 'unknown', consultHoldAppliedAt: hoursAgo(0.5) });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

// FAULT CHECK: a DEFINITE 'dirty' read must still fire merge-conflict normally -- the new
// 'unknown' guard must not accidentally swallow the real, already-working case 2.
test("FAULT CHECK: a DEFINITE 'dirty' read still fires merge-conflict (the unknown-guard doesn't swallow the real case)", () => {
  const pr = basePr({ mergeableState: 'dirty', isConflicting: true });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'merge-conflict');
});

// Quality should-fix (p/780#52): the ORIGINAL unknown-mergeability guard suppressed EVERY
// class, not just the "safe to arm" ones -- an unrelated required-check-failed or idle alert
// would go silent for a scan cycle for no reason. Narrowed to ONLY the approved-not-armed path
// (case 6); every other class must still fire normally when mergeability happens to be
// ambiguous.
test('NARROWED SCOPE: required-check-failed still fires even when mergeableState is unknown', () => {
  const pr = basePr({
    mergeableState: 'unknown',
    runs: allGreenRuns({ CodeQL: { status: 'completed', conclusion: 'failure', createdAt: minsAgo(10), startedAt: minsAgo(10), id: 5 } }),
  });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'required-check-failed');
});

test('NARROWED SCOPE: idle still fires even when mergeableState is unknown (as long as nothing else overrides it)', () => {
  const pr = basePr({ mergeableState: 'unknown', lastActivityAt: hoursAgo(2) });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'idle');
});

test('NARROWED SCOPE: held still fires even when mergeableState is unknown (already covered above, re-asserted for clarity)', () => {
  const pr = basePr({ mergeableState: 'unknown', labels: ['joint-gv'] });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'held');
});

test("'clean'/'blocked'/other KNOWN mergeableState values are unaffected -- only null/'unknown' trigger the no-claim guard", () => {
  assert.equal(classifyBlocker(basePr({ mergeableState: 'clean' }), NOW), null); // nothing else wrong -> null anyway, but NOT via the new guard
  const blockedPr = basePr({ autoMergeEnabled: true, mergeableState: 'blocked', mergeableStateRecheck: 'blocked' });
  assert.equal(classifyBlocker(blockedPr, NOW)?.class, 'armed-but-blocked');
});

// t/4566 (TL, p/702#97): PR #3926 was nudged to arm and merged before the CL's required
// re-review cleared. The T0-no-review path must caveat "check the ticket's ACs first", unlike
// the has-a-real-approval path (that review already settled the question).
test('approved-not-armed remedy: T0-no-review path caveats "check the linked ticket" before arming', () => {
  const pr = basePr({ hasApproval: false, autoMergeEnabled: false, body: 'Tier: T0\n...' });
  const v = classifyBlocker(pr, NOW);
  assert.match(v.detail.remedy, /ticket/i);
  assert.match(v.detail.remedy, /unless/i);
});
test('approved-not-armed remedy: the has-a-real-approval path does NOT need the ticket caveat', () => {
  const pr = basePr({ hasApproval: true, autoMergeEnabled: false, body: 'Tier: T1\n...' });
  const v = classifyBlocker(pr, NOW);
  assert.doesNotMatch(v.detail.remedy, /ticket/i);
});
test('NOT approved-not-armed: approved and unarmed, but a required context is NOT green -> falls through (a real failure/in-flight class takes priority)', () => {
  const pr = basePr({
    hasApproval: true, autoMergeEnabled: false,
    runs: allGreenRuns({ 'ci-gate': { status: 'completed', conclusion: 'failure' } }),
  });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'approved-not-armed');
});

// ── merge-queue awareness (t/4660): a directly-enqueued PR has autoMergeEnabled === false/null
//    even though it's already armed. ──
test('NOT approved-not-armed: unarmed by REST but already in the merge queue -> falls through (it IS armed)', () => {
  const pr = basePr({ hasApproval: true, autoMergeEnabled: false, inMergeQueue: true, lastActivityAt: hoursAgo(5) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'approved-not-armed');
});
test('approved-not-armed still fires: unarmed by REST and NOT in the queue -> unchanged, existing arm keeps firing', () => {
  const pr = basePr({ hasApproval: true, autoMergeEnabled: false, inMergeQueue: false, lastActivityAt: hoursAgo(5) });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'approved-not-armed');
});
test('queued-stuck: in the merge queue past MERGE_QUEUE_STUCK_MINUTES -> fires, names the queue state, never "arm it"', () => {
  const pr = basePr({ autoMergeEnabled: false, inMergeQueue: true, mergeQueueEnqueuedAt: minsAgo(MERGE_QUEUE_STUCK_MINUTES + 1) });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'queued-stuck');
  assert.match(v.detail.remedy, /queue/i);
  assert.doesNotMatch(v.detail.remedy, /^arm it/i);
});
test('NOT queued-stuck: in the queue but under the threshold -> falls through (normal batch wait)', () => {
  const pr = basePr({ autoMergeEnabled: false, inMergeQueue: true, mergeQueueEnqueuedAt: minsAgo(MERGE_QUEUE_STUCK_MINUTES - 1) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'queued-stuck');
});
test('NOT queued-stuck: inMergeQueue true but no enqueuedAt (mergeQueueEntry null) -> never ages into this class (Quality review, p/432#58: missing evidence is not evidence of stuck)', () => {
  const pr = basePr({ autoMergeEnabled: false, inMergeQueue: true, mergeQueueEnqueuedAt: null, lastActivityAt: hoursAgo(5) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'queued-stuck');
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'approved-not-armed'); // still armed via inMergeQueue alone
});
test('armed-but-blocked still reachable via inMergeQueue (not just autoMergeEnabled)', () => {
  const pr = basePr({
    autoMergeEnabled: false, inMergeQueue: true,
    mergeableState: 'blocked', mergeableStateRecheck: 'blocked',
  });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'armed-but-blocked');
});

// ── CI still in flight is NOT stuck (t/4557, the #3934 false-alarm shape) ──
test('CI in flight: a required context queued or in_progress, under its own stuck threshold, with stale lastActivityAt -> null, NOT idle', () => {
  const pr = basePr({
    lastActivityAt: hoursAgo(2), // would otherwise trip idle
    runs: allGreenRuns({ 'ci-gate': { status: 'in_progress', conclusion: null, startedAt: minsAgo(5) } }),
  });
  assert.equal(classifyBlocker(pr, NOW), null);
});
test('CI in flight guard does NOT mask a run that IS past its stuck threshold (stuck-required-run still fires)', () => {
  const pr = basePr({
    lastActivityAt: hoursAgo(2),
    runs: allGreenRuns({ 'ci-gate': { status: 'in_progress', conclusion: null, startedAt: hoursAgo(1) } }),
  });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'stuck-required-run');
});

// ── idle ──
test('idle: no other blocker, no activity for over the idle-detect threshold', () => {
  const pr = basePr({ lastActivityAt: hoursAgo(2) });
  assert.equal(classifyBlocker(pr, NOW).class, 'idle');
});
test('NOT idle: recent activity, no other blocker -> null (nothing to report)', () => {
  const pr = basePr({ lastActivityAt: minsAgo(5) });
  assert.equal(classifyBlocker(pr, NOW), null);
});

// ── escalation SLA ──
test('escalation: under 2h -> none', () => {
  assert.equal(escalationLevel('idle', 1), 'none');
});
test('escalation: at 2h -> owner', () => {
  assert.equal(escalationLevel('stuck-required-run', OWNER_SLA_HOURS), 'owner');
});
test('escalation: at 6h -> tl', () => {
  assert.equal(escalationLevel('stuck-required-run', TL_SLA_HOURS), 'tl');
});test('approved-not-armed follow-up: at one hour route to conductor and never to TL', () => {
  assert.equal(escalationLevel('approved-not-armed', APPROVED_NOT_ARMED_SLA_HOURS - 0.01), 'none');
  assert.equal(escalationLevel('approved-not-armed', APPROVED_NOT_ARMED_SLA_HOURS), 'conductor');
  assert.equal(escalationLevel('approved-not-armed', TL_SLA_HOURS), 'conductor');
});
test('escalation: held never escalates regardless of age', () => {
  assert.equal(escalationLevel('held', 1000), 'none');
});

// ── D1 (t/4123 BLOCKING): real arm-event names, not the assumed ones ──
test('ARM_EVENT_RE matches every real arm event name seen in the live feed', () => {
  assert.ok(ARM_EVENT_RE.test('auto_squash_enabled'), '781 occurrences in the live feed (t/4123)');
  assert.ok(ARM_EVENT_RE.test('auto_rebase_enabled'), '183 occurrences in the live feed (t/4123)');
  assert.ok(ARM_EVENT_RE.test('auto_merge_enabled'), 'the originally-assumed name -- only 1 occurrence, still valid');
  assert.ok(ARM_EVENT_RE.test('auto_update_enabled'));
  assert.ok(!ARM_EVENT_RE.test('auto_merge_disabled'), 'disabling is not arming');
  assert.ok(!ARM_EVENT_RE.test('ready_for_review'));
});
test('sweep: ready_for_review then auto_squash_enabled within 15s -> a hit (the real event name)', () => {
  const events = [
    { prNumber: 101, event: 'ready_for_review', actor: 'agent-a', createdAt: '2026-10-08T10:00:00Z' },
    { prNumber: 101, event: 'auto_squash_enabled', actor: 'agent-a', createdAt: '2026-10-08T10:00:10Z' },
  ];
  const hits = detectSweepSignature(events);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].prNumber, 101);
  assert.equal(hits[0].deltaSeconds, 10);
});
test('sweep: a gap beyond the window is NOT a hit (legitimate owner flow)', () => {
  const events = [
    { prNumber: 101, event: 'ready_for_review', actor: 'tl', createdAt: '2026-10-08T10:00:00Z' },
    { prNumber: 101, event: 'auto_squash_enabled', actor: 'tl', createdAt: '2026-10-08T10:05:00Z' }, // 5 min later
  ];
  assert.equal(detectSweepSignature(events).length, 0);
});
test('sweep: auto_rebase_enabled and auto_update_enabled also count as arm events', () => {
  for (const ev of ['auto_rebase_enabled', 'auto_update_enabled']) {
    const events = [
      { prNumber: 7, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-08T10:00:00Z' },
      { prNumber: 7, event: ev, actor: 'x', createdAt: '2026-10-08T10:00:05Z' },
    ];
    assert.equal(detectSweepSignature(events).length, 1, ev);
  }
});

// t/4947 (from t/4939's forensics, t/4939#12): #4648 was ready_for_review -> added_to_merge_
// queue 5s later -> merged ~566s after that. ARM_EVENT_RE doesn't match added_to_merge_queue,
// and the merge-equivalent window (60s) is too short for the full 571s ready-to-merged delta --
// #4648's exact shape was invisible to both arms before this fix.
test('t/4947: the #4648 event shape (ready -> added_to_merge_queue in 5s -> merged 566s later) IS flagged', () => {
  const events = [
    { prNumber: 4648, event: 'ready_for_review', actor: 'agent-a', createdAt: '2026-11-06T23:53:55Z' },
    { prNumber: 4648, event: 'added_to_merge_queue', actor: 'agent-a', createdAt: '2026-11-06T23:54:00Z' },
    { prNumber: 4648, event: 'merged', actor: 'agent-a', createdAt: '2026-11-07T00:03:26Z' }, // +566s after enqueue
  ];
  const hits = detectSweepSignature(events);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].prNumber, 4648);
  assert.equal(hits[0].signatureType, 'arm');
  assert.equal(hits[0].deltaSeconds, 5); // ready -> ENQUEUE, not ready -> merged
});

test('t/4947: a PR that sat ready longer than SWEEP_WINDOW_SECONDS before enqueue is NOT flagged', () => {
  const events = [
    { prNumber: 4649, event: 'ready_for_review', actor: 'tl', createdAt: '2026-11-06T23:00:00Z' },
    { prNumber: 4649, event: 'added_to_merge_queue', actor: 'tl', createdAt: '2026-11-06T23:05:00Z' }, // 5 min later
    { prNumber: 4649, event: 'merged', actor: 'tl', createdAt: '2026-11-06T23:06:00Z' },
  ];
  assert.equal(detectSweepSignature(events).length, 0);
});

test('t/4947: added_to_merge_queue rules out the merge-equivalent pairing for the SAME ready event (no double-count)', () => {
  const events = [
    { prNumber: 4648, event: 'ready_for_review', actor: 'agent-a', createdAt: '2026-11-06T23:53:55Z' },
    { prNumber: 4648, event: 'added_to_merge_queue', actor: 'agent-a', createdAt: '2026-11-06T23:54:00Z' },
    { prNumber: 4648, event: 'merged', actor: 'agent-a', createdAt: '2026-11-07T00:03:26Z' },
  ];
  const hits = detectSweepSignature(events);
  assert.equal(hits.length, 1, 'exactly one hit, not one per arm');
  assert.equal(hits.filter((h) => h.signatureType === 'merge-equivalent').length, 0);
});

// ── D2, backward-replay fix (Lead review, PR #3152): forward-replay-from-empty missed a PR
// held BEFORE the lookback window that then received any OTHER label event inside it. Fixed
// by walking backwards from the LIVE label snapshot, undoing events after the arm time.
test('REAL FIXTURE #3145 via backward replay: live labels empty (held cleared after), unlabeled event after arm -> heldAtArmTime true', () => {
  const events = [
    { prNumber: 3145, event: 'labeled', label: 'consult-hold', actor: 'jpsnover', createdAt: '2026-10-08T12:52:08Z' },
    { prNumber: 3145, event: 'ready_for_review', actor: 'jpsnover', createdAt: '2026-10-08T12:58:26Z' },
    { prNumber: 3145, event: 'auto_squash_enabled', actor: 'jpsnover', createdAt: '2026-10-08T12:58:30Z' },
    { prNumber: 3145, event: 'auto_merge_disabled', actor: 'jpsnover', createdAt: '2026-10-08T13:02:25Z' },
    { prNumber: 3145, event: 'unlabeled', label: 'consult-hold', actor: 'jpsnover', createdAt: '2026-10-08T13:02:39Z' },
  ];
  // Live (scan-time) state: consult-hold was removed at 13:02:39, so the CURRENT label set is
  // empty. Backward replay must still find heldAtArmTime=true at 12:58:30 by undoing the
  // unlabeled event (which happened AFTER the arm).
  const liveLabelsByPr = new Map([[3145, []]]);
  const hits = detectSweepSignature(events, liveLabelsByPr);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].heldAtArmTime, true);
  assert.deepEqual(hits[0].heldLabels, ['consult-hold']);
  const verdicts = classifySweepHits(hits);
  assert.equal(verdicts[0].escalate, true);
  assert.match(verdicts[0].reason, /held/i);
});
test('BUG FIX: held BEFORE the window, plus an unrelated label event INSIDE the window -> still escalates', () => {
  // The exact miss the Lead found: the original "consult-hold" labeled event is outside the
  // fetched window entirely (never appears in `events`), but the PR gets an unrelated label
  // (e.g. this job's own stuck-pr-alert-owner) inside the window. Forward-replay-from-empty
  // saw labelEvents.length > 0 (the unrelated one) and never found the hold -> false. Backward
  // replay starts from the LIVE state (which DOES show consult-hold, since nothing removed it)
  // and finds no undo-worthy event after the arm -- correctly stays held.
  const events = [
    { prNumber: 5000, event: 'labeled', label: 'stuck-pr-alert-owner', actor: 'github-actions[bot]', createdAt: '2026-10-08T11:00:00Z' },
    { prNumber: 5000, event: 'ready_for_review', actor: 'jpsnover', createdAt: '2026-10-08T11:05:00Z' },
    { prNumber: 5000, event: 'auto_squash_enabled', actor: 'jpsnover', createdAt: '2026-10-08T11:05:03Z' },
  ];
  const liveLabelsByPr = new Map([[5000, ['consult-hold', 'stuck-pr-alert-owner']]]);
  const hits = detectSweepSignature(events, liveLabelsByPr);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].heldAtArmTime, true, 'the pre-window hold must still be found via the live snapshot');
  const verdicts = classifySweepHits(hits);
  assert.equal(verdicts[0].escalate, true);
});
test('a hold labelled AFTER the arm event does NOT count as held at arm time', () => {
  const events = [
    { prNumber: 6000, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-08T12:00:00Z' },
    { prNumber: 6000, event: 'auto_squash_enabled', actor: 'x', createdAt: '2026-10-08T12:00:05Z' },
    { prNumber: 6000, event: 'labeled', label: 'consult-hold', actor: 'x', createdAt: '2026-10-08T12:05:00Z' },
  ];
  // Live state shows consult-hold (nobody removed it), but it was applied AFTER the arm, so
  // backward replay must undo it before concluding held-at-arm-time.
  const liveLabelsByPr = new Map([[6000, ['consult-hold']]]);
  const hits = detectSweepSignature(events, liveLabelsByPr);
  assert.equal(hits[0].heldAtArmTime, false);
});
test('a label cleared BEFORE the arm event is correctly NOT held at arm time', () => {
  const events = [
    { prNumber: 999, event: 'labeled', label: 'consult-hold', actor: 'x', createdAt: '2026-10-08T12:00:00Z' },
    { prNumber: 999, event: 'unlabeled', label: 'consult-hold', actor: 'x', createdAt: '2026-10-08T12:30:00Z' },
    { prNumber: 999, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-08T12:35:00Z' },
    { prNumber: 999, event: 'auto_squash_enabled', actor: 'x', createdAt: '2026-10-08T12:35:05Z' },
  ];
  const liveLabelsByPr = new Map([[999, []]]);
  const hits = detectSweepSignature(events, liveLabelsByPr);
  assert.equal(hits[0].heldAtArmTime, false);
});
test('a PR with zero labeled/unlabeled events anywhere in the feed just reflects the live snapshot unchanged', () => {
  const events = [
    { prNumber: 1000, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-08T12:00:00Z' },
    { prNumber: 1000, event: 'auto_squash_enabled', actor: 'x', createdAt: '2026-10-08T12:00:05Z' },
  ];
  assert.equal(detectSweepSignature(events, new Map([[1000, []]]))[0].heldAtArmTime, false);
  assert.equal(detectSweepSignature(events, new Map([[1000, ['consult-hold']]]))[0].heldAtArmTime, true);
});

// ── sweep classification: burst vs single legitimate flow, including the design decision
// t/4123 AC explicitly asks for: REAL FIXTURE #3141 (not held) + #3142 (held), 94s apart ──
test('REAL FIXTURE #3141/#3142: #3142 escalates as held; #3141 alone (burst-of-one, non-held) does NOT escalate', () => {
  const hits = [
    { prNumber: 3141, readyAt: '2026-10-08T12:37:44Z', armedAt: '2026-10-08T12:37:45Z', actor: 'jpsnover', heldAtArmTime: false, heldLabels: [] },
    { prNumber: 3142, readyAt: '2026-10-08T12:39:13Z', armedAt: '2026-10-08T12:39:18Z', actor: 'jpsnover', heldAtArmTime: true, heldLabels: ['consult-hold'] },
  ];
  // 94 seconds apart -- inside SWEEP_BURST_SECONDS (120), so a naive "any 2 hits within the
  // window" burst rule would couple them. Design decision (t/4123 AC): burst membership is
  // computed ONLY among non-held hits. #3142 is held, so it's excluded from the burst pool;
  // #3141 is then the ONLY non-held hit nearby -- a burst of one, which does not escalate.
  assert.ok((Date.parse(hits[1].armedAt) - Date.parse(hits[0].armedAt)) / 1000 < SWEEP_BURST_SECONDS);
  const verdicts = classifySweepHits(hits);
  const v3141 = verdicts.find((v) => v.prNumber === 3141);
  const v3142 = verdicts.find((v) => v.prNumber === 3142);
  assert.equal(v3142.escalate, true, '#3142 escalates on its own held-at-arm-time reason');
  assert.equal(v3141.escalate, false, '#3141 is not held and not part of a non-held burst -- confirm-only');
});
// ── t/4131: ready_for_review -> merged, no arm event, is an ARM-EQUIVALENT hit ─────────────
// TL design correction (p/331#1963): this is exactly what `gh pr ready` + `gh pr merge --auto`
// produces on an already-green PR -- GitHub merges immediately with no arm event at all.
test('REAL FIXTURE #3155 (10-08 sweeper incident): ready->merged in 5s, no arm, not held, not a burst -> confirm-only', () => {
  const events = [
    { prNumber: 3155, event: 'ready_for_review', actor: 'jpsnover', createdAt: '2026-10-08T15:55:31Z' },
    { prNumber: 3155, event: 'merged', actor: 'jpsnover', createdAt: '2026-10-08T15:55:36Z' },
  ];
  const hits = detectSweepSignature(events, new Map([[3155, []]]));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].signatureType, 'merge-equivalent');
  assert.equal(hits[0].deltaSeconds, 5);
  assert.equal(hits[0].heldAtArmTime, false);
  const verdicts = classifySweepHits(hits);
  assert.equal(verdicts[0].escalate, false, '#3155 was not held and not a burst -- confirm-only, matching the Lead\'s fixture note');
});

test('REAL FIXTURE #3172 (10-12, legitimate Worker merge): hold removed before ready, then ready->merged in 11s -> confirm-only', () => {
  // Real sequence: labeled consult-hold 09:42:42 -> unlabeled 09:56:41 -> ready_for_review
  // 09:56:44 -> merged 09:56:55. Live labels now empty. Proves the detector does NOT escalate
  // the normal green-PR --auto merge flow just because it matches the timing shape.
  const events = [
    { prNumber: 3172, event: 'labeled', label: 'consult-hold', actor: 'jpsnover', createdAt: '2026-10-12T09:42:42Z' },
    { prNumber: 3172, event: 'unlabeled', label: 'consult-hold', actor: 'jpsnover', createdAt: '2026-10-12T09:56:41Z' },
    { prNumber: 3172, event: 'ready_for_review', actor: 'jpsnover', createdAt: '2026-10-12T09:56:44Z' },
    { prNumber: 3172, event: 'merged', actor: 'jpsnover', createdAt: '2026-10-12T09:56:55Z' },
  ];
  const hits = detectSweepSignature(events, new Map([[3172, []]]));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].signatureType, 'merge-equivalent');
  assert.equal(hits[0].deltaSeconds, 11);
  assert.equal(hits[0].heldAtArmTime, false);
  const verdicts = classifySweepHits(hits);
  assert.equal(verdicts[0].escalate, false);
});

test('merge-equivalent: held at MERGE time (not scan time) still escalates, via the same backward replay', () => {
  const events = [
    { prNumber: 4000, event: 'labeled', label: 'consult-hold', actor: 'x', createdAt: '2026-10-12T09:00:00Z' },
    { prNumber: 4000, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-12T09:05:00Z' },
    { prNumber: 4000, event: 'merged', actor: 'x', createdAt: '2026-10-12T09:05:30Z' },
  ];
  // Held throughout -- never unlabeled -- so it's held both at merge time and in the live snapshot.
  const hits = detectSweepSignature(events, new Map([[4000, ['consult-hold']]]));
  assert.equal(hits[0].heldAtArmTime, true);
  const verdicts = classifySweepHits(hits);
  assert.equal(verdicts[0].escalate, true);
  assert.match(verdicts[0].reason, /held .* at the moment it was merged/);
});

test('negative arm: an arm event between ready and merged rules out the merge-equivalent pairing (mutually exclusive)', () => {
  const events = [
    { prNumber: 5000, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-12T09:00:00Z' },
    { prNumber: 5000, event: 'auto_squash_enabled', actor: 'x', createdAt: '2026-10-12T09:00:05Z' },
    { prNumber: 5000, event: 'merged', actor: 'x', createdAt: '2026-10-12T09:00:30Z' },
  ];
  const hits = detectSweepSignature(events, new Map([[5000, []]]));
  // Exactly one hit: the ARM pairing (at 5s). No second, merge-equivalent hit for the same
  // ready event, since an arm event occurred strictly between ready and merged.
  assert.equal(hits.length, 1);
  assert.equal(hits[0].signatureType, 'arm');
});

test('negative arm: ready, then a merge MINUTES later, does not fire the merge-equivalent pairing', () => {
  const events = [
    { prNumber: 6000, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-12T09:00:00Z' },
    { prNumber: 6000, event: 'merged', actor: 'x', createdAt: '2026-10-12T09:05:00Z' }, // 5 minutes later
  ];
  const hits = detectSweepSignature(events, new Map([[6000, []]]));
  assert.equal(hits.length, 0);
});

test('a merged event with no preceding ready_for_review is not paired (same as the existing arm logic)', () => {
  const events = [
    { prNumber: 7000, event: 'merged', actor: 'x', createdAt: '2026-10-12T09:00:00Z' },
  ];
  assert.equal(detectSweepSignature(events, new Map([[7000, []]])).length, 0);
});

test('MERGE_EQUIVALENT_WINDOW_SECONDS is wider than SWEEP_WINDOW_SECONDS (GitHub\'s immediate-merge path can take longer than an arm-event write)', () => {
  assert.ok(MERGE_EQUIVALENT_WINDOW_SECONDS > SWEEP_WINDOW_SECONDS);
});

test('sweep burst: 2+ NON-HELD PRs within the burst window -> both escalate', () => {
  const hits = [
    { prNumber: 1, readyAt: '2026-10-08T10:00:00Z', armedAt: '2026-10-08T10:00:05Z', actor: 'x', heldAtArmTime: false, heldLabels: [] },
    { prNumber: 2, readyAt: '2026-10-08T10:01:00Z', armedAt: '2026-10-08T10:01:30Z', actor: 'x', heldAtArmTime: false, heldLabels: [] },
  ];
  const verdicts = classifySweepHits(hits);
  assert.ok(verdicts.every((v) => v.escalate));
});
test('single legitimate owner flow: one PR, not held, no burst -> confirm-only, no escalation', () => {
  const hits = [{ prNumber: 3121, readyAt: '2026-10-07T23:44:00Z', armedAt: '2026-10-07T23:44:05Z', actor: 'tl', heldAtArmTime: false, heldLabels: [] }];
  const verdicts = classifySweepHits(hits);
  assert.equal(verdicts.length, 1);
  assert.equal(verdicts[0].escalate, false);
});
test('two hits on the SAME PR far apart do not count as a burst (burst needs 2+ DISTINCT PRs)', () => {
  const hits = [
    { prNumber: 9, readyAt: '2026-10-08T10:00:00Z', armedAt: '2026-10-08T10:00:05Z', actor: 'x', heldAtArmTime: false, heldLabels: [] },
    { prNumber: 9, readyAt: '2026-10-08T10:01:00Z', armedAt: '2026-10-08T10:01:05Z', actor: 'x', heldAtArmTime: false, heldLabels: [] },
  ];
  const verdicts = classifySweepHits(hits);
  assert.ok(verdicts.every((v) => !v.escalate));
});

// ── idempotent re-run over the same window (D3 support) ──
test('re-running detectSweepSignature over the SAME events twice yields identical hits (idempotent by construction)', () => {
  const events = [
    { prNumber: 101, event: 'ready_for_review', actor: 'x', createdAt: '2026-10-08T10:00:00Z' },
    { prNumber: 101, event: 'auto_squash_enabled', actor: 'x', createdAt: '2026-10-08T10:00:05Z' },
  ];
  assert.deepEqual(detectSweepSignature(events), detectSweepSignature(events));
});

test('constants are sane (Gate Co-Location)', () => {
  assert.ok(QUEUED_STUCK_MINUTES > 0);
  assert.ok(OWNER_SLA_HOURS < TL_SLA_HOURS);
  assert.ok(SWEEP_WINDOW_SECONDS > 0 && SWEEP_WINDOW_SECONDS < SWEEP_BURST_SECONDS);
  assert.deepEqual(REQUIRED_CONTEXTS, ['ci-gate', 'CodeQL', 'joint-gv-guard', 'consult-hold-guard']);
  for (const name of REQUIRED_CONTEXTS) {
    assert.ok(REQUIRED_CONTEXT_PATHS[name], `missing path mapping for ${name}`);
    assert.ok(IN_PROGRESS_STUCK_MINUTES[name] >= 10, `${name} in_progress threshold below the 10min floor`);
  }
});

// ── t/4137 item 5: classifyHealLiveness ──────────────────────────────────────────────
const healRun = (conclusion, overrides = {}) => ({
  path: HEAL_WORKFLOW_PATH, status: 'completed', conclusion, id: 999, ...overrides,
});

test('classifyHealLiveness: a failed heal run on a Dependabot PR -- flagged', () => {
  const pr = { isDependabotAuthor: true, runs: [healRun('failure')] };
  const r = classifyHealLiveness(pr);
  assert.equal(r.class, 'heal-failed');
  assert.equal(r.detail.runId, 999);
  assert.equal(r.detail.conclusion, 'failure');
});

test('classifyHealLiveness: a successful heal run (healed, or no-op/no-drift) -- not flagged', () => {
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [healRun('success')] }), null);
});

test('classifyHealLiveness: a failed heal run on a NON-Dependabot PR -- not flagged (not DevOps automation to fix via this PR)', () => {
  assert.equal(classifyHealLiveness({ isDependabotAuthor: false, runs: [healRun('failure')] }), null);
});

test('classifyHealLiveness: no heal run at all for this head -- not flagged (nothing ran yet, not a failure)', () => {
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [] }), null);
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: undefined }), null);
});

test('classifyHealLiveness: heal run still queued/in_progress -- not flagged (not failed yet, just not done)', () => {
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [healRun(null, { status: 'queued', conclusion: null })] }), null);
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [healRun(null, { status: 'in_progress', conclusion: null })] }), null);
});

// FAULT CHECK: a run at a DIFFERENT path (e.g. ci.yml) with conclusion failure must never be
// mistaken for a heal failure -- proves the function actually keys on HEAL_WORKFLOW_PATH, not
// "any failed run in the list."
test('FAULT CHECK: a failed run at a different workflow path is ignored, not mistaken for a heal failure', () => {
  const pr = { isDependabotAuthor: true, runs: [{ path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'failure', id: 1 }] };
  assert.equal(classifyHealLiveness(pr), null);
});

test('escalationLevel: heal-failed always escalates straight to tl, even at episode age 0 (no owner to ping)', () => {
  assert.equal(escalationLevel('heal-failed', 0), 'tl');
  assert.equal(escalationLevel('heal-failed', 100), 'tl');
});

// ── changes-requested-stale (t/308) ──
// #4930 sat 4h in Design's changes-requested because the fix went to a closed duplicate's branch.
const APP = 'ai-triad-reviewer-jpsnover[bot]';
const HEAD = 'headsha1';
function roleReview({ reviews = [], comments = [], lastPushAt = hoursAgo(5) } = {}) {
  return { reviewerAppLogin: APP, headSha: HEAD, lastPushAt, reviews, comments };
}
const appReview = (body, at, commitId = HEAD, state = 'COMMENTED') => ({ body, login: APP, commitId, submittedAt: at, state });

test('changes-requested-stale: Design requested changes at head 3h ago, no push since -> fires, names reviewer and time, owner on first sight', () => {
  const pr = basePr({ roleReview: roleReview({ reviews: [appReview('Changes requested (Design): fix the tint', hoursAgo(3))] }) });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'changes-requested-stale');
  assert.equal(v.detail.reviewer, 'Design');
  assert.equal(v.detail.requestedAt, hoursAgo(3));
  assert.equal(v.detail.ageHours, 3);
  assert.match(v.detail.remedy, /THIS PR's branch/);
  assert.equal(escalationLevel(v.class, 0), 'owner');
});

test('changes-requested-stale: a push after the request (review bound to an older commit) -> does NOT fire', () => {
  const pr = basePr({ roleReview: roleReview({ reviews: [appReview('Changes requested (Design): fix the tint', hoursAgo(3), 'oldsha')], lastPushAt: hoursAgo(1) }) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'changes-requested-stale');
});

test('changes-requested-stale: a comment-sourced request that predates the latest push -> does NOT fire', () => {
  const comments = [{ body: 'Changes requested (Quality): add a test', login: APP, createdAt: hoursAgo(4), updatedAt: hoursAgo(4) }];
  const pr = basePr({ roleReview: roleReview({ comments, lastPushAt: hoursAgo(1) }) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'changes-requested-stale');
});

test('changes-requested-stale: the same role approves at head after its earlier request -> does NOT fire', () => {
  const reviews = [
    appReview('Changes requested (Design): fix the tint', hoursAgo(4)),
    appReview('Approved (Design): tint fixed', hoursAgo(3), HEAD, 'APPROVED'),
  ];
  const pr = basePr({ roleReview: roleReview({ reviews }) });
  assert.notEqual(classifyBlocker(pr, NOW)?.class, 'changes-requested-stale');
});

test('changes-requested-stale: ANOTHER role approving does not clear the request (#4686 shape) -> still fires, ahead of approved-not-armed', () => {
  const reviews = [
    appReview('Changes requested (Design): fix the tint', hoursAgo(4)),
    appReview('Approved (Quality): tests fine', hoursAgo(3), HEAD, 'APPROVED'),
  ];
  const pr = basePr({ hasApproval: true, roleReview: roleReview({ reviews }) });
  const v = classifyBlocker(pr, NOW);
  assert.equal(v.class, 'changes-requested-stale');
  assert.equal(v.detail.reviewer, 'Design');
});

test('BOUNDARY: a request exactly CHANGES_REQUESTED_STALE_HOURS old does NOT fire; one second past does', () => {
  const at = new Date(NOW - CHANGES_REQUESTED_STALE_HOURS * 3600000).toISOString();
  const atPlus = new Date(NOW - CHANGES_REQUESTED_STALE_HOURS * 3600000 - 1000).toISOString();
  const mk = (t) => basePr({ roleReview: roleReview({ reviews: [appReview('Changes requested (Design): x', t)] }) });
  assert.notEqual(classifyBlocker(mk(at), NOW)?.class, 'changes-requested-stale');
  assert.equal(classifyBlocker(mk(atPlus), NOW)?.class, 'changes-requested-stale');
});

test('changes-requested-stale: a human CHANGES_REQUESTED review (per-login slot) also counts', () => {
  const reviews = [{ body: 'please rename', login: 'someone', commitId: HEAD, submittedAt: hoursAgo(3), state: 'CHANGES_REQUESTED' }];
  const v = classifyBlocker(basePr({ roleReview: roleReview({ reviews }) }), NOW);
  assert.equal(v.class, 'changes-requested-stale');
  assert.equal(v.detail.reviewer, '@someone');
});

test('changes-requested-stale: no roleReview facts supplied -> class never fires (never guessed)', () => {
  assert.notEqual(classifyBlocker(basePr(), NOW)?.class, 'changes-requested-stale');
});

test('changes-requested-stale: a higher-priority blocker (merge conflict) still wins', () => {
  const pr = basePr({ isConflicting: true, roleReview: roleReview({ reviews: [appReview('Changes requested (Design): x', hoursAgo(3))] }) });
  assert.equal(classifyBlocker(pr, NOW).class, 'merge-conflict');
});

test('findStaleChangesRequest: picks the OLDEST of two stale requests', () => {
  const reviews = [
    appReview('Changes requested (Quality): a', hoursAgo(3)),
    appReview('Changes requested (Design): b', hoursAgo(5)),
  ];
  const s = findStaleChangesRequest(roleReview({ reviews }), NOW);
  assert.equal(s.reviewer, 'Design');
});

// Quality #5005 hold: in production pulls.get's `head` has no `commit`, so lastPushAt was always
// null and every comment-sourced request read as at-head. Unknown push time must never fire on a
// comment; a head-bound review still can.
test('changes-requested-stale: lastPushAt unknown -> a comment-sourced request does NOT fire (even after a fix was pushed)', () => {
  const comments = [{ body: 'Changes requested (Quality): add a test', login: APP, createdAt: hoursAgo(4), updatedAt: hoursAgo(4) }];
  for (const lastPushAt of [null, '']) { // (undefined would take roleReview()'s default)
    assert.notEqual(classifyBlocker(basePr({ roleReview: roleReview({ comments, lastPushAt }) }), NOW)?.class, 'changes-requested-stale', `lastPushAt=${lastPushAt}`);
  }
});

test('changes-requested-stale: lastPushAt unknown -> a review-sourced request at head still fires (commitId binding needs no push time)', () => {
  const pr = basePr({ roleReview: roleReview({ reviews: [appReview('Changes requested (Design): x', hoursAgo(3))], lastPushAt: null }) });
  assert.equal(classifyBlocker(pr, NOW)?.class, 'changes-requested-stale');
});

// t/321: a heal run that deliberately did not need to run is not a failure. The heal workflow
// skips on non-npm Dependabot branches, which gave every docker/actions/pip PR a false TL alert.
test('classifyHealLiveness: a SKIPPED or NEUTRAL heal run (non-npm Dependabot branch) -- not flagged', () => {
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [healRun('skipped')] }), null);
  assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [healRun('neutral')] }), null);
});

test('classifyHealLiveness: real failure conclusions still flag (timed_out, cancelled, startup_failure)', () => {
  for (const c of ['timed_out', 'cancelled', 'startup_failure', 'action_required']) {
    assert.equal(classifyHealLiveness({ isDependabotAuthor: true, runs: [healRun(c)] })?.class, 'heal-failed', c);
  }
});

// ── t/535 (Lead p/233#56, t/537#27): no remedy may name a merge route that skips enqueue-pr.mjs ──
test('t/535: both approved-not-armed remedies name enqueue-pr.mjs and never suggest gh pr merge or a direct merge', () => {
  const approved = classifyBlocker(basePr({ hasApproval: true, autoMergeEnabled: false, lastActivityAt: hoursAgo(5) }), NOW);
  const t0 = classifyBlocker(basePr({ hasApproval: false, autoMergeEnabled: false, body: 'Tier: T0\n...' }), NOW);
  for (const v of [approved, t0]) {
    assert.equal(v.class, 'approved-not-armed');
    assert.ok(v.detail.remedy.includes(ENQUEUE_REMEDY), v.detail.remedy);
    const rest = v.detail.remedy.split(ENQUEUE_REMEDY).join('');
    assert.doesNotMatch(rest, /gh pr merge|merge directly|direct merge|\barm it\b|--auto/i, v.detail.remedy);
  }
  assert.match(t0.detail.remedy, /Check the linked ticket first/);
  assert.match(ENQUEUE_REMEDY, /node operations\/devops\/enqueue-pr\.mjs <owner>\/<repo> <N>` from a checkout at origin\/main/);
  assert.match(ENQUEUE_REMEDY, /never gh pr merge or a direct merge/);
});

test('t/535: no remedy string in the classifier source suggests gh pr merge --auto, a direct merge or toggling auto-merge', () => {
  const src = readFileSync(new URL('./stuck-pr-classifier.mjs', import.meta.url), 'utf8');
  const remedies = [...src.matchAll(/remedy:\s*(['`])((?:\.|(?!\1).)*)\1/g)].map((m) => m[2]);
  assert.ok(remedies.length >= 8, `found ${remedies.length} remedy strings`);
  for (const r of remedies) assert.doesNotMatch(r, /gh pr merge --auto|merge directly|toggle auto-merge|(?<![-\w])arm it\b/i, r);
});

test('t/535 (Quality on #5461): the stuck-required-run remedy names no merge route at all, and keeps the run id and the re-run step', () => {
  const src = readFileSync(new URL('./stuck-pr-classifier.mjs', import.meta.url), 'utf8');
  const stuck = [...src.matchAll(/remedy:\s*`(Re-trigger first[^`]*)`/g)].map((m) => m[1]);
  assert.equal(stuck.length, 1);
  assert.doesNotMatch(stuck[0], /gh pr merge|auto-merge|re-arm/i);
  assert.match(stuck[0], /cancel and re-run run \$\{run\.id\}/);
});

// ── t/535 (Lead p/233#82): a user-facing PR without the Design gate is awaiting-design, not approved-not-armed ──
const UI_FILES = ['taxonomy-editor/src/renderer/components/OpEdPanel.tsx'];
const designReview = (kind) => ({
  reviews: [{ body: kind === 'exempt' ? 'Design-exempt (Design): copy-only, no visual change.' : 'Approved (Design): layout checked.', login: 'ai-triad-reviewer-jpsnover[bot]', commitId: 'head1', submittedAt: '2026-11-24T10:00:00Z', state: 'APPROVED' }],
  comments: [], reviewerAppLogin: 'ai-triad-reviewer-jpsnover[bot]', headSha: 'head1', lastPushAt: '2026-11-24T09:00:00Z',
});

test('t/535: green + approved + user-facing files + no Design verdict -> awaiting-design (the #5201 shape), escalates to owner', () => {
  const v = classifyBlocker(basePr({ hasApproval: true, autoMergeEnabled: false, lastActivityAt: hoursAgo(5), files: UI_FILES }), NOW);
  assert.equal(v.class, 'awaiting-design');
  assert.match(v.detail.remedy, /Approved \(Design\):.*Design-exempt.*do not enqueue/s);
  assert.doesNotMatch(v.detail.remedy, /enqueue it with/);
  assert.equal(escalationLevel(v.class, 0), 'owner');
});

test('t/535: a T0 user-facing PR without Design is awaiting-design too', () => {
  assert.equal(classifyBlocker(basePr({ hasApproval: false, autoMergeEnabled: false, body: 'Tier: T0\n...', files: UI_FILES }), NOW)?.class, 'awaiting-design');
});

test('t/535: Approved (Design) or Design-exempt at the head -> approved-not-armed as before', () => {
  for (const kind of ['approved', 'exempt']) {
    const v = classifyBlocker(basePr({ hasApproval: true, autoMergeEnabled: false, lastActivityAt: hoursAgo(5), files: UI_FILES, roleReview: designReview(kind) }), NOW);
    assert.equal(v.class, 'approved-not-armed', kind);
  }
});

test('t/535: no user-facing files, or files not supplied -> approved-not-armed as before (pr-triage supplies files lazily)', () => {
  assert.equal(classifyBlocker(basePr({ hasApproval: true, autoMergeEnabled: false, lastActivityAt: hoursAgo(5), files: ['operations/devops/x.mjs'] }), NOW).class, 'approved-not-armed');
  assert.equal(classifyBlocker(basePr({ hasApproval: true, autoMergeEnabled: false, lastActivityAt: hoursAgo(5) }), NOW).class, 'approved-not-armed');
});

test('t/535: designGatePending reads the gate like the T0 sweep (files and role verdicts)', () => {
  assert.equal(designGatePending({ files: UI_FILES }), true, 'user-facing, no review facts: cannot pass');
  assert.equal(designGatePending({ files: UI_FILES, roleReview: designReview('approved') }), false);
  assert.equal(designGatePending({ files: ['README.md'] }), false);
  assert.equal(designGatePending({}), false);
});

test('t/535: pr-triage reads files only when the first pass says approved-not-armed, and re-classifies', () => {
  const yml = readFileSync(new URL('../../.github/workflows/pr-triage.yml', import.meta.url), 'utf8');
  assert.match(yml, /if \(blocker\?\.class === 'approved-not-armed'\) \{[\s\S]{0,200}pulls\.listFiles[\s\S]{0,200}classifyBlocker\(\{ \.\.\.prFacts, files:/);
});
