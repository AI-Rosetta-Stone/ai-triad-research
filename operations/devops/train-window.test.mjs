// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1139, t/1149: the shared pre-close window for area trains. Run: node --test operations/devops/train-window.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MISSED_WINDOW_GRACE_MS, approvedAtHeadFromContexts, trainWindowSkipReason } from './train-window.mjs';
import { selectT0Candidates } from './t0-enqueue-sweep.mjs';
import { selectT1Candidates } from './t1-enqueue-sweep.mjs';

const at = (iso) => Date.parse(iso);
const TRAIN = 'train/devops-20261204';

test('in window (00:00-01:00 and 12:00-13:00 America/New_York): no reason; out of window: a reason naming the rule, the time and the next window', () => {
  for (const iso of ['2026-12-04T05:00:00Z', '2026-12-04T05:59:59Z', '2026-12-04T17:00:00Z', '2026-12-04T17:30:00Z']) assert.equal(trainWindowSkipReason({ headRefName: TRAIN }, at(iso)), null, iso);
  for (const iso of ['2026-12-04T15:00:00Z', '2026-12-04T11:00:00Z', '2026-12-04T04:59:59Z']) {
    const r = trainWindowSkipReason({ headRefName: TRAIN }, at(iso));
    assert.match(r, /lands only in the 60 minutes before a close/, iso);
    assert.match(r, /next window opens \d\d\/\d\d \d\d:00 E[SD]T/, iso);
  }
});

test('not an area train, or train/security: never gated', () => {
  for (const b of ['feat/t1-x', 'incident/t1-x', 'train/security-20261204', 'docs/weekly-2026-49', 'devops/t73-x', undefined, '']) assert.equal(trainWindowSkipReason({ headRefName: b }, at('2026-12-04T15:00:00Z')), null, String(b));
});

test('DST: spring-forward (2026-03-08) and fall-back (2026-11-01) follow New York wall time', () => {
  const cases = [['2026-03-08T05:30:00Z', true], ['2026-03-09T04:30:00Z', true], ['2026-03-09T05:30:00Z', false], ['2026-03-09T16:30:00Z', true], ['2026-03-09T17:30:00Z', false],
    ['2026-11-01T04:30:00Z', true], ['2026-11-01T05:30:00Z', false], ['2026-11-02T05:30:00Z', true], ['2026-11-02T04:30:00Z', false], ['2026-11-02T17:30:00Z', true], ['2026-11-02T16:30:00Z', false]];
  for (const [iso, inWin] of cases) assert.equal(trainWindowSkipReason({ headRefName: TRAIN }, at(iso)) === null, inWin, iso);
});

test('t/1149 missed window: a skip within 30 minutes after a close is a visible WARN naming the closed window and the wait; later skips are plain', () => {
  const justAfter = trainWindowSkipReason({ headRefName: TRAIN }, at('2026-12-04T06:10:00Z'));   // 01:10 EST, 10 minutes after the 01:00 close
  assert.match(justAfter, /^WARN: train\/devops-20261204 is otherwise ready but the window closed 10 minute\(s\) ago \(12\/04 01:00 EST\)/);
  assert.match(justAfter, /waits for the next window \(about 11 h\)/);
  assert.match(justAfter, /lands only in the 60 minutes before a close/, 'the plain reason is still in the line');
  const edge = trainWindowSkipReason({ headRefName: TRAIN }, at('2026-12-04T06:00:00Z') + MISSED_WINDOW_GRACE_MS);
  assert.match(edge, /^WARN: /, 'exactly at the grace limit');
  const later = trainWindowSkipReason({ headRefName: TRAIN }, at('2026-12-04T06:00:00Z') + MISSED_WINDOW_GRACE_MS + 60000);
  assert.doesNotMatch(later, /^WARN/, 'past the grace');
  const noon = trainWindowSkipReason({ headRefName: TRAIN }, at('2026-12-04T18:12:00Z'));   // 13:12 EST
  assert.match(noon, /^WARN: .*window closed 12 minute\(s\) ago \(12\/04 13:00 EST\)/);
});

