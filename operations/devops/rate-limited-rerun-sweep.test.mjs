// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/882: which failed PRs the rate-limited re-run sweep re-runs, and when. Fixtures are shaped on #5692 (2026-11-30): its gates
// crashed 'RATE-LIMITED, re-run after 12:42Z' and sat red for 40 minutes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classifyPr, headroom, reRunAfter, sweep, HEADROOM_FLOOR, MAX_RERUNS } from './rate-limited-rerun-sweep.mjs';

const RL = 't1-approval-guard: RATE-LIMITED, re-run after 12:42Z. GitHub API quota exhausted.';
const HEAD = 'a'.repeat(40);
const T_CRASH = '2026-11-30T12:24:00Z';
const AFTER_RESET = Date.parse('2026-11-30T12:50:00Z');
const BEFORE_RESET = Date.parse('2026-11-30T12:30:00Z');

let nextId = 1000;
const check = (name, over = {}) => ({
  __typename: 'CheckRun', databaseId: nextId++, name, status: 'COMPLETED', conclusion: 'FAILURE', completedAt: T_CRASH,
  annotations: { nodes: [{ message: RL }] }, checkSuite: { workflowRun: { databaseId: 111, event: 'pull_request_target', workflow: { name: 't1-approval-guard' } } }, ...over,
});
const ok = (name) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: T_CRASH, annotations: { nodes: [] }, checkSuite: { workflowRun: { databaseId: 9, event: 'pull_request', workflow: { name: 'CI' } } } });
const pr = (number, nodes, over = {}) => ({ number, isDraft: false, headRefOid: HEAD, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes } } } }] }, ...over });

test('reRunAfter: the first HH:MMZ after the crash; a crash at 23:50 naming 00:10 means tomorrow; the latest of several', () => {
  assert.equal(new Date(reRunAfter([RL], Date.parse(T_CRASH))).toISOString(), '2026-11-30T12:42:00.000Z');
  assert.equal(new Date(reRunAfter(['x: RATE-LIMITED, re-run after 00:10Z.'], Date.parse('2026-11-30T23:50:00Z'))).toISOString(), '2026-12-01T00:10:00.000Z');
  assert.equal(new Date(reRunAfter([RL, 'y: RATE-LIMITED, re-run after 12:55Z'], Date.parse(T_CRASH))).toISOString(), '2026-11-30T12:55:00.000Z');
  assert.equal(reRunAfter(['API rate limit exceeded for installation'], Date.parse(T_CRASH)), null);
});

test('classifyPr: only RATE-LIMITED failures qualify (and name the runs to re-run); passing checks beside them are fine', () => {
  const v = classifyPr(pr(5692, [check('evaluate'), check('tier-check', { checkSuite: { workflowRun: { databaseId: 222, event: 'pull_request_target', workflow: { name: 'tier-check' } } } }), ok('lint')]));
  assert.equal(v.eligible, true, v.why);
  assert.deepEqual(v.runs.map((r) => r.id).sort(), [111, 222]);
  assert.equal(new Date(v.notBefore).toISOString(), '2026-11-30T12:42:00.000Z');
});

test('classifyPr: ANY non-rate-limit failure leaves the PR alone (a test failure, a policy verdict, a failed commit status, too many checks)', () => {
  const real = check('test-node', { annotations: { nodes: [{ message: 'AssertionError: expected 1 to equal 2' }] } });
  assert.equal(classifyPr(pr(1, [check('evaluate'), real])).eligible, false, 'mixed: one real failure');
  assert.match(classifyPr(pr(1, [real])).why, /not a rate limit/);
  assert.equal(classifyPr(pr(1, [check('evaluate', { annotations: { nodes: [{ message: 'consult-hold label present: merge blocked' }] } })])).eligible, false, 'a policy verdict');
  assert.equal(classifyPr(pr(1, [check('evaluate'), { __typename: 'StatusContext', context: 'x', state: 'FAILURE' }])).eligible, false, 'a failed commit status');
  assert.equal(classifyPr(pr(1, [check('evaluate'), { __typename: 'StatusContext', context: 'x', state: 'SUCCESS' }])).eligible, true);
  const many = pr(1, [check('evaluate')]); many.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
  assert.equal(classifyPr(many).eligible, false);
  assert.equal(classifyPr(pr(1, [check('evaluate')], { isDraft: true })).eligible, false);
  assert.equal(classifyPr(pr(1, [ok('lint')])).eligible, false, 'nothing failed');
  assert.equal(classifyPr({ number: 1, commits: { nodes: [] } }).eligible, false);
});

