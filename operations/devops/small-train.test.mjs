// t/3162: the small-change wait, both ways. Run: node --test operations/devops/small-train.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isGateFile } from './gate-file-change.mjs';
import { SMALL_LINES, SMALL_WAIT_MS, readFileCounts, readWasQueued, smallTrainWait, urgencyReason } from './small-train.mjs';

const NOW = Date.parse('2026-12-28T15:00:00Z');
const table = (...t) => ['| Ticket | Owner |', '|---|---|', ...t.map((x) => `| ${x} | A |`)].join('\n');
const young = new Date(NOW - 30 * 60_000).toISOString();
const pr = (over = {}) => ({ headRefName: 'train/devops-20261228', title: 'x', body: table('t/1'), author: 'jpsnover', createdAt: young, ...over });
const files = (lines, extra = []) => () => ({ files: [{ path: 'a.mjs', additions: lines, deletions: 0 }, ...extra], changedFiles: 1 + extra.length });
const run = (over = {}) => smallTrainWait({ pr: pr(), nowMs: NOW, readFiles: files(10), wasQueued: () => false, ...over });

test('one ticket, small, 30 minutes old: held until 2 hours after the PR was opened, with the Eastern time', () => {
  const r = run();
  assert.equal(r.hold, true);
  assert.equal(r.until, Date.parse(young) + SMALL_WAIT_MS);
  assert.match(r.untilText, /12\/28, 11:30 EST/);
  assert.deepEqual([r.ticket, r.lines], ['t/1', 10]);
});

test('allowed: at 2 hours, two tickets, 400 lines, ejected from the queue before', () => {
  assert.equal(run({ pr: pr({ createdAt: new Date(NOW - SMALL_WAIT_MS).toISOString() }) }).hold, false);
  assert.equal(run({ pr: pr({ createdAt: new Date(NOW - SMALL_WAIT_MS + 1000).toISOString() }) }).hold, true);
  assert.equal(run({ pr: pr({ body: table('t/1', 't/2') }) }).hold, false);
  assert.equal(run({ readFiles: files(SMALL_LINES) }).hold, false);
  assert.equal(run({ readFiles: files(SMALL_LINES - 1) }).hold, true);
  assert.equal(run({ wasQueued: () => true }).hold, false);
});

test('generated files and lockfiles do not count towards the size', () => {
  const gen = [{ path: 'x/y.generated.ts', additions: 900, deletions: 0 }, { path: 'pnpm-lock.yaml', additions: 900, deletions: 0 }];
  assert.equal(run({ readFiles: files(10, gen) }).hold, true);
});

test('allowed: an Urgency line, with its reason logged; the template placeholder is not a reason', () => {
  const r = run({ pr: pr({ body: `${table('t/1')}\nUrgency: the release waits on it` }) });
  assert.equal(r.hold, false);
  assert.match(r.logs.join(''), /the release waits on it/);
  assert.equal(urgencyReason('Urgency: <why>'), null);
  assert.equal(run({ pr: pr({ body: `${table('t/1')}\nUrgency: <why>` }) }).hold, true);
});

test('exempt branches: incident, feature, docs/weekly, Dependabot, the security train', () => {
  for (const headRefName of ['incident/t1-x', 'feat/t1-x', 'docs/weekly-2026-52', 'train/security-20261228', 'fix/x']) assert.equal(run({ pr: pr({ headRefName }) }).hold, false, headRefName);
  assert.equal(run({ pr: pr({ author: 'app/dependabot' }) }).hold, false);
});

test('anything unreadable allows, with a WARN', () => {
  const boom = () => { throw new Error('HTTP 502'); };
  for (const [name, over] of [
    ['branch', { pr: undefined }], ['age', { pr: pr({ createdAt: undefined }) }], ['ticket count', { pr: pr({ body: '', title: 'x' }) }],
    ['size', { readFiles: boom }], ['size', { readFiles: () => ({ files: [{ path: 'a', additions: null, deletions: 0 }], changedFiles: 1 }) }],
    ['merge-queue history', { wasQueued: boom }],
  ]) {
    const r = run(over);
    assert.equal(r.hold, false, name);
    assert.match(r.warns.join(''), /not applied/, name);
  }
});

test('the files and queue reads are not made when the PR is already allowed', () => {
  const never = () => { throw new Error('read'); };
  const r = run({ pr: pr({ body: table('t/1', 't/2') }), readFiles: never, wasQueued: never });
  assert.deepEqual([r.hold, r.warns.length], [false, 0]);
});

test('the readers: REST file counts and the queue history; an unusable answer throws', () => {
  const rest = (list, count) => (args) => (args.includes('.changed_files') ? count : list);
  assert.deepEqual(readFileCounts('o/r', 1, rest('["a.mjs",3,1]\n["b",0,2]\n', '7\n')), { files: [{ path: 'a.mjs', additions: 3, deletions: 1 }, { path: 'b', additions: 0, deletions: 2 }], changedFiles: 7 });
  assert.throws(() => readFileCounts('o/r', 1, rest('', '1')), /empty/);
  assert.throws(() => readFileCounts('o/r', 1, rest('["a",1,0]\n', '')), /count was not returned/);
  // The live shape of a never-queued PR: a positive totalCount (every timeline item) and no matching node.
  const answer = (nodes) => () => JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { totalCount: 24, nodes } } } } });
  assert.equal(readWasQueued('o/r', 1, answer([{ __typename: 'AddedToMergeQueueEvent' }])), true);
  assert.equal(readWasQueued('o/r', 1, answer([])), false);
  assert.throws(() => readWasQueued('o/r', 1, answer([{ __typename: 'IssueComment' }])), /not returned/);
  assert.throws(() => readWasQueued('o/r', 1, () => '{}'), /not returned/);
});

test('the rule file is a gate file, so a change to it needs a gate review', () => {
  assert.equal(isGateFile('operations/devops/small-train.mjs'), true);
});