// ---- the T0 sweep applies it as its last gate ----
const NOW0 = at('2026-12-04T15:00:00Z');   // 10:00 EST: out of window
const minsAgo = (m, now) => new Date(now - m * 60000).toISOString();
const greenAt = (start) => ['ci-gate', 'CodeQL Analysis', 'joint-gv-guard', 'consult-hold-guard'].map((name) => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: start }));
const t0pr = (now, over = {}) => ({
  number: 1, body: 'Tier: T0\n\nFix a thing.', headRefOid: 'abc', baseRefName: 'main', isDraft: false, isInMergeQueue: false, mergeStateStatus: 'BLOCKED',
  author: 'jpsnover', labels: [], isCrossRepository: false, autoMergeRequest: null, contexts: greenAt(minsAgo(30, now)), ...over,
});

test('t/1149 T0 sweep: an otherwise-ready area train enqueues in the window and is skipped with the reason outside it', () => {
  const inWin = at('2026-12-04T05:30:00Z');
  assert.equal(selectT0Candidates([t0pr(inWin, { headRefName: TRAIN })], inWin).enqueue.length, 1);
  const { enqueue, skip } = selectT0Candidates([t0pr(NOW0, { headRefName: TRAIN })], NOW0);
  assert.deepEqual(enqueue, []);
  assert.match(skip[0].reason, /lands only in the 60 minutes before a close \(00:00-01:00 and 12:00-13:00 America\/New_York, t\/1139\)/);
});

test('t/1149 T0 sweep: feat/, incident/, train/security and a non-vehicle T0 branch are unaffected out of window', () => {
  for (const b of ['feat/t1-x', 'incident/t1-x', 'train/security-20261204', 'docs/weekly-2026-49', 'fix/x', undefined]) {
    assert.equal(selectT0Candidates([t0pr(NOW0, { headRefName: b })], NOW0).enqueue.length, 1, String(b));
  }
});

test('t/1149 T0 sweep: the window is the LAST gate: an idle PR keeps the idle reason (and its wake time); a not-ready one keeps its own reason', () => {
  const idle = selectT0Candidates([t0pr(NOW0, { headRefName: TRAIN, contexts: greenAt(minsAgo(2, NOW0)) })], NOW0);
  assert.match(idle.skip[0].reason, /^idle \d+m < \d+m since last push/);
  assert.equal(idle.waiting.length, 1);
  const draft = selectT0Candidates([t0pr(NOW0, { headRefName: TRAIN, isDraft: true })], NOW0);
  assert.doesNotMatch(draft.skip[0].reason, /lands only in the 60 minutes/);
  const labelled = selectT0Candidates([t0pr(at('2026-12-04T05:30:00Z'), { headRefName: TRAIN, labels: ['no-auto-enqueue'] })], at('2026-12-04T05:30:00Z'));
  assert.match(labelled.skip[0].reason, /no-auto-enqueue/, 'in the window the label still holds it');
});

test('t/1149 T0 sweep: a skip just after a close is the missed-window WARN', () => {
  const now = at('2026-12-04T06:05:00Z');   // 01:05 EST
  const { skip } = selectT0Candidates([t0pr(now, { headRefName: TRAIN })], now);
  assert.match(skip[0].reason, /^WARN: train\/devops-20261204 is otherwise ready but the window closed 5 minute\(s\) ago/);
});

test('t/1149 T1 sweep shares the module and applies it AFTER approval: an unapproved train out of window keeps the approval reason', () => {
  const now = at('2026-12-04T15:00:00Z');
  const t1 = { number: 1, body: 'Tier: T1\n\nx', headRefOid: 'h1', headRefName: TRAIN, baseRefName: 'main', isDraft: false, isInMergeQueue: false, mergeStateStatus: 'BLOCKED', author: 'a', labels: [], isCrossRepository: false, autoMergeRequest: null, contexts: greenAt(minsAgo(30, now)), reviewDataError: false, files: ['x.mjs'], reviews: [], comments: [], queueEvents: [] };
  const { enqueue, skip } = selectT1Candidates([{ ...t1, approvalInputs: undefined }], now);
  assert.deepEqual(enqueue, []);
  assert.doesNotMatch(skip[0].reason, /lands only in the 60 minutes/, skip[0].reason);
});