test('classifyPr: cancelled and skipped checks are not failures; a still-running check is judged later; a merge_group or push run is never re-run', () => {
  assert.equal(classifyPr(pr(1, [check('evaluate'), check('x', { conclusion: 'CANCELLED', annotations: { nodes: [] } }), check('y', { conclusion: 'SKIPPED', annotations: { nodes: [] } })])).eligible, true);
  assert.equal(classifyPr(pr(1, [check('evaluate'), check('z', { status: 'IN_PROGRESS', conclusion: null, annotations: { nodes: [] } })])).eligible, true);
  for (const event of ['merge_group', 'push', 'issue_comment', 'schedule']) {
    const v = classifyPr(pr(1, [check('evaluate', { checkSuite: { workflowRun: { databaseId: 5, event, workflow: { name: 'w' } } } })]));
    assert.equal(v.eligible, false, event);
    assert.match(v.why, /re-runnable pull_request run/);
  }
  assert.equal(classifyPr(pr(1, [check('evaluate', { checkSuite: null })])).eligible, false, 'a check that belongs to no workflow run cannot be re-run');
});

test('headroom: needs core.remaining >= the floor; unreadable is not headroom', () => {
  const reset = Math.floor(Date.parse('2026-11-30T13:00:00Z') / 1000);
  assert.equal(headroom({ remaining: 4000, reset }).ok, true);
  assert.equal(headroom({ remaining: HEADROOM_FLOOR, reset }).ok, true);
  const low = headroom({ remaining: HEADROOM_FLOOR - 1, reset });
  assert.equal(low.ok, false);
  assert.match(low.why, /below the headroom floor 500 \(resets 13:00:00Z\)/);
  assert.equal(headroom({ remaining: 'x', reset }).ok, false);
  assert.equal(headroom(null).ok, false);
  assert.equal(headroom({ remaining: 400, reset }, 100).ok, true, 'the floor is a parameter');
});

function fakeIo({ prs, annotationError, core = { remaining: 4000, reset: 1796046000 }, runs = {}, failList, failRerun = new Set() }) {
  const calls = [];
  return {
    calls,
    io: {
      annotations: (id) => {
        calls.push('annotations');
        if (annotationError) throw new Error(annotationError);
        for (const p of prs) for (const n of p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? []) if (n.databaseId === id) return (n.annotations?.nodes ?? []).map((a) => a.message);
        return [];
      },
      listPrs: () => { calls.push('list'); if (failList) throw new Error(failList); return prs; },
      rateLimitCore: () => { calls.push('rate_limit'); if (core instanceof Error) throw core; return core; },
      getRun: (id) => { calls.push(`get ${id}`); const r = runs[id] ?? { status: 'completed', run_attempt: 1, head_sha: HEAD }; if (r instanceof Error) throw r; return r; },
      rerun: (id) => { calls.push(`rerun ${id}`); if (failRerun.has(id)) throw new Error('HTTP 403'); },
    },
  };
}
const lines = () => { const l = []; return { l, log: (m) => l.push(m) }; };

