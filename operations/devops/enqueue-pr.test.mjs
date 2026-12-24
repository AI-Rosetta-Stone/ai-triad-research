// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4939: converted from vitest (describe/it/expect from 'vitest') to node:test. The file
// imported `vitest`, which isn't installed at the repo root and has no CI wiring anywhere in
// .github/workflows -- `node --test` on this file failed outright before this change. Every
// pre-existing assertion is preserved verbatim; only the test-runner API changed.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { GATE_SCRIPTS, PR_FILES_API_CAP, gateFileChangeVerdict, isGateFile } from './gate-file-change.mjs';
import {
  classifyEnqueueOutcome, formatSilentMissWarning, classifyT1GuardForEnqueue, enqueuePR,
  fetchGuardRun, classifyGhApiError, pickAuthoritativeGuardRun, tierCheckDisagreesAt, approvalFromApiVerdict,
  holdLabelVerdict, holdOverrideComment, releaseHold,
} from './enqueue-pr.mjs';
import { COMMENT_APPROVER_ALLOWLIST } from './t1-approval-at-head.mjs';

test('classifyEnqueueOutcome: is queued when both isInMergeQueue and mergeQueueEntry are present', () => {
  assert.deepEqual(classifyEnqueueOutcome({
    isInMergeQueue: true, mergeQueueEntry: { position: 1, state: 'QUEUED' }, autoMergeRequest: null,
  }), { state: 'queued' });
});

test('classifyEnqueueOutcome: is NOT queued when isInMergeQueue is true but mergeQueueEntry is null (t/4740#1 shape)', () => {
  assert.deepEqual(classifyEnqueueOutcome({ isInMergeQueue: true, mergeQueueEntry: null, autoMergeRequest: null }),
    { state: 'not_armed' });
});

test('classifyEnqueueOutcome: is NOT queued when isInMergeQueue is false, even with a stale mergeQueueEntry', () => {
  assert.deepEqual(classifyEnqueueOutcome({
    isInMergeQueue: false, mergeQueueEntry: { position: 1, state: 'QUEUED' }, autoMergeRequest: null,
  }), { state: 'not_armed' });
});

test('classifyEnqueueOutcome: is not_armed when all fields are null (the #4298 shape, TL p/331#2548)', () => {
  assert.deepEqual(classifyEnqueueOutcome({ isInMergeQueue: false, mergeQueueEntry: null, autoMergeRequest: null }),
    { state: 'not_armed' });
});

test('classifyEnqueueOutcome: is armed_waiting when autoMergeRequest is set but the PR has not entered the queue yet ' +
  '-- required checks still pending (t/4768, PR #4351 incident shape)', () => {
  assert.deepEqual(classifyEnqueueOutcome({
    isInMergeQueue: false,
    mergeQueueEntry: null,
    autoMergeRequest: { mergeMethod: 'MERGE', enabledAt: '2026-11-02T21:50:17Z', enabledBy: { login: 'jpsnover' } },
  }), { state: 'armed_waiting' });
});

// t/4889: data#79/#80. ai-triad-data has no merge queue and allow_auto_merge=false, so
// `gh pr merge --auto` merges at once and every queue field reads null afterwards.
const directMergeAfter = {
  state: 'MERGED', mergedAt: '2026-11-05T09:51:33Z', mergeCommit: { oid: 'f98b5f57' },
  isInMergeQueue: false, mergeQueueEntry: null, autoMergeRequest: null,
};

test('classifyEnqueueOutcome: is merged when the PR became MERGED during this run (direct merge, no queue)', () => {
  assert.deepEqual(classifyEnqueueOutcome(directMergeAfter, { before: { state: 'OPEN' } }), { state: 'merged' });
});

test('classifyEnqueueOutcome: is already_merged when the PR was MERGED before this run (TL t/4889#3)', () => {
  assert.deepEqual(classifyEnqueueOutcome(directMergeAfter, { before: { state: 'MERGED' } }), { state: 'already_merged' });
});

test('classifyEnqueueOutcome: is already_merged, never merged, when the prior state is unknown (does not claim the merge)', () => {
  assert.deepEqual(classifyEnqueueOutcome(directMergeAfter), { state: 'already_merged' });
});

test('classifyEnqueueOutcome: is still not_armed for an OPEN PR with null queue fields, so the fallback path is unchanged', () => {
  assert.deepEqual(classifyEnqueueOutcome(
    { state: 'OPEN', isInMergeQueue: false, mergeQueueEntry: null, autoMergeRequest: null },
    { before: { state: 'OPEN' } },
  ), { state: 'not_armed' });
});

test('classifyEnqueueOutcome: prefers queued over armed_waiting when the PR has genuinely entered the queue', () => {
  assert.deepEqual(classifyEnqueueOutcome({
    isInMergeQueue: true,
    mergeQueueEntry: { position: 1, state: 'QUEUED' },
    autoMergeRequest: { mergeMethod: 'SQUASH', enabledAt: '2026-11-02T21:50:17Z', enabledBy: { login: 'jpsnover' } },
  }), { state: 'queued' });
});

test('formatSilentMissWarning: names the PR, repo, CLI output and prior auto-merge state', () => {
  const msg = formatSilentMissWarning({
    repo: 'AI-Rosetta-Stone/ai-triad-research',
    prNumber: 4262,
    cliOutput: '! The merge strategy for main is set by the merge queue',
    priorAutoMergeRequest: { mergeMethod: 'MERGE', enabledAt: '2026-10-31T18:33:34Z', enabledBy: { login: 'app/github-actions' } },
  });

  assert.match(msg, /WARN:/);
  assert.match(msg, /#4262/);
  assert.match(msg, /AI-Rosetta-Stone\/ai-triad-research/);
  assert.match(msg, /merge strategy for main is set by the merge queue/);
  assert.match(msg, /MERGE/);
  assert.match(msg, /app\/github-actions/);
});

test('formatSilentMissWarning: handles a null prior auto-merge state without throwing', () => {
  const msg = formatSilentMissWarning({ repo: 'o/r', prNumber: 1, cliOutput: '', priorAutoMergeRequest: null });
  assert.match(msg, /null/);
});

// t/4939: the interim refusal, folding in Quality's 3 should-fixes (t/4939#2).
const GHA_SUCCESS = { status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } };
const GHA_FAILURE = { status: 'completed', conclusion: 'failure', app: { slug: 'github-actions' } };
const GHA_IN_PROGRESS = { status: 'in_progress', conclusion: null, app: { slug: 'github-actions' } };
const GHA_QUEUED = { status: 'queued', conclusion: null, app: { slug: 'github-actions' } };
const OTHER_APP_SUCCESS = { status: 'completed', conclusion: 'success', app: { slug: 'some-other-bot' } };

test('classifyT1GuardForEnqueue: T1 + guard failure -> refuse', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: GHA_FAILURE }),
    { allow: false, reason: 'guard_failure', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T1 + guard missing -> refuse (fail-closed)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: null }),
    { allow: false, reason: 'guard_missing', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T1 + guard in_progress -> refuse (fail-closed, the #4648 shape)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: GHA_IN_PROGRESS }),
    { allow: false, reason: 'guard_in_progress', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T1 + guard queued -> refuse (fail-closed)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: GHA_QUEUED }),
    { allow: false, reason: 'guard_queued', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T1 + guard success -> allow', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: GHA_SUCCESS }),
    { allow: true, reason: 'guard_success', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T0 + guard missing -> allow (no approval rule for T0)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T0', isDraft: false, guardRun: null }),
    { allow: true, reason: 'tier_exempt', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T2 + guard pending -> allow (T2 is gated by consult-hold elsewhere)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T2', isDraft: false, guardRun: GHA_IN_PROGRESS }),
    { allow: true, reason: 'tier_exempt', warn: null },
  );
});

test('classifyT1GuardForEnqueue: any tier + guard failure -> refuse, even T0/T2', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T0', isDraft: false, guardRun: GHA_FAILURE }),
    { allow: false, reason: 'guard_failure', warn: null },
  );
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T2', isDraft: false, guardRun: GHA_FAILURE }),
    { allow: false, reason: 'guard_failure', warn: null },
  );
});

test('classifyT1GuardForEnqueue: unparseable tier + guard missing -> refuse (treated as T1, fail-closed)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: null, isDraft: false, guardRun: null }),
    { allow: false, reason: 'guard_missing', warn: null },
  );
});

test('classifyT1GuardForEnqueue: unparseable tier + guard success -> allow (treated as T1, and T1 passes on success)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: null, isDraft: false, guardRun: GHA_SUCCESS }),
    { allow: true, reason: 'guard_success', warn: null },
  );
});

test('classifyT1GuardForEnqueue: draft is refused whatever the tier (should-fix 1) -- T1 draft', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: true, guardRun: GHA_SUCCESS }),
    { allow: false, reason: 'draft', warn: null },
  );
});

test('classifyT1GuardForEnqueue: draft is refused whatever the tier (should-fix 1) -- T0 draft (the #4648 shape)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T0', isDraft: true, guardRun: null }),
    { allow: false, reason: 'draft', warn: null },
  );
});

test('classifyT1GuardForEnqueue: a success run from a non-github-actions app is ignored -> missing-run refusal (should-fix 2)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: OTHER_APP_SUCCESS }),
    { allow: false, reason: 'guard_missing', warn: null },
  );
});

test('classifyT1GuardForEnqueue: T0 + tier-check disagrees -> still allowed, but warns (should-fix 3, WARN-only arm)', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T0', isDraft: false, guardRun: null, tierCheckDisagreesOnT0: true }),
    { allow: true, reason: 'tier_exempt', warn: "tier-check's completed run at this head disagrees with the declared Tier: T0 -- review manually; enqueue-pr does not block on this signal yet (t/4939 follow-up)." },
  );
});

test('classifyT1GuardForEnqueue: T0 + tier-check agrees (or wasn\'t consulted) -> allowed, no warn', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T0', isDraft: false, guardRun: null, tierCheckDisagreesOnT0: false }),
    { allow: true, reason: 'tier_exempt', warn: null },
  );
});

test('classifyT1GuardForEnqueue: tierCheckDisagreesOnT0 is only consulted for T0 -- a T1 PR never gets the warn', () => {
  assert.deepEqual(
    classifyT1GuardForEnqueue({ tier: 'T1', isDraft: false, guardRun: GHA_SUCCESS, tierCheckDisagreesOnT0: true }),
    { allow: true, reason: 'guard_success', warn: null },
  );
});

// t/4939 shim tests (Quality, p/780#25): proving the WIRING, not just the predicate. Moving
// the refusal check below `gh pr merge` in enqueuePR would keep every test above green --
// these three exist specifically to catch that class of regression. `gh` is injected via
// `enqueuePR`'s options so no real CLI call happens in a unit test.

const APP = 'ai-triad-reviewer-jpsnover[bot]';
const PUSHED = '2026-11-09T00:00:00Z';
const appReview = (over = {}) => ({
  author_association: 'NONE', state: 'APPROVED', body: 'Approved (Quality): read it.', submitted_at: '2026-11-09T01:00:00Z',
  commit_id: 'cafebabe', user: { login: APP }, ...over,
});
const sharedComment = (body, at = '2026-11-09T01:00:00Z', login = 'jpsnover') => ({ body, created_at: at, updated_at: at, user: { login } });
function approvalState(over = {}) {
  return {
    pr: { head: { sha: 'cafebabe', ref: 'devops/t1-change' }, body: 'Tier: T1\n\nsome PR body', created_at: '2026-11-08T00:00:00Z' },
    commits: [{ commit: { committer: { date: PUSHED } } }],
    comments: [],
    reviews: [appReview()],
    ...over,
  };
}