// ---- t/2057 (TL p/9#1692): a train whose merge-approval check run is SUCCESS at its head is not held by the pre-close window ----
const MA = (over = {}) => ({ name: 'merge-approval', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-04T14:00:00Z', checkSuite: { app: { databaseId: 5912670 } }, ...over });

test('t/2057 approvedAtHeadFromContexts: only a COMPLETED SUCCESS merge-approval counts; the NEWEST run of the name decides; missing contexts are not approved', () => {
  assert.equal(approvedAtHeadFromContexts([MA()]), true);
  for (const [n, ctx] of [['none', []], ['undefined', undefined], ['other name', [MA({ name: 'ci-gate' })]], ['in progress', [MA({ status: 'IN_PROGRESS', conclusion: null })]], ['status not completed even with a SUCCESS conclusion', [MA({ status: 'IN_PROGRESS' })]], ['posted by ANOTHER app (GitHub Actions 15368)', [MA({ checkSuite: { app: { databaseId: 15368 } } })]], ['no app on the run', [MA({ checkSuite: undefined })]], ['app id as a string', [MA({ checkSuite: { app: { databaseId: '5912670' } } })]], ['failure', [MA({ conclusion: 'FAILURE' })]],
    ['neutral', [MA({ conclusion: 'NEUTRAL' })]], ['success then a NEWER failure', [MA(), MA({ conclusion: 'FAILURE', startedAt: '2026-12-04T14:30:00Z' })]],
    ['success then a QUEUED re-run (startedAt null)', [MA(), MA({ status: 'QUEUED', conclusion: null, startedAt: null })]], ['a queued re-run listed FIRST', [MA({ status: 'QUEUED', conclusion: null, startedAt: null }), MA()]],
    ['success then a re-run with a missing startedAt', [MA(), MA({ status: 'IN_PROGRESS', conclusion: null, startedAt: undefined })]]]) assert.equal(approvedAtHeadFromContexts(ctx), false, n);
  assert.equal(approvedAtHeadFromContexts([MA({ conclusion: 'FAILURE' }), MA({ startedAt: '2026-12-04T14:30:00Z' })]), true, 'a newer success after a failed run (a re-run)');
});

test('t/2057 trainWindowSkipReason: out of window an APPROVED area train is not skipped, an unapproved one still is, and security/feature are unchanged', () => {
  const out = at('2026-12-04T15:00:00Z');
  assert.equal(trainWindowSkipReason({ headRefName: TRAIN, contexts: [MA()] }, out), null);
  assert.match(trainWindowSkipReason({ headRefName: TRAIN, contexts: [MA({ conclusion: 'FAILURE' })] }, out), /lands only in the 60 minutes before a close/);
  assert.match(trainWindowSkipReason({ headRefName: TRAIN, contexts: [] }, out), /lands only in the 60 minutes before a close/);
  assert.match(trainWindowSkipReason({ headRefName: TRAIN }, out), /lands only in the 60 minutes before a close/, 'no contexts at all fails closed');
  const justAfterClose = at('2026-12-04T06:05:00Z');
  assert.equal(trainWindowSkipReason({ headRefName: TRAIN, contexts: [MA()] }, justAfterClose), null, 'not even the missed-window WARN for an approved train');
});

test('t/2057 T0 sweep: an otherwise-ready area train whose merge-approval is success enqueues OUT of the window; with the check failing it is still skipped by the window', () => {
  const ok = selectT0Candidates([t0pr(NOW0, { headRefName: TRAIN, contexts: [...greenAt(minsAgo(30, NOW0)), MA({ startedAt: minsAgo(30, NOW0) })] })], NOW0);
  assert.equal(ok.enqueue.length, 1, JSON.stringify(ok.skip));
  const bad = selectT0Candidates([t0pr(NOW0, { headRefName: TRAIN, contexts: [...greenAt(minsAgo(30, NOW0)), MA({ conclusion: 'FAILURE', startedAt: minsAgo(30, NOW0) })] })], NOW0);
  assert.deepEqual(bad.enqueue, []); assert.match(bad.skip[0].reason, /lands only in the 60 minutes/);
});

// ---- t/2259 (TL p/9#1928): the any-time lift reads the merge-approval poster over REST (GraphQL's checkSuite.app is null under an App installation token) ----------------
import { approvedAtHeadFromRest, liftDiagLine } from './train-window.mjs';
import { withMergeApprovalRuns } from './t0-enqueue-sweep.mjs';

const SHA = 'a'.repeat(40);
const RUN = (over = {}) => ({ id: 100, name: 'merge-approval', status: 'completed', conclusion: 'success', head_sha: SHA, app: { id: 5912670 }, ...over });
const MA_NULL_APP = (over = {}) => MA({ checkSuite: { app: null }, ...over });   // what GraphQL returns under the sweep's own installation token
const trainPr = (over = {}) => ({ number: 7291, headRefName: TRAIN, headRefOid: SHA, contexts: [MA_NULL_APP()], mergeApprovalRuns: [RUN()], ...over });

test('t/2259 (1): a success merge-approval context whose checkSuite.app is NULL (GraphQL under an installation token) plus a REST run posted by the merge-approval App LIFTS the window', () => {
  assert.equal(approvedAtHeadFromContexts([MA_NULL_APP()]), false, 'the GraphQL path alone cannot lift a null app (the bug)');
  assert.equal(trainWindowSkipReason(trainPr(), NOW0), null, 'out of window, lifted by the REST poster');
  const t0 = selectT0Candidates([t0pr(NOW0, { headRefName: TRAIN, headRefOid: SHA, mergeApprovalRuns: [RUN()] })], NOW0);
  assert.equal(t0.enqueue.length, 1, JSON.stringify(t0.skip));
});

test('t/2259 (2): the poster pin is NOT loosened: a REST run posted by another app does not lift, and neither does a run on another head or with another name', () => {
  for (const runs of [[RUN({ app: { id: 15368 } })], [RUN({ app: null })], [RUN({ head_sha: 'b'.repeat(40) })], [RUN({ name: 'other-check' })]]) {
    assert.match(trainWindowSkipReason(trainPr({ mergeApprovalRuns: runs }), NOW0), /lands only in the 60 minutes before a close/, JSON.stringify(runs));
  }
});

test('t/2259 (3): REST unreadable (null, undefined, not a list) does not lift: fail closed', () => {
  for (const runs of [null, undefined, 'x', {}]) assert.match(trainWindowSkipReason(trainPr({ mergeApprovalRuns: runs }), NOW0), /lands only in the 60 minutes/, String(runs));
});

test('t/2259 (4): the NEWEST REST run decides: a newer QUEUED, failed or in-progress run outranks an earlier success; a newer success outranks an earlier failure', () => {
  for (const newer of [{ status: 'queued', conclusion: null }, { status: 'completed', conclusion: 'failure' }, { status: 'in_progress', conclusion: null }]) {
    assert.match(trainWindowSkipReason(trainPr({ mergeApprovalRuns: [RUN({ id: 100 }), RUN({ id: 101, ...newer })] }), NOW0), /lands only in the 60 minutes/, JSON.stringify(newer));
  }
  assert.equal(trainWindowSkipReason(trainPr({ mergeApprovalRuns: [RUN({ id: 99, conclusion: 'failure' }), RUN({ id: 100 })] }), NOW0), null);
});

test('t/2259 (5): the existing GraphQL lift is unchanged, and a non-train PR is never gated; approvedAtHeadFromRest is false without runs', () => {
  assert.equal(trainWindowSkipReason({ headRefName: TRAIN, headRefOid: SHA, contexts: [MA()] }, NOW0), null, 'a user token still shows app 5912670 over GraphQL');
  assert.equal(approvedAtHeadFromRest({ headRefOid: SHA }), false);
  assert.equal(approvedAtHeadFromRest(undefined), false);
});

test('t/2259: liftDiagLine: `lift-diag #N graphql.app=<id|null> rest.app=<id|null|unreadable> lift=<true|false>`; null for a non-train or train/security; the null-app reproduction reads graphql.app=null rest.app=5912670 lift=true', () => {
  assert.equal(liftDiagLine(trainPr()), 'lift-diag #7291 graphql.app=null rest.app=5912670 lift=true');
  assert.equal(liftDiagLine(trainPr({ contexts: [MA()] })), 'lift-diag #7291 graphql.app=5912670 rest.app=5912670 lift=true');
  assert.equal(liftDiagLine(trainPr({ mergeApprovalRuns: null })), 'lift-diag #7291 graphql.app=null rest.app=unreadable lift=false');
  assert.equal(liftDiagLine(trainPr({ mergeApprovalRuns: [RUN({ app: { id: 15368 } })] })), 'lift-diag #7291 graphql.app=null rest.app=15368 lift=false');
  assert.equal(liftDiagLine(trainPr({ mergeApprovalRuns: [], contexts: [] })), 'lift-diag #7291 graphql.app=null rest.app=null lift=false');
  assert.equal(liftDiagLine(trainPr({ headRefName: 'feat/x' })), null);
  assert.equal(liftDiagLine(trainPr({ headRefName: 'train/security-20261204' })), null);
  assert.ok(!/token|secret|ghp_|Bearer/i.test(liftDiagLine(trainPr())), 'no token or secret in the line');
});

test('t/2259: withMergeApprovalRuns reads the REST runs ONCE per open same-repo non-draft area-train PR (never for a non-train, train/security, draft or fork PR), logs one lift-diag line each, and a failed read is null + a WARN (fail closed)', () => {
  const reads = []; const logs = [];
  const prs = [
    { number: 1, headRefName: TRAIN, headRefOid: SHA, isDraft: false, isCrossRepository: false, contexts: [] },
    { number: 2, headRefName: 'feat/x', headRefOid: SHA, isDraft: false, isCrossRepository: false, contexts: [] },
    { number: 3, headRefName: 'train/security-20261204', headRefOid: SHA, isDraft: false, isCrossRepository: false, contexts: [] },
    { number: 4, headRefName: TRAIN, headRefOid: SHA, isDraft: true, isCrossRepository: false, contexts: [] },
    { number: 5, headRefName: TRAIN, headRefOid: SHA, isDraft: false, isCrossRepository: true, contexts: [] },
    { number: 6, headRefName: 'train/lib-20261204', headRefOid: 'c'.repeat(40), isDraft: false, isCrossRepository: false, contexts: [] },
  ];
  withMergeApprovalRuns('o/r', prs, { readRuns: (sha) => { reads.push(sha); if (sha.startsWith('c')) throw new Error('HTTP 502\nbad gateway'); return [RUN()]; }, log: (m) => logs.push(m) });
  assert.deepEqual(reads, [SHA, 'c'.repeat(40)], 'only PRs 1 and 6 were read');
  assert.deepEqual(prs[0].mergeApprovalRuns, [RUN()]);
  assert.equal(prs[5].mergeApprovalRuns, null, 'a failed read is null');
  for (const i of [1, 2, 3, 4]) assert.equal(prs[i].mergeApprovalRuns, undefined);
  assert.deepEqual(logs.filter((l) => l.startsWith('lift-diag')), ['lift-diag #1 graphql.app=null rest.app=5912670 lift=true', 'lift-diag #6 graphql.app=null rest.app=unreadable lift=false']);
  assert.ok(logs.some((l) => /^WARN t\/2259: could not read the merge-approval check runs of #6 over REST \(HTTP 502\)/.test(l)), logs.join(' | '));
});

test('t/2259: listOpenPRs ends in withMergeApprovalRuns (both sweeps read their PRs through it), and the sweeps read the lift from the PR objects', () => {
  const src = readFileSync(new URL('./t0-enqueue-sweep.mjs', import.meta.url), 'utf8');
  assert.match(src, /return withMergeApprovalRuns\(repo, prs\);/);
  assert.match(readFileSync(new URL('./train-window.mjs', import.meta.url), 'utf8'), /approvedAtHeadFromContexts\(pr\.contexts\) \|\| approvedAtHeadFromRest\(pr\)/);
});