test('sweep: only-RATE-LIMITED PR past its reset with headroom: the failed jobs of each run are re-run, once, and every re-run is a WARN line naming PR, run and reset', async () => {
  const f = fakeIo({ prs: [pr(5692, [check('evaluate')]), pr(5693, [ok('lint')])] });
  const { l, log } = lines();
  const r = await sweep({ io: f.io, now: AFTER_RESET, log });
  assert.deepEqual(f.calls, ['list', 'annotations', 'rate_limit', 'get 111', 'rerun 111']);
  assert.deepEqual(r.actions, [{ pr: 5692, run: 111, done: true }]);
  const warn = l.find((x) => /re-ran the failed jobs/.test(x));
  assert.match(warn, /^::warning::WARN: rate-limited-rerun: re-ran the failed jobs of #5692 run 111 \(t1-approval-guard, pull_request_target\), the guard's named reset 12:42Z after a RATE-LIMITED crash/);
  assert.deepEqual(r.calls, { graphql: 1, annotations: 1, rateLimit: 1, getRun: 1, rerun: 1 });
});

test('sweep: a mixed-failure PR is left alone (no run call at all)', async () => {
  const real = check('test-node', { annotations: { nodes: [{ message: 'AssertionError' }] } });
  const f = fakeIo({ prs: [pr(1, [check('evaluate'), real])] });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(f.calls.filter((c) => c !== 'annotations'), ['list'], 'not even rate_limit: nothing qualified');
  assert.deepEqual(r.actions, []);
  assert.match(r.skipped[0].why, /not a rate limit/);
});

test('sweep: once per run per head: a run already at attempt 2 (our own earlier re-run, or a human one) is never re-run again', async () => {
  const f = fakeIo({ prs: [pr(5692, [check('evaluate')])], runs: { 111: { status: 'completed', run_attempt: 2, head_sha: HEAD } } });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(f.calls, ['list', 'annotations', 'rate_limit', 'get 111']);
  assert.match(r.skipped.at(-1).why, /already re-run \(attempt 2\): once per run/);
  // a run still in progress, or one for an older head, is not re-run either
  const g = fakeIo({ prs: [pr(1, [check('evaluate')])], runs: { 111: { status: 'in_progress', run_attempt: 1, head_sha: HEAD } } });
  assert.deepEqual((await sweep({ io: g.io, now: AFTER_RESET, log: () => {} })).actions, []);
  const h = fakeIo({ prs: [pr(1, [check('evaluate')])], runs: { 111: { status: 'completed', run_attempt: 1, head_sha: 'b'.repeat(40) } } });
  assert.deepEqual((await sweep({ io: h.io, now: AFTER_RESET, log: () => {} })).actions, []);
});

test('sweep: no re-run before the reset the guard named', async () => {
  const f = fakeIo({ prs: [pr(5692, [check('evaluate')])] });
  const r = await sweep({ io: f.io, now: BEFORE_RESET, log: () => {} });
  assert.deepEqual(f.calls, ['list', 'annotations'], 'nothing past its reset: no rate_limit and no run call');
  assert.match(r.skipped[0].why, /re-run after 12:42Z/);
});

test('sweep: no re-run below the headroom floor (or when rate_limit is unreadable); a WARN says why and the next sweep tries again', async () => {
  for (const core of [{ remaining: 120, reset: 1796046000 }, new Error('HTTP 502')]) {
    const f = fakeIo({ prs: [pr(5692, [check('evaluate')])], core });
    const { l, log } = lines();
    const r = await sweep({ io: f.io, now: AFTER_RESET, log });
    assert.ok(!f.calls.some((c) => /^(get|rerun)/.test(c)), 'no run call');
    assert.deepEqual(r.actions, []);
    assert.ok(l.some((x) => /::warning::WARN: rate-limited-rerun: not re-running 1 PR\(s\): /.test(x)));
  }
  const low = fakeIo({ prs: [pr(5692, [check('evaluate')])], core: { remaining: 120, reset: 1796046000 } });
  assert.deepEqual((await sweep({ io: low.io, now: AFTER_RESET, floor: 100, log: () => {} })).actions.map((a) => a.run), [111], 'the floor is a parameter');
});

test('sweep: dry-run and a missing re-run token only log what WOULD be re-run, and never call rerun', async () => {
  for (const opts of [{ dryRun: true }, { canRerun: false }]) {
    const f = fakeIo({ prs: [pr(5692, [check('evaluate')])] });
    const { l, log } = lines();
    const r = await sweep({ io: f.io, now: AFTER_RESET, log, ...opts });
    assert.ok(!f.calls.some((c) => c.startsWith('rerun')), JSON.stringify(opts));
    assert.ok(l.some((x) => /WOULD re-run the failed jobs of #5692 run 111/.test(x)));
    assert.deepEqual(r.actions, [{ pr: 5692, run: 111, done: false }]);
  }
});

test('sweep: the per-sweep cap, a failed re-run call, an unreadable list and an unreadable run each degrade to a WARN, never a crash', async () => {
  const many = Array.from({ length: MAX_RERUNS + 2 }, (_, i) => pr(100 + i, [check('evaluate', { checkSuite: { workflowRun: { databaseId: 500 + i, event: 'pull_request', workflow: { name: 'w' } } } })]));
  const f = fakeIo({ prs: many });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.equal(r.actions.filter((a) => a.done).length, MAX_RERUNS);
  assert.ok(r.skipped.some((s) => /per-sweep cap/.test(s.why)));
  const bad = fakeIo({ prs: [pr(1, [check('evaluate')])], failRerun: new Set([111]) });
  const { l, log } = lines();
  const rb = await sweep({ io: bad.io, now: AFTER_RESET, log });
  assert.ok(l.some((x) => /could not re-run #1 run 111/.test(x)));
  assert.deepEqual(rb.actions, []);
  const noList = await sweep({ io: fakeIo({ prs: [], failList: 'HTTP 502' }).io, now: AFTER_RESET, log: (m) => l.push(m) });
  assert.deepEqual(noList.actions, []);
  assert.ok(l.some((x) => /could not list the open PRs/.test(x)));
  const noRun = fakeIo({ prs: [pr(1, [check('evaluate')])], runs: { 111: new Error('HTTP 404') } });
  assert.deepEqual((await sweep({ io: noRun.io, now: AFTER_RESET, log: () => {} })).actions, []);
});

test('the matcher is the one t/867 uses (imported, not copied), and the workflow wires the sweep with both tokens', () => {
  const src = fs.readFileSync(new URL('./rate-limited-rerun-sweep.mjs', import.meta.url), 'utf8');
  assert.match(src, /import \{ RATE_LIMITED_RE \} from '\.\/infra-rearm-sweep\.mjs';/);
  assert.doesNotMatch(src, /API rate limit \(already/, 'the sweep does not carry its own copy of the pattern');
  const yml = fs.readFileSync(new URL('../../.github/workflows/enqueue-sweep.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const step = yml.slice(yml.indexOf('- name: Re-run guards that crashed RATE-LIMITED (t/882)'));
  assert.ok(step.length > 100, 'the step exists');
  const body = step.slice(0, step.indexOf('\n      # t/318'));
  assert.match(body, /GH_TOKEN: \$\{\{ steps\.app\.outputs\.token \}\}/);
  assert.match(body, /RERUN_GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(body, /node operations\/devops\/rate-limited-rerun-sweep\.mjs "\$\{\{ github\.repository \}\}" \$DRY_RUN/);
  assert.match(yml, /^ {4}permissions:\n {6}contents: read\n {6}actions: write {2}# t\/882/m, 'the sweep job has actions: write, scoped to the job');
});

test('t/882 cost: a PR with no failed check costs no annotations call; a PR with a failed commit status is dropped BEFORE any annotations call; unreadable annotations leave the PR alone', async () => {
  const g = fakeIo({ prs: [pr(1, [ok('lint')]), pr(2, [{ __typename: 'StatusContext', context: 'x', state: 'ERROR' }, check('evaluate')])] });
  await sweep({ io: g.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(g.calls, ['list'], 'no annotation read for either PR');
  const h = fakeIo({ prs: [pr(1, [check('evaluate')])], annotationError: 'HTTP 502' });
  const r = await sweep({ io: h.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(r.actions, []);
  assert.match(r.skipped[0].why, /annotations of evaluate could not be read/);
});

test('t/882: the GraphQL query is the light one (no annotations field), so it cannot time out on a long PR list', () => {
  const src = fs.readFileSync(new URL('./rate-limited-rerun-sweep.mjs', import.meta.url), 'utf8');
  const q = /const QUERY = `([\s\S]*?)`;/.exec(src)[1];
  assert.doesNotMatch(q, /annotations/);
  assert.match(q, /databaseId name status conclusion completedAt/);
});