function fakeGhTracking() {
  const calls = [];
  // t/537: enqueuePR reads the PR's changed files before anything else. By default this fake
  // answers with one ordinary file, so the tests below exercise what they always did. A test sets
  // `fn.files` (a list of paths, or the string 'throw') and `fn.review` to exercise the gate-file check.
  const fn = (args) => {
    calls.push(args);
    const joined = args.join(' ');
    if (joined.includes('{changed_files}')) {
      if (fn.files === 'throw') throw new Error('gh: HTTP 502');
      return JSON.stringify({ changed_files: fn.changedFilesCount ?? fn.files.length });
    }
    if (joined.includes('/files?per_page=100') && !args.includes('--slurp')) return fn.files.map((f) => JSON.stringify([f, ''])).join('\n');
    if (/\/pulls\/\d+\/reviews\/\d+/.test(joined)) {
      if (!fn.review) throw new Error('gh: Not Found (HTTP 404)');
      return JSON.stringify(fn.review);
    }
    // t/534 part A: the approval reads (fetchApprovalInputs). Default: approved at the head by a
    // reviewer-App review, so every older test still exercises what it always did.
    const last = args[args.length - 1];
    if (args.includes('--slurp')) {
      if (fn.approvalError) throw new Error(fn.approvalError);
      const a = fn.approval;
      if (/\/pulls\/\d+\/commits\?/.test(last)) return JSON.stringify([a.commits]);
      if (/\/pulls\/\d+\/files\?/.test(last)) return JSON.stringify([fn.files.map((x) => (typeof x === 'string' ? { filename: x } : x))]); // t/776
      if (/\/issues\/\d+\/comments\?/.test(last)) return JSON.stringify([a.comments]);
      if (/\/pulls\/\d+\/reviews\?/.test(last)) return JSON.stringify([a.reviews]);
    }
    if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(last)) {
      if (fn.approvalError) throw new Error(fn.approvalError);
      return JSON.stringify({ ...fn.approval.pr, commits: fn.prCommits ?? fn.approval.commits.length, changed_files: fn.files.length });
    }
    return fn.next(args);
  };
  fn.files = ['README.md'];
  fn.review = null;
  fn.approvalError = null;
  fn.approval = approvalState();
  fn.calls = calls;
  fn.next = () => { throw new Error('fakeGhTracking: no response configured for this call'); };
  return fn;
}

// t/556: every shim test runs as if the copy were origin/main's; the currency check itself is tested
// in running-copy-current.test.mjs and by the refusal test below.
// t/656: likewise every shim test runs as if the PR were on a landing vehicle; the vehicle check is
// tested in landing-vehicle.test.mjs and by the ordering tests there.
async function VEHICLE_OK() { return { allow: true, reason: 'train', vehicle: { kind: 'train' } }; }
function CURRENT() { return { ok: true, reason: 'current', mainSha: 'f'.repeat(40), paths: ['operations/devops/enqueue-pr.mjs'] }; }

test('t/556 shim: a stale running copy is refused BEFORE any gh call (no PR read, no guard read, no merge)', async () => {
  const fakeGh = fakeGhTracking();
  fakeGh.next = () => { throw new Error('no gh call may happen'); };
  for (const reason of ['differs', 'missing_on_main', 'fetch_failed', 'read_failed']) {
    const stale = () => ({ ok: false, reason, mainSha: 'f'.repeat(40), detail: 'operations/devops/enqueue-pr.mjs' });
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: stale, gh: fakeGh }), (err) => {
      assert.equal(err.reason, reason);
      assert.equal(err.name, 'ActionableError');
      assert.match(err.message, new RegExp(`refusing to run \\(${reason}\\)[\\s\\S]*Goal:[\\s\\S]*Problem:[\\s\\S]*Location:[\\s\\S]*Next steps:[\\s\\S]*\\.worktrees/main-tools`));
      return true;
    });
  }
  assert.equal(fakeGh.calls.length, 0);
  // A check that returns nothing is a refusal too (fail closed).
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: () => undefined, gh: fakeGh }), (err) => err.reason === 'no_result');
});

const T1_PR_VIEW = JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T1\n\nsome PR body', isDraft: false, labels: [] });

// Both refusal tests mock the FULL happy-path chain (graphql queue reads, pr merge) too, not
// just the calls up to the refusal. If the refusal check were ever moved below `gh pr merge`
// (Quality's own demonstration, p/780#25), these would stop rejecting at all -- `assert.rejects`
// would fail outright -- rather than accidentally "passing" by rejecting for an unrelated
// unmocked-call error. A naive version of these tests that omits the happy-path mocks and
// merely asserts `assert.rejects(...)` is vacuous: it also "passes" when the refusal is gone,
// because the call then hits some OTHER unmocked gh invocation and throws for the wrong reason.
function happyPathNext(prView) {
  let graphqlCalls = 0;
  return (args) => {
    const joined = args.join(' ');
    if (joined.includes('pr view') && joined.includes('headRefOid,body,isDraft')) return prView;
    if (joined.includes('graphql') && joined.includes('enablePullRequestAutoMerge')) {
      throw new Error('the GraphQL fallback mutation must never be called in the success path');
    }
    if (joined.includes('graphql')) {
      graphqlCalls += 1;
      const queued = graphqlCalls > 1;
      return JSON.stringify({ data: { repository: { pullRequest: {
        state: 'OPEN', mergedAt: null, mergeCommit: null,
        isInMergeQueue: queued, mergeQueueEntry: queued ? { position: 1, state: 'QUEUED' } : null,
        headRefOid: 'cafebabe', mergeStateStatus: 'CLEAN', autoMergeRequest: null,
      } } } });
    }
    if (args[0] === 'pr' && args[1] === 'merge') return '✓ Auto-merge enabled';
    return undefined; // let the caller's own next() handle check-runs and anything else
  };
}

// ── t/534 part A: enqueuePR decides from the API-read reviews and comments, never a check run ──
// Every test below mocks the full happy path (graphql queue reads, pr merge) AND a green
// `t1-approval-guard` check run, so a refusal can only come from the API-read approval, and a
// refusal that vanished would reach `gh pr merge`.

const checkRunReads = (fakeGh) => fakeGh.calls.filter((a) => a.join(' ').includes('check-runs') && a.join(' ').includes('t1-approval-guard')).length;
const mergeCalls = (fakeGh) => fakeGh.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length;
// A FORGED green row: same name, same app slug, same external_id, approved summary.
const FORGED_GREEN = JSON.stringify({ check_runs: [{
  name: 't1-approval-guard', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' },
  external_id: 't1-approval-guard:api', started_at: '2026-11-09T05:00:00Z', output: { summary: 'approved after the latest push' },
}] });
function forgedRowFake(approval) {
  const fakeGh = fakeGhTracking();
  if (approval) fakeGh.approval = approval;
  const happy = happyPathNext(T1_PR_VIEW);
  fakeGh.next = (args) => {
    const joined = args.join(' ');
    if (joined.includes('check-runs') && joined.includes('t1-approval-guard')) return FORGED_GREEN;
    const r = happy(args);
    if (r !== undefined) return r;
    throw new Error(`unexpected gh call: ${joined}`);
  };
  return fakeGh;
}

test('t/534 A (Security t/534#5): a FORGED green t1-approval-guard check run does not get an unapproved T1 PR enqueued', async () => {
  const fakeGh = forgedRowFake(approvalState({ reviews: [] }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /refusing to arm\/enqueue.*\(no_approval\)/s);
  assert.equal(mergeCalls(fakeGh), 0);
  assert.equal(checkRunReads(fakeGh), 0, 'the check run is never read for the decision');
});

test('t/534 A: a forged green row does not override an outstanding changes-request either', async () => {
  const fakeGh = forgedRowFake(approvalState({
    reviews: [appReview(), appReview({ state: 'CHANGES_REQUESTED', body: 'Changes requested (Security): fix it.', submitted_at: '2026-11-09T02:00:00Z' })],
  }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(changes_requested\)/);
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A (Security condition 1): an approval only from the shared jpsnover login (comment) is refused', async () => {
  const fakeGh = forgedRowFake(approvalState({ reviews: [], comments: [sharedComment('Approved (Quality): fine.')] }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(no_approval\)/);
  assert.equal(mergeCalls(fakeGh), 0);
});

// Lead t/534 (3): blocking comes only from the reviewer App and OWNER/MEMBER/COLLABORATOR reviews.
const humanReview = (association, over = {}) => ({
  state: 'CHANGES_REQUESTED', body: 'Please fix the edge case.', submitted_at: '2026-11-09T02:00:00Z',
  commit_id: 'cafebabe', user: { login: `user-${association.toLowerCase()}` }, author_association: association, ...over,
});

test('t/534 A (3): a CHANGES_REQUESTED review from an OWNER, MEMBER or COLLABORATOR account blocks', async () => {
  for (const assoc of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    const fakeGh = forgedRowFake(approvalState({ reviews: [appReview(), humanReview(assoc)] }));
    await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(changes_requested\)/, assoc);
    assert.equal(mergeCalls(fakeGh), 0, assoc);
  }
});

test('t/534 A (3): a changes-request from a public account (review or comment), or a shared-login comment, does NOT block', async () => {
  for (const assoc of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR']) {
    const fakeGh = forgedRowFake(approvalState({ reviews: [appReview(), humanReview(assoc)] }));
    const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh });
    assert.equal(result.state, 'queued', assoc);
  }
  const fakeGh = forgedRowFake(approvalState({ comments: [sharedComment('Changes requested (Quality): no.', '2026-11-09T02:00:00Z'), sharedComment('Changes requested (Security): no.', '2026-11-09T02:00:00Z', 'drive-by-account')] }));
  assert.equal((await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh })).state, 'queued');
});

test('t/534 A (3): a changes-request COMMENT from the reviewer App still blocks', async () => {
  const fakeGh = forgedRowFake(approvalState({ comments: [sharedComment('Changes requested (Security): fix it.', '2026-11-09T02:00:00Z', APP)] }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(changes_requested\)/);
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A: an App review bound to an OLDER head is not an approval at this head', async () => {
  const fakeGh = forgedRowFake(approvalState({ reviews: [appReview({ commit_id: '0ldhead00' })] }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(no_approval\)/);
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A: self-approval by the branch owner role is refused', async () => {
  const fakeGh = forgedRowFake(approvalState({ reviews: [appReview({ body: 'Approved (DevOps): mine.' })] }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /refusing to arm\/enqueue/);
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A (Security condition 2): a failed API read is refused with a WARN, and gh pr merge is never invoked', async () => {
  const fakeGh = forgedRowFake();
  fakeGh.approvalError = 'gh: HTTP 502';
  const warnMock = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 9, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /could not verify the approval at cafebabe[\s\S]*HTTP 502/);
    assert.ok(warnMock.mock.calls.some((c) => /WARN: enqueue-pr could not read the reviews/.test(String(c.arguments[0]))));
  } finally {
    warnMock.mock.restore();
  }
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A (Security condition 2): a head that moved between the PR view and the API read is refused', async () => {
  const fakeGh = forgedRowFake(approvalState({ pr: { head: { sha: 'feedface', ref: 'devops/t1-change' }, body: 'Tier: T1', created_at: PUSHED } }));
  const warnMock = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 9, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /head moved: expected cafebabe, the API reads feedface/);
  } finally { warnMock.mock.restore(); }
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A (Security condition 2): a commit list the API may have cut short is refused', async () => {
  const fakeGh = forgedRowFake();
  fakeGh.prCommits = 3; // the PR reports more commits than the list returned
  const warnMock = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 9, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /commit list may be cut short \(listed 1, the PR reports 3/);
  } finally { warnMock.mock.restore(); }
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A: positive control -- a reviewer-App approval bound to the head DOES reach gh pr merge, without reading any check run', async () => {
  const fakeGh = forgedRowFake();
  const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh });
  assert.equal(result.state, 'queued');
  assert.equal(mergeCalls(fakeGh), 1);
  assert.equal(checkRunReads(fakeGh), 0);
});

// Lead t/534 (1): the real forgery path. lastPushAt used to be the head commit's committer date, which
// the PR author sets. An App approval comment posted at 01:00 for an OLD head; the author then pushes
// new code whose commit is back-dated to 00:00 (git commit --date). The old code read the comment as
// "after the push" and enqueued the new, unreviewed head. Comments never approve now.
test('t/534 A (1): BACKDATED PUSH -- an old App approval comment does not approve a new head whose commit is back-dated', async () => {
  const fakeGh = forgedRowFake(approvalState({
    reviews: [appReview({ commit_id: '0ldhead00', submitted_at: '2026-11-09T01:00:00Z' })], // the real approval, on the old head
    comments: [sharedComment('Approved (Quality): fine.', '2026-11-09T01:00:00Z', APP)],    // its comment form
    commits: [{ commit: { committer: { date: '2026-11-09T00:00:00Z' } } }],                // new head, back-dated before both
  }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(no_approval\)/);
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A (1): an App approval COMMENT alone never approves, whatever its time', async () => {
  for (const at of ['2026-11-09T01:00:00Z', '2099-01-01T00:00:00Z']) {
    const fakeGh = forgedRowFake(approvalState({ reviews: [], comments: [sharedComment('Approved (Quality): fine.', at, APP)] }));
    await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(no_approval\)/, at);
  }
});

// Lead t/534 (2): T2 needs the same reviewer-App review as T1 (TL ruling; merge-approval does it).
const T2_VIEW = JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T2\n\nA consult-gated change.', isDraft: false, labels: [] });
function t2Fake(approval) {
  const fakeGh = forgedRowFake(approval);
  fakeGh.approval.pr = { ...fakeGh.approval.pr, body: 'Tier: T2\n\nA consult-gated change.' };
  const happy = happyPathNext(T2_VIEW);
  fakeGh.next = (args) => {
    const joined = args.join(' ');
    if (joined.includes('check-runs')) return FORGED_GREEN;
    const r = happy(args);
    if (r !== undefined) return r;
    throw new Error(`unexpected gh call: ${joined}`);
  };
  return fakeGh;
}

test('t/534 A (2): a T2 PR with no reviewer-App review at the head is refused (no longer exempt)', async () => {
  const fakeGh = t2Fake(approvalState({ reviews: [] }));
  await assert.rejects(() => enqueuePR('o/r', 7, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(no_approval\)/);
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A (2): a T2 PR with a reviewer-App review at the head proceeds', async () => {
  const fakeGh = t2Fake(approvalState());
  assert.equal((await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh })).state, 'queued');
});

test('t/534 A: a T0 PR reads no approval data at all (exempt, unchanged)', async () => {
  const fakeGh = forgedRowFake();
  fakeGh.approvalError = 'must not be read';
  const happy = happyPathNext(JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T0\n\nbody', isDraft: false, labels: [] }));
  fakeGh.next = (args) => {
    const joined = args.join(' ');
    if (joined.includes('check-runs') && joined.includes('tier-check')) return JSON.stringify({ check_runs: [] });
    const r = happy(args);
    if (r !== undefined) return r;
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh });
  assert.equal(result.state, 'queued');
  assert.equal(fakeGh.calls.filter((a) => a.includes('--slurp')).length, 0);
});

test('t/534 A: an undeclared tier is evaluated as T1 (fail closed): no approval -> refused', async () => {
  const fakeGh = forgedRowFake(approvalState({ reviews: [] }));
  const happy = happyPathNext(JSON.stringify({ headRefOid: 'cafebabe', body: 'no tier line', isDraft: false, labels: [] }));
  fakeGh.next = (args) => {
    const joined = args.join(' ');
    if (joined.includes('check-runs')) return FORGED_GREEN;
    const r = happy(args);
    if (r !== undefined) return r;
    throw new Error(`unexpected gh call: ${joined}`);
  };
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /\(no_tier_line\)/); // t/751: refused outright, not only for want of an approval
  assert.equal(mergeCalls(fakeGh), 0);
});

test('t/534 A pure: approvalFromApiVerdict fails closed on missing or malformed inputs, and never throws', () => {
  const base = { tier: 'T1', isDraft: false, headSha: 'cafebabe' };
  assert.equal(approvalFromApiVerdict({ ...base, inputs: undefined }).reason, 'approval_lookup_error');
  assert.equal(approvalFromApiVerdict({ ...base, inputs: { error: new Error('x') } }).reason, 'approval_lookup_error');
  assert.equal(approvalFromApiVerdict({ ...base, inputs: { pr: null, commits: [], comments: [], reviews: [] } }).reason, 'approval_lookup_error');
  assert.equal(approvalFromApiVerdict({ ...base, inputs: approvalState(), evaluate: () => { throw new Error('boom'); } }).reason, 'approval_cannot_evaluate');
  assert.equal(approvalFromApiVerdict({ ...base, isDraft: true, inputs: approvalState() }).reason, 'draft');
  assert.equal(approvalFromApiVerdict({ ...base, inputs: approvalState() }).reason, 'approved_at_head');
});

test('t/534 A: COMMENT_APPROVER_ALLOWLIST holds the reviewer App only, never the shared login', () => {
  assert.deepEqual([...COMMENT_APPROVER_ALLOWLIST], [APP]);
  assert.ok(!COMMENT_APPROVER_ALLOWLIST.includes('jpsnover'));
});

// t/4939 live incident (#4694 enqueue refusal, 2026-11-09): ci.yml also has a job named
// `t1-approval-guard`, co-located for the merge_group queue re-check, which legitimately
// SKIPS on every normal pull_request event (its `if:` only matches merge_group). That skip
// shares the exact check-run name with the real PR-side gate (`t1-approval-guard.yml`). Picking
// "latest by started_at" is a timing race: ci.yml is a large, slow, many-job workflow that often
// finishes its meaningless skip AFTER the single-job standalone gate finishes its real success --
// shadowing a genuine approval purely by luck of the clock.
test('pickAuthoritativeGuardRun: a later SKIPPED run never shadows an earlier real success (the #4694 race)', () => {
  const runs = [
    { status: 'completed', conclusion: 'success', started_at: '2026-11-09T17:08:58Z' },
    { status: 'completed', conclusion: 'skipped', started_at: '2026-11-09T17:14:43Z' },  // later, but meaningless
  ];
  assert.equal(pickAuthoritativeGuardRun(runs).conclusion, 'success');
});

test('pickAuthoritativeGuardRun: a later SKIPPED run never shadows an earlier FAILURE either (fail-closed, not fail-open)', () => {
  const runs = [
    { status: 'completed', conclusion: 'failure', started_at: '2026-11-09T17:08:58Z' },
    { status: 'completed', conclusion: 'skipped', started_at: '2026-11-09T17:14:43Z' },
  ];
  assert.equal(pickAuthoritativeGuardRun(runs).conclusion, 'failure');
});

test('pickAuthoritativeGuardRun: among several non-skipped runs, the latest still wins (unchanged prior behavior)', () => {
  const runs = [
    { status: 'completed', conclusion: 'failure', started_at: '2026-11-09T17:00:00Z' },
    { status: 'completed', conclusion: 'success', started_at: '2026-11-09T17:08:58Z' },  // latest real evaluation
    { status: 'completed', conclusion: 'skipped', started_at: '2026-11-09T17:14:43Z' },
  ];
  assert.equal(pickAuthoritativeGuardRun(runs).conclusion, 'success');
});

test('pickAuthoritativeGuardRun: all runs skipped -> falls back to the latest skip (still correctly fail-closed)', () => {
  const runs = [
    { status: 'completed', conclusion: 'skipped', started_at: '2026-11-09T17:00:00Z' },
    { status: 'completed', conclusion: 'skipped', started_at: '2026-11-09T17:14:43Z' },
  ];
  const r = pickAuthoritativeGuardRun(runs);
  assert.equal(r.conclusion, 'skipped');
  assert.equal(r.started_at, '2026-11-09T17:14:43Z');
});

test('pickAuthoritativeGuardRun: empty/null input returns null', () => {
  assert.equal(pickAuthoritativeGuardRun([]), null);
  assert.equal(pickAuthoritativeGuardRun(null), null);
  assert.equal(pickAuthoritativeGuardRun(undefined), null);
});

test('fetchGuardRun: a later ci.yml merge_group skip does not shadow an earlier t1-approval-guard.yml success (live #4694 shape), real argv still has -X GET', () => {
  const calls = [];
  const fakeGh = (args) => {
    calls.push(args);
    const joined = args.join(' ');
    if (joined.includes('check-runs') && joined.includes('t1-approval-guard')) {
      return JSON.stringify({ check_runs: [
        // The REAL gate (t1-approval-guard.yml), finished first.
        { status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, started_at: '2026-11-09T17:08:58Z' },
        // ci.yml's co-located merge_group-only job, finished later on this ordinary PR run,
        // legitimately skipped since github.event_name != 'merge_group'.
        { status: 'completed', conclusion: 'skipped', app: { slug: 'github-actions' }, started_at: '2026-11-09T17:14:43Z' },
      ] });
    }
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const result = fetchGuardRun('o/r', 'abc123', fakeGh);
  assert.equal(result.lookupError, false);
  assert.equal(result.run.conclusion, 'success');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('-X'), 'argv must include -X GET, not just -F (t/4939 regression)');
  assert.ok(calls[0].includes('GET'), 'argv must include -X GET, not just -F (t/4939 regression)');
});

// t/4939 live incident (Lead, p/648#361): `enqueue-pr.mjs:154`/`:167` passed `-F check_name=X`
// with no `-X GET` -- any `-F`/`-f` flag makes `gh api` default to POST, which 404s a GET-only
// route. Every prior test mocked `ghFn` without checking the ARGV it was called with, so this
// shipped silently and blocked every T1 enqueue (fail-closed, but still blocked real work).

test('fetchGuardRun: the real argv passed to ghFn includes -X GET (t/4939 regression guard)', () => {
  const calls = [];
  const fakeGh = (args) => {
    calls.push(args);
    return JSON.stringify({ check_runs: [
      { status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, started_at: '2026-11-09T00:00:00Z' },
    ] });
  };
  const result = fetchGuardRun('o/r', 'abc123', fakeGh);
  assert.equal(calls.length, 1);
  const xIndex = calls[0].indexOf('-X');
  assert.notEqual(xIndex, -1, `expected -X in argv, got: ${JSON.stringify(calls[0])}`);
  assert.equal(calls[0][xIndex + 1], 'GET', `expected -X GET, got: ${JSON.stringify(calls[0])}`);
  assert.equal(result.run?.conclusion, 'success');
});

// t/4950: tierCheckDisagreesAt used to `catch { return false; }`, so a failed lookup read exactly
// like "tier-check agrees". It now WARNs and marks the result as a lookup error (still
// non-blocking), mirroring fetchGuardRun's { run, lookupError, error } shape.

function tierCheckRun(conclusion, startedAt = '2026-11-09T00:00:00Z') {
  return { status: 'completed', conclusion, app: { slug: 'github-actions' }, started_at: startedAt };
}

test('tierCheckDisagreesAt: the real argv passed to ghFn includes -X GET (t/4939 regression guard)', () => {
  const calls = [];
  const fakeGh = (args) => { calls.push(args); return JSON.stringify({ check_runs: [tierCheckRun('success')] }); };
  tierCheckDisagreesAt('o/r', 'abc123', fakeGh);
  assert.equal(calls.length, 1);
  const xIndex = calls[0].indexOf('-X');
  assert.notEqual(xIndex, -1, `expected -X in argv, got: ${JSON.stringify(calls[0])}`);
  assert.equal(calls[0][xIndex + 1], 'GET', `expected -X GET, got: ${JSON.stringify(calls[0])}`);
  assert.ok(calls[0].includes('check_name=tier-check'));
});

// t/877 (SO on #5691): a later SKIPPED tier-check run (a label event the job-level filter skips) must not hide an earlier failure.
test('t/877 tierCheckDisagreesAt: failure then a LATER skipped run still disagrees (the WARN is not hidden); skipped only does not', () => {
  const at = (runs) => tierCheckDisagreesAt('o/r', 'abc123', () => JSON.stringify({ check_runs: runs }));
  assert.deepEqual(at([tierCheckRun('failure', '2026-11-09T00:00:00Z'), tierCheckRun('skipped', '2026-11-09T00:05:00Z')]), { disagrees: true, lookupError: false });
  assert.deepEqual(at([tierCheckRun('skipped', '2026-11-09T00:05:00Z'), tierCheckRun('failure', '2026-11-09T00:00:00Z')]), { disagrees: true, lookupError: false }, 'input order does not matter');
  assert.deepEqual(at([tierCheckRun('skipped', '2026-11-09T00:05:00Z')]), { disagrees: false, lookupError: false }, 'skipped only: no WARN');
  assert.deepEqual(at([tierCheckRun('skipped', '2026-11-09T00:05:00Z'), tierCheckRun('skipped', '2026-11-09T00:06:00Z')]), { disagrees: false, lookupError: false });
  // the old behaviours stay: the latest NON-skipped decides
  assert.deepEqual(at([tierCheckRun('failure', '2026-11-09T00:00:00Z'), tierCheckRun('success', '2026-11-09T00:05:00Z'), tierCheckRun('skipped', '2026-11-09T00:09:00Z')]), { disagrees: false, lookupError: false }, 'a later success clears an earlier failure');
  assert.deepEqual(at([tierCheckRun('success', '2026-11-09T00:00:00Z'), tierCheckRun('failure', '2026-11-09T00:05:00Z'), tierCheckRun('skipped', '2026-11-09T00:09:00Z')]), { disagrees: true, lookupError: false });
  // an in-progress or foreign-app run is still ignored
  assert.deepEqual(at([{ ...tierCheckRun('failure'), status: 'in_progress' }]), { disagrees: false, lookupError: false });
  assert.deepEqual(at([{ ...tierCheckRun('failure'), app: { slug: 'other' } }]), { disagrees: false, lookupError: false });
});

test('tierCheckDisagreesAt: a thrown lookup WARNs (naming repo, SHA and error) and is marked lookupError, not agreement', () => {
  const boom = new Error('HTTP 502: simulated outage');
  const warnMock = mock.method(console, 'warn', () => {});
  let result;
  try {
    result = tierCheckDisagreesAt('o/r', 'deadbeef', () => { throw boom; });
    assert.equal(warnMock.mock.calls.length, 1);
    const msg = String(warnMock.mock.calls[0].arguments[0]);
    assert.match(msg, /^WARN: /);
    assert.match(msg, /o\/r/);
    assert.match(msg, /deadbeef/);
    assert.match(msg, /simulated outage/);
  } finally {
    warnMock.mock.restore();
  }
  assert.equal(result.lookupError, true);
  assert.equal(result.disagrees, false);
  assert.equal(result.error, boom);
});

test('tierCheckDisagreesAt: unparseable JSON is also a WARNed lookupError', () => {
  const warnMock = mock.method(console, 'warn', () => {});
  let result;
  try {
    result = tierCheckDisagreesAt('o/r', 'deadbeef', () => 'not json');
    assert.equal(warnMock.mock.calls.length, 1);
  } finally {
    warnMock.mock.restore();
  }
  assert.equal(result.lookupError, true);
  assert.equal(result.disagrees, false);
});

test('tierCheckDisagreesAt: a failure conclusion -> disagrees, no lookupError, no WARN', () => {
  const warnMock = mock.method(console, 'warn', () => {});
  let result;
  try {
    result = tierCheckDisagreesAt('o/r', 'abc', () => JSON.stringify({ check_runs: [tierCheckRun('failure')] }));
    assert.equal(warnMock.mock.calls.length, 0);
  } finally {
    warnMock.mock.restore();
  }
  assert.deepEqual(result, { disagrees: true, lookupError: false });
});

test('tierCheckDisagreesAt: a success conclusion -> agrees, no lookupError, no WARN', () => {
  const warnMock = mock.method(console, 'warn', () => {});
  let result;
  try {
    result = tierCheckDisagreesAt('o/r', 'abc', () => JSON.stringify({ check_runs: [tierCheckRun('success')] }));
    assert.equal(warnMock.mock.calls.length, 0);
  } finally {
    warnMock.mock.restore();
  }
  assert.deepEqual(result, { disagrees: false, lookupError: false });
});

test('tierCheckDisagreesAt: the latest completed github-actions run wins (older failure, newer success -> agrees)', () => {
  const result = tierCheckDisagreesAt('o/r', 'abc', () => JSON.stringify({ check_runs: [
    tierCheckRun('failure', '2026-11-09T00:00:00Z'),
    tierCheckRun('success', '2026-11-09T01:00:00Z'),
    { ...tierCheckRun('failure', '2026-11-09T02:00:00Z'), app: { slug: 'some-other-app' } },
  ] }));
  assert.deepEqual(result, { disagrees: false, lookupError: false });
});

test('enqueuePR shim: a T0 PR whose tier-check lookup fails still proceeds (non-blocking) but WARNs about tier-check', async () => {
  const fakeGh = fakeGhTracking();
  const happy = happyPathNext(JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T0\n\nbody', isDraft: false, labels: [] }));
  fakeGh.next = (args) => {
    const joined = args.join(' ');
    if (joined.includes('check-runs') && joined.includes('t1-approval-guard')) return JSON.stringify({ check_runs: [] });
    if (joined.includes('check-runs') && joined.includes('tier-check')) throw new Error('simulated tier-check API failure');
    const r = happy(args);
    if (r !== undefined) return r;
    throw new Error(`unexpected gh call: ${joined}`);
  };
  const warnMock = mock.method(console, 'warn', () => {});
  let result;
  try {
    result = await enqueuePR('o/r', 11, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh });
    assert.ok(warnMock.mock.calls.some((c) => /WARN: .*tier-check.*simulated tier-check API failure/.test(String(c.arguments[0]))));
  } finally {
    warnMock.mock.restore();
  }
  assert.equal(result.state, 'queued');
  assert.equal(fakeGh.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length, 1);
});

test('classifyGhApiError: a 404 is not_found (fail, not skip -- TL, p/648#363)', () => {
  assert.equal(classifyGhApiError(new Error('gh: Not Found (HTTP 404)')), 'not_found');
});

test('classifyGhApiError: a 5xx is server_error (skip, not fail -- a GitHub blip must never red the gate)', () => {
  assert.equal(classifyGhApiError({ stderr: 'HTTP 503 Service Unavailable' }), 'server_error');
  assert.equal(classifyGhApiError({ stderr: 'HTTP 500 Internal Server Error' }), 'server_error');
});

test('classifyGhApiError: a network failure is network_error (skip, not fail)', () => {
  assert.equal(classifyGhApiError(new Error('could not resolve host: api.github.com')), 'network_error');
  assert.equal(classifyGhApiError(new Error('connect ECONNREFUSED 140.82.112.6:443')), 'network_error');
});

test('classifyGhApiError: anything else (including an unparseable response shape) is unknown (fail)', () => {
  assert.equal(classifyGhApiError(new Error('Unexpected token W in JSON at position 0')), 'unknown');
  assert.equal(classifyGhApiError(undefined), 'unknown');
});

// LIVE, read-only (TL ask, p/648#362/#363): exercises the REAL `gh` binary against a fixed,
// known commit -- #4675's own HEAD sha (never its squash-merge commit, which carries no
// check-run of its own -- checks run against the PR's head, not the synthetic merge commit) --
// to prove the actual invocation (not a mock) returns a run, not a 404. Skips (never fails)
// when no token is available, or on a transient network/5xx; only a 404 or an unparseable
// shape fails, since that is exactly the class of regression this incident was.
test('fetchGuardRun: LIVE call against a fixed known commit (#4675 head SHA) returns a real run', (t) => {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    t.skip('GH_TOKEN/GITHUB_TOKEN not set in this environment -- skipping the live gh api call');
    return;
  }
  const KNOWN_SHA = 'f505537d90ca7cd3e0aa79dccb23aaea1cb0db90'; // #4675's own head SHA (t/4939), NOT its merge commit d0b4ee2b8
  // Quality nit (p/780#35): prefer the runner-provided slug (GITHUB_REPOSITORY, set by Actions)
  // over the hard-coded one, given the org move (e/293) -- falls back to the hard-coded slug
  // when run locally, where that env var isn't set.
  const REPO = process.env.GITHUB_REPOSITORY || 'AI-Rosetta-Stone/ai-triad-research';
  const result = fetchGuardRun(REPO, KNOWN_SHA);
  if (result.lookupError) {
    const cls = classifyGhApiError(result.error);
    if (cls === 'network_error' || cls === 'server_error') {
      t.skip(`transient (${cls}), not a regression: ${result.error?.message ?? result.error}`);
      return;
    }
    assert.fail(`fetchGuardRun failed with a non-transient error (${cls}): ${result.error?.message ?? result.error}`);
  }
  assert.ok(result.run, 'expected a real t1-approval-guard run on the known commit, got none');
  assert.equal(result.run.app?.slug, 'github-actions');
});

// t/73: expectedHeadOid pins the enqueue to the head the caller verified.
const guardSuccessNext = (prView) => {
  const happy = happyPathNext(prView);
  return (args) => {
    const joined = args.join(' ');
    if (joined.includes('check-runs') && joined.includes('t1-approval-guard')) {
      return JSON.stringify({ check_runs: [
        { status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, started_at: '2026-11-09T00:00:00Z' },
      ] });
    }
    const r = happy(args);
    if (r !== undefined) return r;
    throw new Error(`unexpected gh call: ${joined}`);
  };
};

test('enqueuePR shim (t/73): expectedHeadOid that no longer matches the head is refused before any guard read or gh pr merge', async () => {
  const fakeGh = fakeGhTracking();
  fakeGh.next = guardSuccessNext(T1_PR_VIEW);
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, expectedHeadOid: 'deadbeef' }), /head moved from deadbeef to cafebabe/);
  assert.equal(fakeGh.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length, 0);
  assert.equal(fakeGh.calls.filter((a) => a.join(' ').includes('check-runs')).length, 0);
});

test('enqueuePR shim (t/73): a matching expectedHeadOid proceeds and pins --match-head-commit to it', async () => {
  const fakeGh = fakeGhTracking();
  fakeGh.next = guardSuccessNext(T1_PR_VIEW);
  await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, expectedHeadOid: 'cafebabe' });
  const merges = fakeGh.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge');
  assert.equal(merges.length, 1);
  assert.deepEqual(merges[0].slice(-2), ['--match-head-commit', 'cafebabe']);
});

// ── t/537: gate-file changes need a named Tech Lead or Security review at the head ──────────────
// Every shim test below gives the PR a GREEN guard and the full happy path, so the only thing that
// can refuse is the gate-file check, and a refusal that vanished would reach `gh pr merge`.

const merges = (fakeGh) => fakeGh.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length;
const guardReads = (fakeGh) => fakeGh.calls.filter((a) => a.join(' ').includes('check-runs')).length;
const tlReview = (over = {}) => ({
  id: 77, user: { login: 'ai-triad-reviewer-jpsnover[bot]' }, state: 'APPROVED', commit_id: 'cafebabe', submitted_at: '2026-11-09T01:00:00Z',
  body: 'Approved (Tech Lead): workflow diff read.', author_association: 'NONE', ...over,
});
function gateFake(prView, files, review = null) {
  const fakeGh = fakeGhTracking();
  fakeGh.next = guardSuccessNext(prView);
  fakeGh.files = files;
  fakeGh.review = review;
  return fakeGh;
}
const T0_VIEW = JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T0\n\nbody', isDraft: false, labels: [] });

test('t/537 shim: a T1 PR with a green guard that changes a workflow is refused before any guard read or merge', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['README.md', '.github/workflows/ci.yml']);
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /gate_files_no_override[\s\S]*\.github\/workflows\/ci\.yml/);
  assert.equal(merges(fakeGh), 0);
  assert.equal(guardReads(fakeGh), 0);
});

test('t/537 shim: the refusal applies to T0 too, and to a gate script', async () => {
  const fakeGh = gateFake(T0_VIEW, ['operations/devops/t1-approval-at-head.mjs']);
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /gate_files_no_override/);
  assert.equal(merges(fakeGh), 0);
});

test('t/537 shim: an unreadable change list is refused (fail closed), with a WARN', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, 'throw');
  const warn = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /files_unreadable/);
    assert.ok(warn.mock.calls.some((c) => /could not read the changed files/.test(String(c.arguments[0]))));
  } finally { warn.mock.restore(); }
  assert.equal(merges(fakeGh), 0);
});

test('t/537 shim: a change list shorter than the PR reports is refused (possibly cut short)', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['README.md']);
  fakeGh.changedFilesCount = 2;
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /files_unreadable[\s\S]*listed 1 changed file\(s\) but the PR reports 2/);
  assert.equal(merges(fakeGh), 0);
});

test('t/537 shim: a named Tech Lead review at the head releases it, is logged, and the PR reaches gh pr merge', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['.github/workflows/ci.yml'], tlReview());
  const log = mock.method(console, 'log', () => {});
  let line;
  try {
    const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, gateChangeReviewId: '77', by: 'lead-id' });
    assert.equal(result.ok, true);
    line = log.mock.calls.map((c) => String(c.arguments[0])).find((l) => l.startsWith('GATE-CHANGE-OVERRIDE'));
  } finally { log.mock.restore(); }
  assert.equal(merges(fakeGh), 1);
  assert.match(line, /repo=o\/r pr=42 head=cafebabe review=77 approver="Tech Lead" by=lead-id .*files=\.github\/workflows\/ci\.yml/);
});

test('t/537 shim: a Security review releases it too', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['.github/workflows/ci.yml'], tlReview({ body: 'Approved (Security): read.' }));
  const log = mock.method(console, 'log', () => {});
  try {
    await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, gateChangeReviewId: '77', by: 'lead-id' });
  } finally { log.mock.restore(); }
  assert.equal(merges(fakeGh), 1);
});

for (const [name, review, re] of [
  ['bound to an older head', tlReview({ commit_id: '0ldhead00' }), /override_invalid[\s\S]*not the current head/],
  ['from another account', tlReview({ user: { login: 'jpsnover' } }), /override_invalid[\s\S]*not the reviewer App/],
  ['dismissed', tlReview({ state: 'DISMISSED' }), /override_invalid[\s\S]*not APPROVED/],
  ['by a role that may not release it', tlReview({ body: 'Approved (Quality): fine.' }), /override_invalid[\s\S]*does not start with/],
  ['with the role only mentioned later in the body', tlReview({ body: 'Looks fine. Approved (Tech Lead): yes' }), /override_invalid/],
  ['that cannot be read', null, /override_unreadable/],
]) {
  test(`t/537 shim: a named review ${name} does not release it`, async () => {
    const fakeGh = gateFake(T1_PR_VIEW, ['.github/workflows/ci.yml'], review);
    const warn = mock.method(console, 'warn', () => {});
    try {
      await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, gateChangeReviewId: '77', by: 'lead-id' }), re);
    } finally { warn.mock.restore(); }
    assert.equal(merges(fakeGh), 0);
  });
}

test('t/537 shim: a valid override without --by is refused', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['.github/workflows/ci.yml'], tlReview());
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, gateChangeReviewId: '77' }), /override_without_by/);
  assert.equal(merges(fakeGh), 0);
});

test('t/537 shim: a review id that is not a number is never sent to the API', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['.github/workflows/ci.yml'], tlReview());
  const warn = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, gateChangeReviewId: '77/../../x', by: 'lead-id' }), /override_unreadable/);
  } finally { warn.mock.restore(); }
  assert.equal(fakeGh.calls.filter((a) => a.join(' ').includes('/reviews/')).length, 0);
});

test('t/537 shim: a PR with no gate files proceeds as before', async () => {
  const fakeGh = gateFake(T1_PR_VIEW, ['taxonomy-editor/src/a.ts']);
  const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh });
  assert.equal(result.ok, true);
  assert.equal(merges(fakeGh), 1);
});

test('t/537 pure: isGateFile covers workflows, composite actions and the gate scripts, and nothing else', () => {
  for (const p of ['.github/workflows/ci.yml', '.github/workflows/sub/x.yaml', '.github/actions/setup/action.yml', '.github/ci/required-contexts.json', 'operations/devops/t0-enqueue-sweep.mjs', 'operations/devops/infra-rearm-sweep.mjs', ...GATE_SCRIPTS, './.github/workflows/a.yml', '.github\\workflows\\a.yml']) {
    assert.equal(isGateFile(p), true, p);
  }
  for (const p of ['README.md', 'docs/.github/workflows/ci.yml', '.github/dependabot.yml', '.github/cicd/x.json', 'operations/devops/gh-budget.mjs', 'operations/devops/t0-enqueue-sweep.test.mjs', 'operations/devops/enqueue-pr.test.mjs', '', null, undefined]) {
    assert.equal(isGateFile(p), false, String(p));
  }
});

test('t/537 pure: a renamed workflow counts under its old name, and the API cap is unreadable', () => {
  const base = { headSha: 'cafebabe', override: null };
  const renamed = gateFileChangeVerdict({ ...base, files: { paths: ['docs/moved.yml', '.github/workflows/old.yml'], listedCount: 1, expectedCount: 1 } });
  assert.equal(renamed.reason, 'gate_files_no_override');
  const capped = gateFileChangeVerdict({ ...base, files: { paths: Array.from({ length: PR_FILES_API_CAP }, (_, i) => `f${i}`), listedCount: PR_FILES_API_CAP, expectedCount: PR_FILES_API_CAP } });
  assert.equal(capped.reason, 'files_unreadable');
  assert.equal(gateFileChangeVerdict({ ...base, files: { paths: null } }).reason, 'files_unreadable');
  assert.equal(gateFileChangeVerdict({ ...base, files: undefined }).reason, 'files_unreadable');
});

// ── t/132: the `no-auto-enqueue` label refuses unless --override-hold ──
// Each shim test runs on the full happy path (gateFake: non-gate files, green guard, approved T1),
// so a refusal can only come from the label, and a removed refusal would reach `gh pr merge`.
const labelledView = (labels) => JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T1\n\nsome PR body', isDraft: false, labels });
const fileReads = (fakeGh) => fakeGh.calls.filter((a) => a.join(' ').includes('/files')).length;

test('t/132 pure: holdLabelVerdict refuses the label, allows it with the override (WARN), and fails closed on unreadable labels', () => {
  assert.deepEqual(holdLabelVerdict({ labels: [] }), { allow: true, reason: 'no_hold_label' });
  assert.deepEqual(holdLabelVerdict({ labels: [{ name: 'stuck-pr-alert-owner' }] }), { allow: true, reason: 'no_hold_label' });
  assert.deepEqual(holdLabelVerdict({ labels: [{ name: 'no-auto-enqueue' }] }), { allow: false, reason: 'no_auto_enqueue' });
  assert.deepEqual(holdLabelVerdict({ labels: ['no-auto-enqueue'] }), { allow: false, reason: 'no_auto_enqueue' });
  const over = holdLabelVerdict({ labels: [{ name: 'no-auto-enqueue' }], overrideHold: true });
  assert.equal(over.allow, true);
  assert.equal(over.reason, 'hold_overridden');
  assert.match(over.warn, /no-auto-enqueue.*--override-hold/);
  for (const bad of [undefined, null, 'no-auto-enqueue', {}]) {
    assert.deepEqual(holdLabelVerdict({ labels: bad, overrideHold: true }), { allow: false, reason: 'labels_unreadable' }, String(bad));
  }
  // A near-miss name is not the hold label.
  assert.equal(holdLabelVerdict({ labels: [{ name: 'no-auto-enqueue-later' }] }).allow, true);
});

test('t/132 shim: a labelled PR is refused before any file read or merge', async () => {
  const fakeGh = gateFake(labelledView([{ name: 'no-auto-enqueue' }]), ['taxonomy-editor/src/a.ts']);
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), /refusing to arm\/enqueue #42 on o\/r \(no_auto_enqueue\)[\s\S]*--override-hold/);
  assert.equal(merges(fakeGh), 0);
  assert.equal(fileReads(fakeGh), 0);
});

test('t/132 shim: --override-hold arms a labelled PR and WARNs', async () => {
  const fakeGh = gateFake(labelledView([{ name: 'no-auto-enqueue' }]), ['taxonomy-editor/src/a.ts']);
  const warn = mock.method(console, 'warn', () => {});
  let result;
  try {
    result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, overrideHold: true });
    assert.ok(warn.mock.calls.some((c) => /WARN: .*no-auto-enqueue.*--override-hold.*#42 on o\/r, head cafebabe/.test(String(c.arguments[0]))));
  } finally { warn.mock.restore(); }
  assert.equal(result.ok, true);
  assert.equal(merges(fakeGh), 1);
});

test('t/132 shim: the override does not bypass the approval check that follows', async () => {
  const fakeGh = gateFake(labelledView([{ name: 'no-auto-enqueue' }]), ['taxonomy-editor/src/a.ts']);
  fakeGh.approval = approvalState({ reviews: [] });
  const warn = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, overrideHold: true }), /\(no_approval\)/);
  } finally { warn.mock.restore(); }
  assert.equal(merges(fakeGh), 0);
});

test('t/132 shim: unreadable labels refuse with a WARN, even with --override-hold', async () => {
  const fakeGh = gateFake(JSON.stringify({ headRefOid: 'cafebabe', body: 'Tier: T1\n\nbody', isDraft: false }), ['taxonomy-editor/src/a.ts']);
  const warn = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, overrideHold: true }), /\(labels_unreadable\)/);
    assert.ok(warn.mock.calls.some((c) => /WARN: enqueue-pr could not read the labels of #42/.test(String(c.arguments[0]))));
  } finally { warn.mock.restore(); }
  assert.equal(merges(fakeGh), 0);
});

test('t/132 shim: an unrelated label proceeds as before', async () => {
  const fakeGh = gateFake(labelledView([{ name: 'stuck-pr-alert-owner' }]), ['taxonomy-editor/src/a.ts']);
  const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh });
  assert.equal(result.ok, true);
  assert.equal(merges(fakeGh), 1);
});

// ── t/944: --override-hold arms, THEN removes the label and says so on the PR ──
// TL policy call (t/944#2): a deliberate override is a triage decision and stands, so the label the sweeps disarm on comes off in
// the same run, only AFTER the arm is read back as successful. Removing the label or commenting is best effort: it WARNs and never undoes the arm.
const LABEL_PATH = 'repos/o/r/issues/42/labels/no-auto-enqueue';
const isLabelDelete = (a) => a[0] === 'api' && a.includes('DELETE');
const isHoldComment = (a) => a[0] === 'pr' && a[1] === 'comment' && /hold overridden by/.test(a[a.length - 1]);
const isMerge = (a) => a[0] === 'pr' && a[1] === 'merge';
const isGraphql = (a) => a[0] === 'api' && a.includes('graphql');

/**
 * A `no-auto-enqueue` PR whose CLI arm ends as `arm`: 'queued' (default), 'armed_waiting', 'none' (the arm and the GraphQL fallback
 * both miss, so enqueuePR throws) or 'merged'. `labelDelete` and `comment` are 'ok' | 'fail' | '404' (label only).
 */
function overrideFake({ arm = 'queued', labelDelete = 'ok', comment = 'ok', view = labelledView([{ name: 'no-auto-enqueue' }]) } = {}) {
  const fakeGh = gateFake(view, ['taxonomy-editor/src/a.ts']);
  const base = fakeGh.next;
  let reads = 0;
  const pr = (over) => JSON.stringify({ data: { repository: { pullRequest: { state: 'OPEN', mergedAt: null, mergeCommit: null, isInMergeQueue: false, mergeQueueEntry: null, headRefOid: 'cafebabe', mergeStateStatus: 'BLOCKED', autoMergeRequest: null, ...over } } } });
  fakeGh.next = (args) => {
    const joined = args.join(' ');
    if (isLabelDelete(args)) {
      if (labelDelete === 'fail') throw new Error('gh: HTTP 403: Resource not accessible by integration');
      if (labelDelete === '404') throw new Error('gh: Label does not exist (HTTP 404)');
      return '[]';
    }
    if (args[0] === 'pr' && args[1] === 'comment') {
      if (comment === 'fail' && /hold overridden by/.test(args[args.length - 1])) throw new Error('gh: HTTP 502 Bad Gateway');
      return 'https://github.com/o/r/pull/42#issuecomment-1';
    }
    if (arm !== 'queued') {
      if (args[0] === 'pr' && args[1] === 'view' && args.includes('id')) return 'PR_nodeid\n';
      if (isGraphql(args) && joined.includes('enablePullRequestAutoMerge')) return '{}';
      if (isGraphql(args)) {
        reads += 1;
        const second = reads > 1;
        if (arm === 'armed_waiting') return pr(second ? { autoMergeRequest: { mergeMethod: 'SQUASH' } } : {});
        if (arm === 'fallback') return pr(reads >= 3 ? { autoMergeRequest: { mergeMethod: 'SQUASH' } } : {});   // t/1916: the CLI arm misses (reads 1 and 2), the GraphQL mutation arms it (read 3)
        if (arm === 'merged') return pr(second ? { state: 'MERGED', mergedAt: '2026-12-01T00:00:00Z', mergeCommit: { oid: 'abc123' } } : {});
        return pr({}); // 'none': never armed, never queued
      }
    }
    return base(args);
  };
  return fakeGh;
}
const runOverride = async (fakeGh, opts = {}) => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    const result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, overrideHold: true, by: 'ad4e628f-1111', ...opts });
    return { result, warns: warn.mock.calls.map((c) => String(c.arguments[0])) };
  } finally { warn.mock.restore(); }
};

test('t/944 pure: holdOverrideComment names the --by id and the full head SHA, and says what happened to the label', () => {
  const sha = 'a'.repeat(40);
  assert.equal(holdOverrideComment({ by: ' ad4e628f ', headSha: sha, state: 'queued', labelOutcome: 'removed' }),
    `enqueue-pr: hold overridden by ad4e628f at ${sha}. The arm succeeded (queued), so \`no-auto-enqueue\` was removed in the same run.`);
  assert.match(holdOverrideComment({ by: 'x', headSha: sha, state: 'armed_waiting', labelOutcome: 'already_gone' }), /armed_waiting\); `no-auto-enqueue` was already gone\.$/);
  const failed = holdOverrideComment({ by: 'x', headSha: sha, state: 'queued', labelOutcome: { failed: 'gh: HTTP 403: nope\nsecond line' } });
  assert.match(failed, /could NOT be removed \(gh: HTTP 403: nope\)\. Remove it by hand: a sweep disarms a PR that still carries it\.$/);
  assert.doesNotMatch(failed, /second line/);
  for (const by of [undefined, null, '', '   ']) assert.match(holdOverrideComment({ by, headSha: sha, state: 'queued', labelOutcome: 'removed' }), /hold overridden by unknown \(--by was not given\) at /, JSON.stringify(by));
});

test('t/944: --override-hold + a successful arm (queued) removes the label AFTER the arm, and comments with the --by id and the head SHA; the WARN stays', async () => {
  const fakeGh = overrideFake();
  const { result, warns } = await runOverride(fakeGh);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'queued');
  assert.equal(result.headSha, 'cafebabe', 't/1916: the queued return names the head that was armed');
  assert.ok(warns.some((w) => /WARN: .*no-auto-enqueue.*--override-hold.*#42 on o\/r, head cafebabe/.test(w)), 'the t/132 WARN is still printed');
  assert.deepEqual(fakeGh.calls.filter(isLabelDelete), [['api', '-X', 'DELETE', LABEL_PATH]], 'exactly one label removal, by REST DELETE');
  const deleteAt = fakeGh.calls.findIndex(isLabelDelete);
  assert.ok(deleteAt > fakeGh.calls.findIndex(isMerge), 'after the arm');
  assert.ok(deleteAt > fakeGh.calls.map((a, i) => (isGraphql(a) ? i : -1)).filter((i) => i >= 0).at(-1), 'after the arm was read back');
  const holds = fakeGh.calls.filter(isHoldComment);
  assert.equal(holds.length, 1);
  assert.deepEqual(holds[0].slice(0, 6), ['pr', 'comment', '42', '-R', 'o/r', '--body']);
  assert.equal(holds[0].at(-1), 'enqueue-pr: hold overridden by ad4e628f-1111 at cafebabe. The arm succeeded (queued), so `no-auto-enqueue` was removed in the same run.');
  assert.ok(fakeGh.calls.findIndex(isHoldComment) > deleteAt, 'the comment follows the removal, so it reports the real outcome');
});

test('t/944: the same for an arm that is waiting for checks (armed_waiting)', async () => {
  const fakeGh = overrideFake({ arm: 'armed_waiting' });
  const { result } = await runOverride(fakeGh);
  assert.equal(result.state, 'armed_waiting');
  assert.equal(result.headSha, 'cafebabe', 't/1916: the armed_waiting return names the head that was armed');
  assert.equal(fakeGh.calls.filter(isLabelDelete).length, 1);
  assert.match(fakeGh.calls.filter(isHoldComment)[0].at(-1), /The arm succeeded \(armed_waiting\), so `no-auto-enqueue` was removed/);
});

test('t/944: --override-hold + a FAILED arm leaves the label: no removal and no hold comment', async () => {
  const fakeGh = overrideFake({ arm: 'none' });
  const warn = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, overrideHold: true, by: 'ad4e628f-1111' }), /still not enqueued or armed after the GraphQL fallback/);
  } finally { warn.mock.restore(); }
  assert.deepEqual(fakeGh.calls.filter(isLabelDelete), [], 'the label stays when the arm fails');
  assert.deepEqual(fakeGh.calls.filter(isHoldComment), []);
});

test('t/944: a refusal AFTER the hold check (the approval) also leaves the label, and no override refuses as today with no removal and no comment', async () => {
  const noApproval = overrideFake();
  noApproval.approval = approvalState({ reviews: [] });
  const warn = mock.method(console, 'warn', () => {});
  try {
    await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: noApproval, overrideHold: true, by: 'x' }), /\(no_approval\)/);
  } finally { warn.mock.restore(); }
  assert.deepEqual(noApproval.calls.filter(isLabelDelete), []);
  const plain = overrideFake();
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: plain, by: 'x' }), /refusing to arm\/enqueue #42 on o\/r \(no_auto_enqueue\)[\s\S]*--override-hold/);
  assert.equal(plain.calls.filter(isMerge).length, 0);
  assert.deepEqual(plain.calls.filter(isLabelDelete), []);
  assert.deepEqual(plain.calls.filter(isHoldComment), []);
});

test('t/944: --override-hold on a PR that has no hold label does nothing extra (no removal, no hold comment)', async () => {
  const fakeGh = overrideFake({ view: labelledView([{ name: 'stuck-pr-alert-owner' }]) });
  const { result } = await runOverride(fakeGh);
  assert.equal(result.ok, true);
  assert.deepEqual(fakeGh.calls.filter(isLabelDelete), []);
  assert.deepEqual(fakeGh.calls.filter(isHoldComment), []);
});

test('t/944: if the label removal fails, the arm STANDS: WARN, no throw, and the comment says the label could NOT be removed', async () => {
  const fakeGh = overrideFake({ labelDelete: 'fail' });
  const { result, warns } = await runOverride(fakeGh);
  assert.equal(result.ok, true);
  assert.equal(result.state, 'queued');
  assert.ok(warns.some((w) => /could not remove `no-auto-enqueue` \(gh: HTTP 403: Resource not accessible by integration\); the arm stands/.test(w)), warns.join('\n'));
  assert.match(fakeGh.calls.filter(isHoldComment)[0].at(-1), /could NOT be removed \(gh: HTTP 403: Resource not accessible by integration\)\. Remove it by hand/);
});

test('t/944: a label that is already gone (HTTP 404) is not a failure: no WARN about it, the comment says so', async () => {
  const fakeGh = overrideFake({ labelDelete: '404' });
  const { result, warns } = await runOverride(fakeGh);
  assert.equal(result.ok, true);
  assert.ok(!warns.some((w) => /could not remove/.test(w)));
  assert.match(fakeGh.calls.filter(isHoldComment)[0].at(-1), /`no-auto-enqueue` was already gone\.$/);
});

test('t/944: if the hold comment fails, the arm STANDS and the label is already removed: WARN only', async () => {
  const fakeGh = overrideFake({ comment: 'fail' });
  const { result, warns } = await runOverride(fakeGh);
  assert.equal(result.ok, true);
  assert.equal(fakeGh.calls.filter(isLabelDelete).length, 1);
  assert.ok(warns.some((w) => /could not post the hold-override comment on #42 on o\/r \(gh: HTTP 502 Bad Gateway\); the arm stands/.test(w)), warns.join('\n'));
});

test('t/944: without --by the override still releases the hold, says so on the PR and WARNs that it is unattributed', async () => {
  const fakeGh = overrideFake();
  const { result, warns } = await runOverride(fakeGh, { by: null });
  assert.equal(result.ok, true);
  assert.equal(fakeGh.calls.filter(isLabelDelete).length, 1);
  assert.match(fakeGh.calls.filter(isHoldComment)[0].at(-1), /hold overridden by unknown \(--by was not given\) at cafebabe\./);
  assert.ok(warns.some((w) => /--override-hold was used on #42 on o\/r without --by/.test(w)), warns.join('\n'));
});

test('t/1916: the GraphQL FALLBACK success (the CLI arm missed, the mutation armed it) returns usedFallback true, the state and the head that was armed', async () => {
  const fakeGh = overrideFake({ arm: 'fallback' });
  const warn = mock.method(console, 'warn', () => {});
  let result;
  try { result = await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, overrideHold: true, by: 'ad4e628f-1111' }); } finally { warn.mock.restore(); }
  assert.equal(result.ok, true);
  assert.equal(result.usedFallback, true);
  assert.equal(result.state, 'armed_waiting');
  assert.equal(result.headSha, 'cafebabe');
  assert.ok(fakeGh.calls.some((a) => a.join(' ').includes('enablePullRequest' + 'AutoMerge')), 'the fallback mutation really ran');
});

test('t/944: a PR the CLI merged directly has nothing left to release: the label is not touched', async () => {
  const fakeGh = overrideFake({ arm: 'merged' });
  const { result } = await runOverride(fakeGh);
  assert.equal(result.state, 'merged');
  assert.equal(result.headSha, 'cafebabe', 't/1916: the merged return names the head');
  assert.deepEqual(fakeGh.calls.filter(isLabelDelete), []);
  assert.deepEqual(fakeGh.calls.filter(isHoldComment), []);
});

test('t/944: releaseHold is best effort on its own: it never throws, whatever gh does', () => {
  const warn = mock.method(console, 'warn', () => {});
  try {
    const out = releaseHold('o/r', 42, { by: 'x', headSha: 'cafebabe', state: 'queued' }, () => { throw new Error('gh: boom'); });
    assert.deepEqual(out.labelOutcome, { failed: 'gh: boom' });
    assert.equal(out.commented, false);
  } finally { warn.mock.restore(); }
});

// ── t/944 (TL, #5775): the hold refusal text is true for both meanings of the label ──
test('t/944 wording: the no_auto_enqueue refusal says the label is a HOLD: the author will push more, or (a Dependabot PR) a person has to read the commits', async () => {
  const fakeGh = gateFake(labelledView([{ name: 'no-auto-enqueue' }]), ['taxonomy-editor/src/a.ts']);
  let message = '';
  await assert.rejects(() => enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh }), (err) => { message = err.message; return true; });
  assert.match(message, /refusing to arm\/enqueue #42 on o\/r \(no_auto_enqueue\)/);
  assert.match(message, /Problem:    the PR carries `no-auto-enqueue`: it is a hold\. Its author intends to push more, or \(a Dependabot PR\) it is held until a person has read the commits\./);
  assert.match(message, /Next steps: ask the author whether the head is final \(for a Dependabot PR, read its commits\); whoever has done so removes the label\. Only if they confirm and cannot, rerun with --override-hold\./);
  assert.doesNotMatch(message, /which means its author intends to push more/, 'the old, one-sided wording is gone');
  assert.equal(merges(fakeGh), 0);
});

test('t/2024: the gh wrapper reads a >1 MiB reply: maxBuffer is 64 MiB by default and a caller can still override it', async () => {
  const { gh, GH_MAX_BUFFER } = await import('./enqueue-pr.mjs');
  const { execFileSync } = await import('node:child_process');
  assert.equal(GH_MAX_BUFFER, 64 * 1024 * 1024);
  const seen = [];
  const fake = (cmd, args, opts) => { seen.push({ cmd, args, opts }); return 'ok'; };
  assert.equal(gh(['api', 'x'], {}, fake), 'ok');
  assert.equal(seen[0].cmd, 'gh'); assert.equal(seen[0].opts.encoding, 'utf8'); assert.equal(seen[0].opts.maxBuffer, GH_MAX_BUFFER);
  gh(['api', 'y'], { maxBuffer: 1234 }, fake);
  assert.equal(seen[1].opts.maxBuffer, 1234, 'an explicit option still wins');
  // The failing case itself: a real child writing 3,685,357 bytes (#6770's patches) is read whole with the wrapper's options, and is refused with ENOBUFS under the old 1 MiB default.
  const size = 3685357;
  const out = execFileSync(process.execPath, ['-e', 'process.stdout.write("x".repeat(' + size + '))'], { encoding: 'utf8', maxBuffer: GH_MAX_BUFFER });
  assert.equal(out.length, size);
  assert.throws(() => execFileSync(process.execPath, ['-e', 'process.stdout.write("x".repeat(' + size + '))'], { encoding: 'utf8' }), (e) => e.code === 'ENOBUFS');
});

// ── t/2864: with --by and no named review, the gate approval at the exact head is found ──
function discoveryFake(reviews, comments = [], view = T1_PR_VIEW, named = null) {
  const inner = gateFake(view, ['.github/workflows/ci.yml'], named);
  const fn = (args) => {
    if (args.includes('--slurp') && !args.includes('-X') && /\/issues\/\d+\/comments\?/.test(args[args.length - 1])) {
      inner.calls.push(args);
      if (comments === 'throw') throw new Error('gh: HTTP 502');
      return JSON.stringify([comments]);
    }
    if (args.includes('--slurp') && /\/pulls\/\d+\/reviews\?/.test(args[args.length - 1])) {
      inner.calls.push(args);
      if (reviews === 'throw') throw new Error('gh: HTTP 502');
      return JSON.stringify([reviews]);
    }
    return inner(args);
  };
  return Object.assign(fn, { calls: inner.calls });
}
const at = (min) => `2026-12-24T10:${String(min).padStart(2, '0')}:00Z`;
const run2864 = async (fakeGh, over = {}) => {
  const log = mock.method(console, 'log', () => {});
  const warn = mock.method(console, 'warn', () => {});
  try {
    await enqueuePR('o/r', 42, { sleepMs: 0, currency: CURRENT, vehicle: VEHICLE_OK, gh: fakeGh, by: 'lead-id', ...over });
    return { error: null, line: log.mock.calls.map((c) => String(c.arguments[0])).find((l) => l.startsWith('GATE-CHANGE-OVERRIDE')) };
  } catch (error) {
    return { error, warned: warn.mock.calls.map((c) => String(c.arguments[0])).join('\n') };
  } finally { log.mock.restore(); warn.mock.restore(); }
};

test('t/2864: a Security approval at the head is found, logged as discovered, and the PR is merged', async () => {
  const fakeGh = discoveryFake([tlReview({ id: 5, body: 'Approved (Quality): x', submitted_at: at(1) }), tlReview({ id: 91, body: 'Approved (Security): read.', submitted_at: at(2) })]);
  const r = await run2864(fakeGh);
  assert.equal(r.error, null);
  assert.match(r.line, /review=91 approver="Security" by=lead-id source=discovered /);
  assert.equal(merges(fakeGh), 1);
});

for (const [name, reviews] of [
  ['only an approval at an older head', [tlReview({ commit_id: '0ldhead00', submitted_at: at(1) })]],
  ['only another account\'s approval', [tlReview({ user: { login: 'jpsnover' }, submitted_at: at(1) })]],
  ['only a role that may not release it', [tlReview({ body: 'Approved (Quality): fine.', submitted_at: at(1) })]],
  ['a dismissed approval', [tlReview({ state: 'DISMISSED', submitted_at: at(1) })]],
  ['the same role asking for changes afterwards', [tlReview({ submitted_at: at(1) }), tlReview({ id: 78, state: 'CHANGES_REQUESTED', body: 'Changes requested (Tech Lead): no', submitted_at: at(2) })]],
  ['a later comment saying changes requested', [tlReview({ submitted_at: at(1) }), tlReview({ id: 78, state: 'COMMENTED', body: 'Changes requested (Tech Lead): no', submitted_at: at(2) })]],
  ['a later change request that names no role', [tlReview({ submitted_at: at(1) }), tlReview({ id: 78, state: 'CHANGES_REQUESTED', body: 'stop', submitted_at: at(2) })]],
  ['no reviews', []],
]) {
  test(`t/2864: ${name} is not used`, async () => {
    const fakeGh = discoveryFake(reviews);
    const r = await run2864(fakeGh);
    assert.match(String(r.error?.message), /gate_files_no_override[\s\S]*(No usable|change request is outstanding)/);
    assert.equal(merges(fakeGh), 0);
  });
}

test('t/2864: an unreadable review list refuses with a WARN', async () => {
  const fakeGh = discoveryFake('throw');
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /gate_files_no_override[\s\S]*could not be listed/);
  assert.match(r.warned, /could not list the reviews/);
  assert.equal(merges(fakeGh), 0);
});

test('t/2864: without --by (the sweeps) nothing is looked up and the PR is refused', async () => {
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) })]);
  const r = await run2864(fakeGh, { by: null });
  assert.match(String(r.error?.message), /gate_files_no_override/);
  assert.ok(!fakeGh.calls.some((a) => a.includes('--slurp')));
});

test('t/2864: a named review that does not qualify is not replaced by a discovered one', async () => {
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) })]);
  const r = await run2864(fakeGh, { gateChangeReviewId: '77' });
  assert.match(String(r.error?.message), /override_unreadable/);
});

test('t/2864: a commented "Approved" body is not an approval', async () => {
  const fakeGh = discoveryFake([tlReview({ state: 'COMMENTED', submitted_at: at(1) })]);
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /No usable/);
});

test('t/2864: a later dismissed review by the same role withdraws an approval', async () => {
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) }), tlReview({ id: 78, state: 'DISMISSED', submitted_at: at(2) })]);
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /No usable/);
});

test('t/2864: an approval given after a change request is used', async () => {
  const fakeGh = discoveryFake([tlReview({ id: 78, state: 'CHANGES_REQUESTED', body: 'Changes requested (Tech Lead): no', submitted_at: at(1) }), tlReview({ id: 79, submitted_at: at(2) })]);
  const r = await run2864(fakeGh);
  assert.equal(r.error, null);
  assert.match(r.line, /review=79 /);
});

test('t/2864: with both roles approving, the Tech Lead review is used even when older', async () => {
  const fakeGh = discoveryFake([tlReview({ id: 80, submitted_at: at(1) }), tlReview({ id: 81, body: 'Approved (Security): read.', submitted_at: at(2) })]);
  const r = await run2864(fakeGh);
  assert.match(r.line, /review=80 approver="Tech Lead"/);
});

test('t/2864: a reviews answer that is not a list of pages is unreadable, not empty', async () => {
  const fakeGh = discoveryFake(null);   // slurps to [null]
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /could not be listed/);
  assert.match(r.warned, /did not return a list of pages/);
  assert.equal(merges(fakeGh), 0);
});

// Forms a later block has taken (audit of t/2864): each must withdraw the Tech Lead approval before it.
for (const [name, block] of [
  ['bold "Changes requested"', { state: 'COMMENTED', body: '**Changes requested (Tech Lead):** no' }],
  ['the request after a name on the first line', { state: 'COMMENTED', body: 'Tech Lead: changes requested on this head' }],
  ['a role in another case', { state: 'CHANGES_REQUESTED', body: 'Changes requested (tech lead): no' }],
  ['an approved-state review that starts with the request', { state: 'APPROVED', body: 'Changes requested (Tech Lead): no' }],
]) {
  test(`t/2864: ${name} withdraws the earlier approval`, async () => {
    const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) }), tlReview({ id: 78, submitted_at: at(2), ...block })]);
    const r = await run2864(fakeGh);
    assert.match(String(r.error?.message), /No usable[\s\S]*withdrawn|change request is outstanding/);
    assert.equal(merges(fakeGh), 0);
  });
}

// Tested on the picker: an outstanding Quality request is a separate refusal later in enqueue-pr.
test('t/2864: an approval that mentions fixed changes leaves the approval usable', async () => {
  const pickGateReview = await picker();
  for (const later of [{ state: 'APPROVED', body: 'Approved (Quality): the changes requested earlier are fixed' }, { state: 'APPROVED', id: 79, body: 'Approved (Security): the changes requested earlier are fixed' }, { state: 'APPROVED', body: 'Approved (Tech Lead): the changes requested earlier are fixed' }]) {
    const got = pickGateReview({ reviews: [tlReview({ submitted_at: at(1) }), tlReview({ id: 78, submitted_at: at(2), ...later })], headSha: 'cafebabe' });
    assert.equal(got.review?.id, later.body.startsWith('Approved (Tech Lead)') ? 78 : 77);
  }
});

// TL review of #8482: the shared gate rules decide which role a block speaks for and what clears it.
test('t/2864: another role\'s block, once that role cleared it, leaves the Tech Lead approval usable', async () => {
  const pickGateReview = await picker();
  const tl = tlReview({ submitted_at: at(1) });
  const block = (id, role, min) => tlReview({ id, state: 'CHANGES_REQUESTED', body: `Changes requested (${role}): no`, submitted_at: at(min) });
  for (const later of [[block(78, 'DevOps Lead', 2), tlReview({ id: 79, body: 'Approved (DevOps Lead): fixed', submitted_at: at(3) })], [block(78, 'Quality-TechLead', 2), tlReview({ id: 79, body: 'Approved (Quality): fixed', submitted_at: at(3) })]]) {
    assert.equal(pickGateReview({ reviews: [tl, ...later], headSha: 'cafebabe' }).review?.id, 77);
  }
});

test('t/2864: a change request at an earlier head with no later approval by that role still refuses', async () => {
  const earlier = tlReview({ id: 70, commit_id: '0ldhead00', state: 'CHANGES_REQUESTED', body: 'Changes requested (Security): no', submitted_at: at(1) });
  const stale = tlReview({ id: 71, body: 'Approved (Security): old', commit_id: '0ldhead00', submitted_at: at(0) });
  const fakeGh = discoveryFake([stale, earlier, tlReview({ id: 72, body: 'Approved (Tech Lead): x', commit_id: '0ldhead00', submitted_at: at(2) })]);
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /change request is outstanding, from: Security/);
  const pickGateReview = await picker();
  assert.equal(pickGateReview({ reviews: [tlReview({ id: 73, state: 'CHANGES_REQUESTED', commit_id: '0ldhead00', body: 'Changes requested (Tech Lead): no', submitted_at: at(1) })], headSha: 'cafebabe' }).review, null);
});

// Second Opinion on #8482: refusals the shared grammar does not read.
for (const body of ['NOT approved (Tech Lead): no', 'Do not proceed (Tech Lead).', 'Request changes (Tech Lead): no', '**Not cleared (Tech Lead)**', 'Tech Lead: hold this', 'Not cleared (Tech Lead, Security)', 'NOT approved (TL): no', 'TL: hold this']) {
  test(`t/2864: a later comment "${body}" withdraws the approval`, async () => {
    const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) }), tlReview({ id: 78, state: 'COMMENTED', body, submitted_at: at(2) })]);
    const r = await run2864(fakeGh);
    assert.match(String(r.error?.message), /No usable/);
    assert.equal(merges(fakeGh), 0);
  });
}

test('t/2864: a comment before the approval, or naming another role, leaves it usable', async () => {
  const pickGateReview = await picker();
  for (const other of [{ body: 'NOT approved (Tech Lead): first pass', submitted_at: at(0) }, { body: 'NOT approved (Quality): no', submitted_at: at(2) }]) {
    assert.equal(pickGateReview({ reviews: [tlReview({ id: 78, state: 'COMMENTED', ...other }), tlReview({ submitted_at: at(1) })], headSha: 'cafebabe' }).review?.id, 77);
  }
});

async function picker() {
  const { pickGateReview } = await import('./gate-file-change.mjs');
  const { BLOCKING_REVIEW_ASSOCIATIONS, FAR_FUTURE_PUSH } = await import('./t1-approval-at-head.mjs');
  return (o) => pickGateReview({ comments: [], blockingAssociations: BLOCKING_REVIEW_ASSOCIATIONS, farFuturePush: FAR_FUTURE_PUSH, ...o });
}

// TL ruling t/2864#17: a T0 PR has no later approval check, so the lookup itself refuses on any outstanding change request.
const qualityBlock = (over = {}) => tlReview({ id: 78, state: 'CHANGES_REQUESTED', body: 'Changes requested (Quality): no', submitted_at: at(2), ...over });
for (const [name, view, reviews, comments] of [
  ['T0, a Quality request at the head', T0_VIEW, [tlReview({ submitted_at: at(1) }), qualityBlock()], []],
  ['T0, a Quality request at an earlier head', T0_VIEW, [tlReview({ submitted_at: at(3) }), qualityBlock({ commit_id: '0ldhead00' })], []],
  ['T1, a Community request', T1_PR_VIEW, [tlReview({ submitted_at: at(1) }), qualityBlock({ body: 'Changes requested (Community): no' })], []],
  ['a request made in a comment', T0_VIEW, [tlReview({ submitted_at: at(1) })], [{ user: { login: 'ai-triad-reviewer-jpsnover[bot]' }, body: 'Changes requested (Quality): no', created_at: at(2) }]],
  ['a write-level person\'s request', T0_VIEW, [tlReview({ submitted_at: at(1) }), qualityBlock({ user: { login: 'someone' }, author_association: 'MEMBER', body: 'stop' })], []],
]) {
  test(`t/2864: ${name} means no review is looked up`, async () => {
    const fakeGh = discoveryFake(reviews, comments, view);
    const r = await run2864(fakeGh);
    assert.match(String(r.error?.message), /change request is outstanding, from: /);
    assert.equal(merges(fakeGh), 0);
  });
}

test('t/2864: a later "NOT approved" comment on the PR withdraws the approval', async () => {
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) })], [{ user: { login: 'ai-triad-reviewer-jpsnover[bot]' }, body: 'NOT approved (Tech Lead): no', created_at: at(2) }]);
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /No usable/);
});

test('t/2864: a T0 PR with a clean Tech Lead approval is released', async () => {
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) })], [], T0_VIEW);
  const r = await run2864(fakeGh);
  assert.equal(r.error, null);
  assert.match(r.line, /source=discovered/);
});

test('t/2864: unreadable comments refuse with a WARN', async () => {
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) })], 'throw');
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /could not be listed/);
  assert.match(r.warned, /could not list the reviews and comments/);
  assert.equal(merges(fakeGh), 0);
});

test('t/2864: beside a good approval, a newer one at an old head, from another account or merely commented is not picked', async () => {
  const pick = await picker();
  for (const other of [{ commit_id: '0ldhead00' }, { user: { login: 'someone' }, author_association: 'MEMBER' }, { state: 'PENDING' }]) {
    const got = pick({ reviews: [tlReview({ submitted_at: at(1) }), tlReview({ id: 99, submitted_at: at(5), ...other })], headSha: 'cafebabe' });
    assert.notEqual(got.review?.id, 99, JSON.stringify(other));
  }
});

test('t/2864: a review page holding a null entry is unreadable', async () => {
  const fakeGh = discoveryFake([null]);
  const r = await run2864(fakeGh);
  assert.match(String(r.error?.message), /could not be listed/);
  assert.match(r.warned, /did not return a list of pages/);
});

// DevOps Lead on #8482: a blocker the list returns incomplete must not disappear beside a good approval.
const goodComment = (over = {}) => ({ id: 500, user: { login: 'ai-triad-reviewer-jpsnover[bot]' }, body: 'Changes requested (Quality): no', created_at: at(2), updated_at: at(2), ...over });
const BAD_REVIEWS = { 'no user': { user: null }, 'no date': { submitted_at: null }, 'an unreadable date': { submitted_at: 'soon' }, 'no head': { commit_id: null }, 'no association': { author_association: undefined }, 'an unknown association': { author_association: 'unexpected' }, 'an association in another case': { author_association: 'owner' }, 'no state': { state: undefined }, 'an unknown state': { state: 'changes_requested' }, 'a body that is not text': { body: 7 } };
const BAD_COMMENTS = { 'no user': { user: null }, 'no body': { body: null }, 'no date': { created_at: null }, 'an unreadable edit date': { updated_at: 'soon' } };
for (const [tier, view] of [['T0', T0_VIEW], ['T1', T1_PR_VIEW]]) {
  for (const [kind, name, reviews, comments] of [
    ...Object.entries(BAD_REVIEWS).map(([n, bad]) => ['review', n, [tlReview({ submitted_at: at(1) }), qualityBlock(bad)], []]),
    ...Object.entries(BAD_COMMENTS).map(([n, bad]) => ['comment', n, [tlReview({ submitted_at: at(1) })], [goodComment(bad)]]),
  ]) {
    test(`t/2864: ${tier}, a blocking ${kind} with ${name} makes the list unreadable`, async () => {
      const fakeGh = discoveryFake(reviews, comments, view);
      const r = await run2864(fakeGh);
      assert.match(String(r.error?.message), /gate_files_no_override[\s\S]*could not be listed/);
      assert.match(r.warned, /missing a field the verdict needs/);
      assert.equal(merges(fakeGh), 0);
    });
  }
}

test('t/2864: a pending draft review and a comment never edited do not make the list unreadable', async () => {
  const draft = { id: 90, user: { login: 'someone' }, state: 'PENDING', body: '' };
  const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) }), draft], [goodComment({ body: 'note', updated_at: undefined })]);
  const r = await run2864(fakeGh);
  assert.equal(r.error, null);
  assert.match(r.line, /review=77 /);
});

test('t/2864: a later approval by the same role at another head leaves no usable approval', async () => {
  const pick = await picker();
  assert.equal(pick({ reviews: [tlReview({ submitted_at: at(1) }), tlReview({ id: 99, commit_id: '0ldhead00', submitted_at: at(5) })], headSha: 'cafebabe' }).review, null);
});

test('t/2864: a person approving at the head does not revive the reviewer App approval from an older head', async () => {
  const pick = await picker();
  const person = tlReview({ id: 99, user: { login: 'jpsnover' }, author_association: 'OWNER', submitted_at: at(2) });
  assert.equal(pick({ reviews: [tlReview({ commit_id: '0ldhead00', submitted_at: at(1) }), person], headSha: 'cafebabe' }).review, null);
});

// The other side of the unknown-association refusal: GitHub's non-blocking values stay readable, and do not block.
for (const association of ['CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', 'NONE']) {
  test(`t/2864: T0, a change request from a ${association} account is read and does not block`, async () => {
    const outsider = qualityBlock({ user: { login: 'someone' }, author_association: association, body: 'no' });
    const fakeGh = discoveryFake([tlReview({ submitted_at: at(1) }), outsider], [], T0_VIEW);
    const r = await run2864(fakeGh);
    assert.equal(r.error, null);
    assert.match(r.line, /review=77 /);
  });
}

// t/3118: the named path refuses on any outstanding change request, like the lookup.
for (const [name, view, reviews, comments] of [
  ['T0, a Quality request at the head', T0_VIEW, [tlReview({ submitted_at: at(1) }), qualityBlock()], []],
  ['T0, a Quality request at an earlier head', T0_VIEW, [tlReview({ submitted_at: at(3) }), qualityBlock({ commit_id: '0ldhead00' })], []],
  ['T1, a Community request', T1_PR_VIEW, [tlReview({ submitted_at: at(1) }), qualityBlock({ body: 'Changes requested (Community): no' })], []],
  ['T0, a request made in a comment', T0_VIEW, [tlReview({ submitted_at: at(1) })], [{ user: { login: 'ai-triad-reviewer-jpsnover[bot]' }, body: 'Changes requested (Quality): no', created_at: at(2) }]],
]) {
  test(`t/3118: ${name} stops a named review`, async () => {
    const fakeGh = discoveryFake(reviews, comments, view, tlReview());
    const r = await run2864(fakeGh, { gateChangeReviewId: '77' });
    assert.match(String(r.error?.message), /override_invalid[\s\S]*change request is outstanding, from: /);
    assert.equal(merges(fakeGh), 0);
  });
}

test('t/3118: an unreadable review list stops a named review, with a WARN', async () => {
  const fakeGh = gateFake(T0_VIEW, ['.github/workflows/ci.yml'], tlReview());
  const failing = Object.assign((args, o) => { if (args.includes('--slurp')) throw new Error('HTTP 502'); return fakeGh(args, o); }, { calls: fakeGh.calls });
  const r = await run2864(failing, { gateChangeReviewId: '77' });
  assert.match(String(r.error?.message), /override_invalid[\s\S]*could not be listed/);
  assert.match(r.warned, /could not list the reviews/);
  assert.equal(merges(failing), 0);
});

// t/3118 (DevOps Lead on #8502): a withdrawn approval releases nothing, by either route.
const APP_USER = { login: 'ai-triad-reviewer-jpsnover[bot]' };
const note = (body, over = {}) => tlReview({ id: 80, state: 'COMMENTED', body, submitted_at: at(2), ...over });
for (const role of ['Tech Lead', 'Security']) {
  const approval = tlReview({ body: `Approved (${role}): read.`, submitted_at: at(1) });
  for (const view of [T0_VIEW, T1_PR_VIEW]) {
    const tier = view === T0_VIEW ? 'T0' : 'T1';
    for (const [name, reviews, comments] of [
      ['a later review', [approval, note(`NOT approved (${role}): no`)], []],
      ['a later review at another head', [approval, note(`NOT approved (${role}): no`, { commit_id: '0ldhead00' })], []],
      ['a later comment', [approval], [{ user: APP_USER, body: `NOT approved (${role}): no`, created_at: at(2) }]],
      ...(role === 'Tech Lead' ? [['a later "(TL)" review', [approval, note('NOT approved (TL): no')], []]] : []),
    ]) {
      test(`t/3118: ${tier}, ${role} withdrawn by ${name}: the NAMED review releases nothing`, async () => {
        const fakeGh = discoveryFake(reviews, comments, view, approval);
        const r = await run2864(fakeGh, { gateChangeReviewId: '77' });
        assert.match(String(r.error?.message), /override_invalid[\s\S]*withdraws it/);
        assert.equal(merges(fakeGh), 0);
      });
      if (name !== 'a later review at another head') {
        test(`t/3118: ${tier}, ${role} withdrawn by ${name}: the lookup finds nothing either`, async () => {
          const fakeGh = discoveryFake(reviews, comments, view);
          const r = await run2864(fakeGh);
          assert.match(String(r.error?.message), /No usable/);
          assert.equal(merges(fakeGh), 0);
        });
      }
    }
    test(`t/3118: ${tier}, a clean ${role} approval releases by name and by lookup (an earlier note and another role's note do not count)`, async () => {
      const reviews = [note(`NOT approved (${role}): first pass`, { id: 81, submitted_at: at(0) }), approval, note('NOT approved (Quality): no', { id: 82 })];
      for (const over of [{ gateChangeReviewId: '77' }, {}]) {
        const fakeGh = discoveryFake(reviews, [], view, approval);
        const r = await run2864(fakeGh, over);
        if (tier === 'T1') assert.doesNotMatch(String(r.error?.message ?? ''), /override_|gate_files/);
        else assert.equal(r.error, null);
        assert.equal(merges(fakeGh), r.error ? 0 : 1);
      }
    });
  }
}

test('t/3118: the named review is judged itself; a second, clean approval is not put in its place', async () => {
  const named = tlReview({ submitted_at: at(1) });
  const reviews = [named, note('NOT approved (Tech Lead): no'), tlReview({ id: 83, body: 'Approved (Security): read.', submitted_at: at(3) })];
  const fakeGh = discoveryFake(reviews, [], T0_VIEW, named);
  const r = await run2864(fakeGh, { gateChangeReviewId: '77' });
  assert.match(String(r.error?.message), /override_invalid[\s\S]*withdraws it/);
  assert.equal(merges(fakeGh), 0);
});

// A named review carried from an earlier head (t/2058) still releases when clean, and is stopped by a later withdrawal.
for (const [name, extra, ok] of [['clean', [], true], ['withdrawn by a later review', [note('NOT approved (Tech Lead): no', { commit_id: 'a'.repeat(40) })], false]]) {
  test(`t/3118: a CARRIED named review, ${name}`, async () => {
    const [head, old] = ['a'.repeat(40), 'b'.repeat(40)];
    const carried = tlReview({ commit_id: old, submitted_at: at(1), body: 'Approved (Tech Lead): read.\nCarry-over: allowed' });
    const view = JSON.stringify({ headRefOid: head, body: 'Tier: T0\n\nbody', isDraft: false, labels: [] });
    const inner = discoveryFake([carried, ...extra], [], view, carried);
    const fakeGh = Object.assign((args, o) => {
      const joined = args.join(' ');
      if (/\/pulls\/42\/commits\?per_page=100 --jq/.test(joined)) return [old, head].map((sha, i) => JSON.stringify({ sha, parents: [i] })).join('\n');
      if (joined.includes(`/compare/${old}...${head}`)) return JSON.stringify({ status: 'ahead', ahead_by: 1, behind_by: 0, merge_base_commit: { sha: old }, files: [{ filename: 'lib/a.test.ts', status: 'modified' }] });
      return inner(args, o);
    }, { calls: inner.calls });
    const r = await run2864(fakeGh, { gateChangeReviewId: '77' });
    if (ok) assert.equal(r.error, null);
    else assert.match(String(r.error?.message), /override_invalid[\s\S]*withdraws it/);
    assert.equal(merges(fakeGh), ok ? 1 : 0);
  });
}
