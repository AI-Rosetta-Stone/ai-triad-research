// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/882: which failed PRs the rate-limited re-run sweep re-runs, and when. Fixtures are shaped on #5692 (2026-11-30): its gates
// crashed 'RATE-LIMITED, re-run after 12:42Z' and sat red for 40 minutes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classifyPr, headroom, reRunAfter, sweep, workflowPathOf, ALLOWED_WORKFLOWS, ALLOWED_WORKFLOW_NAMES, HEADROOM_FLOOR, MAX_RERUNS, MAX_ANNOTATION_READS } from './rate-limited-rerun-sweep.mjs';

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
    const v = classifyPr(pr(1, [check('evaluate', { checkSuite: { workflowRun: { databaseId: 5, event, workflow: { name: 'tier-check' } } } })]));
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
      getRun: (id) => { calls.push(`get ${id}`); const r = runs[id] ?? { status: 'completed', run_attempt: 1, head_sha: HEAD, path: '.github/workflows/t1-approval-guard.yml@refs/heads/main', event: 'pull_request_target' }; if (r instanceof Error) throw r; return r; },
      rerun: (id) => { calls.push(`rerun ${id}`); if (failRerun.has(id)) throw new Error('HTTP 403'); },
    },
  };
}
const lines = () => { const l = []; return { l, log: (m) => l.push(m) }; };

test('sweep: only-RATE-LIMITED PR past its reset with headroom: the failed jobs of each run are re-run, once, and every re-run is a WARN line naming PR, run and reset', async () => {
  const f = fakeIo({ prs: [pr(5692, [check('evaluate')]), pr(5693, [ok('lint')])] });
  const { l, log } = lines();
  const r = await sweep({ io: f.io, now: AFTER_RESET, log });
  assert.deepEqual(f.calls, ['rate_limit', 'list', 'annotations', 'get 111', 'rerun 111']);
  assert.deepEqual(r.actions, [{ pr: 5692, run: 111, done: true }]);
  const warn = l.find((x) => /re-ran the failed jobs/.test(x));
  assert.match(warn, /^::warning::WARN: rate-limited-rerun: re-ran the failed jobs of #5692 run 111 \(\.github\/workflows\/t1-approval-guard\.yml, pull_request_target\), the guard's named reset 12:42Z after a RATE-LIMITED crash/);
  assert.deepEqual(r.calls, { graphql: 1, annotations: 1, rateLimit: 1, getRun: 1, rerun: 1 });
});

test('sweep: a mixed-failure PR is left alone (no run call at all)', async () => {
  const real = check('test-node', { annotations: { nodes: [{ message: 'AssertionError' }] } });
  const f = fakeIo({ prs: [pr(1, [check('evaluate'), real])] });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(f.calls.filter((c) => c !== 'annotations'), ['rate_limit', 'list'], 'no run call: nothing qualified');
  assert.deepEqual(r.actions, []);
  assert.match(r.skipped[0].why, /not a rate limit/);
});

test('sweep: once per run per head: a run already at attempt 2 (our own earlier re-run, or a human one) is never re-run again', async () => {
  const f = fakeIo({ prs: [pr(5692, [check('evaluate')])], runs: { 111: { status: 'completed', run_attempt: 2, head_sha: HEAD, path: '.github/workflows/t1-approval-guard.yml@refs/heads/main', event: 'pull_request_target' } } });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(f.calls, ['rate_limit', 'list', 'annotations', 'get 111']);
  assert.match(r.skipped.at(-1).why, /already re-run \(attempt 2\): once per run/);
  // a run still in progress, or one for an older head, is not re-run either
  const g = fakeIo({ prs: [pr(1, [check('evaluate')])], runs: { 111: { status: 'in_progress', run_attempt: 1, head_sha: HEAD, path: '.github/workflows/t1-approval-guard.yml@refs/heads/main', event: 'pull_request_target' } } });
  assert.deepEqual((await sweep({ io: g.io, now: AFTER_RESET, log: () => {} })).actions, []);
  const h = fakeIo({ prs: [pr(1, [check('evaluate')])], runs: { 111: { status: 'completed', run_attempt: 1, head_sha: 'b'.repeat(40), path: '.github/workflows/t1-approval-guard.yml@refs/heads/main', event: 'pull_request_target' } } });
  assert.deepEqual((await sweep({ io: h.io, now: AFTER_RESET, log: () => {} })).actions, []);
});

test('sweep: no re-run before the reset the guard named', async () => {
  const f = fakeIo({ prs: [pr(5692, [check('evaluate')])] });
  const r = await sweep({ io: f.io, now: BEFORE_RESET, log: () => {} });
  assert.deepEqual(f.calls, ['rate_limit', 'list', 'annotations'], 'nothing past its reset: no run call');
  assert.match(r.skipped[0].why, /re-run after 12:42Z/);
});

test('sweep: below the headroom floor (or with rate_limit unreadable) it makes NO further call at all: no list, no annotations, no run call', async () => {
  for (const core of [{ remaining: 120, reset: 1796046000 }, new Error('HTTP 502'), { remaining: 'x', reset: 1 }]) {
    const f = fakeIo({ prs: [pr(5692, [check('evaluate')])], core });
    const { l, log } = lines();
    const r = await sweep({ io: f.io, now: AFTER_RESET, log });
    assert.deepEqual(f.calls, ['rate_limit'], 'zero cost beyond the free rate_limit read');
    assert.deepEqual(r.actions, []);
    assert.ok(l.some((x) => /::warning::WARN: rate-limited-rerun: not looking at any PR: /.test(x)));
  }
  const low = fakeIo({ prs: [pr(5692, [check('evaluate')])], core: { remaining: 120, reset: 1796046000 } });
  assert.deepEqual((await sweep({ io: low.io, now: AFTER_RESET, floor: 100, log: () => {} })).actions.map((a) => a.run), [111], 'the floor is a parameter');
});

test('sweep: dry-run only logs what WOULD be re-run, and never calls rerun', async () => {
  for (const opts of [{ dryRun: true }]) {
    const f = fakeIo({ prs: [pr(5692, [check('evaluate')])] });
    const { l, log } = lines();
    const r = await sweep({ io: f.io, now: AFTER_RESET, log, ...opts });
    assert.ok(!f.calls.some((c) => c.startsWith('rerun')), JSON.stringify(opts));
    assert.ok(l.some((x) => /WOULD re-run the failed jobs of #5692 run 111/.test(x)));
    assert.deepEqual(r.actions, [{ pr: 5692, run: 111, done: false }]);
  }
});

test('sweep: the per-sweep cap, a failed re-run call, an unreadable list and an unreadable run each degrade to a WARN, never a crash', async () => {
  const many = Array.from({ length: MAX_RERUNS + 2 }, (_, i) => pr(100 + i, [check('evaluate', { checkSuite: { workflowRun: { databaseId: 500 + i, event: 'pull_request', workflow: { name: 'tier-check' } } } })]));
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

test('t/882 cost: a PR with no failed check costs no annotations call; a PR with a failed commit status is dropped BEFORE any annotations call; unreadable annotations leave the PR alone', async () => {
  const g = fakeIo({ prs: [pr(1, [ok('lint')]), pr(2, [{ __typename: 'StatusContext', context: 'x', state: 'ERROR' }, check('evaluate')])] });
  await sweep({ io: g.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(g.calls, ['rate_limit', 'list'], 'no annotation read for either PR');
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

// ── Security's shape (t/882#4): its own job, minimal permissions, one token, a sparse checkout, an allowlist ──
const YML = fs.readFileSync(new URL('../../.github/workflows/enqueue-sweep.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const JOBS_AT = YML.indexOf('\njobs:\n');
function jobText(name) {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [A-Za-z0-9_-]+:\\n|(?![\\s\\S]))`, 'm').exec(YML.slice(JOBS_AT));
  return m ? m[0] : null;
}
const RERUN = jobText('rerun');
const SCRIPT_FILE = new URL('./rate-limited-rerun-sweep.mjs', import.meta.url);
const SCRIPT = fs.readFileSync(SCRIPT_FILE, 'utf8');

test('t/882 (1): the rerun job is its OWN job and its permissions block is EXACTLY contents: read, actions: write, pull-requests: read, checks: read', () => {
  assert.ok(RERUN, 'a job named rerun');
  const perms = /^ {4}permissions:\n((?: {6}\S.*\n)+)/m.exec(RERUN);
  assert.ok(perms, 'a job-level permissions block');
  assert.equal(perms[1], '      contents: read\n      actions: write\n      pull-requests: read\n      checks: read\n');
  // the sweep job (which holds the App key) did NOT gain a permission block or actions: write
  const sweepJob = jobText('sweep').replace(/^\s*#.*$/gm, '');   // comments (the next job's header comment sits at its end) are not configuration
  assert.doesNotMatch(sweepJob, /^ {4}permissions:/m);
  assert.doesNotMatch(sweepJob, /actions: write/);
  assert.doesNotMatch(sweepJob, /rate-limited-rerun-sweep/);
  // and the workflow-level permissions stay contents: read
  assert.match(YML, /^permissions:\n {2}contents: read /m);
});

test('t/882 (1): the rerun job has no App token, no secrets, no vars and no other job as a need', () => {
  assert.doesNotMatch(RERUN, /create-github-app-token|steps\.app|secrets\.|vars\.|DEPENDABOT_MERGE|APP_PRIVATE_KEY/);
  assert.doesNotMatch(RERUN, /^ {4}needs:/m);
  assert.doesNotMatch(RERUN, /^ {4}environment:/m);
  // t/891: the job is no longer limited to schedule/dispatch; the throttle (below) bounds it instead
  assert.doesNotMatch(RERUN, /^ {4}if:/m);
});

// ── t/891: a frequent trigger (workflow_run) bounded by a concurrency group and a 10-minute minimum interval ──
const ON_BLOCK = /^on:\n([\s\S]*?)^permissions:/m.exec(YML)[1];

test('t/891: the workflow still triggers on workflow_run (CI, t1-approval-guard), the cron backstop and dispatch', () => {
  assert.match(ON_BLOCK, /^ {2}workflow_run:\n[\s\S]*?workflows: \[CI, t1-approval-guard\]/m);
  assert.match(ON_BLOCK, /^ {2}schedule:/m);
  assert.match(ON_BLOCK, /^ {2}workflow_dispatch:/m);
});

test('t/891: the rerun job has its own concurrency group, never cancelling a running sweep, apart from the sweep job\'s group', () => {
  assert.match(RERUN, /^ {4}concurrency:\n {6}group: enqueue-sweep-rerun\n {6}cancel-in-progress: false\n/m);
  assert.doesNotMatch(RERUN, /cancel-in-progress: true/);
  assert.match(YML, /^concurrency:\n {2}group: enqueue-sweep\n {2}cancel-in-progress: false\n/m);
});

test('t/891: the interval gate: 600 s, read from an Actions cache marker (no core-pool call), skipped for schedule/dispatch, and it gates the checkout and the sweep', () => {
  assert.match(RERUN, /MIN_INTERVAL_SECONDS: '600'/);
  assert.match(RERUN, /uses: actions\/cache\/restore@[0-9a-f]{40} {2}# v[\d.]+\n {8}with:\n {10}path: \.rerun-marker\n {10}key: rerun-marker-none\n {10}restore-keys: rerun-marker-\n {10}lookup-only: true/);
  assert.match(RERUN, /uses: actions\/cache\/save@[0-9a-f]{40}/);
  assert.match(RERUN, /\[ "\$EVENT" != workflow_run \]/);
  // the marker is saved only when due; checkout and sweep run only when due
  assert.match(RERUN, /- name: Save the marker \(t\/891\)\n {8}if: steps\.gate\.outputs\.due == 'true'/);
  assert.match(RERUN, /- uses: actions\/checkout@[0-9a-f]{40} {2}# v6\n {8}if: steps\.gate\.outputs\.due == 'true'/);
  assert.match(RERUN, /- name: Re-run guards that crashed RATE-LIMITED \(t\/882\)\n {8}if: steps\.gate\.outputs\.due == 'true'/);
  // the gate uses no GitHub API call (no gh / curl / api.github.com)
  const gateStep = /- name: Minimum interval gate[\s\S]*?(?=\n {6}- name: Write the marker)/.exec(RERUN)[0];
  assert.doesNotMatch(gateStep, /\bgh\b|curl|api\.github\.com|GH_TOKEN/);
});

test('t/891: the gate logic: within 600 s skip, at or past 600 s due, no/garbled marker due (with a warning), non-workflow_run always due', () => {
  const run = (matched, event, now = 10000) => {
    const last = String(matched).replace(/^rerun-marker-/, '');
    if (event !== 'workflow_run') return 'due';
    if (/^[0-9]+$/.test(last) && now - Number(last) < 600) return 'skip';
    return 'due';
  };
  assert.equal(run('rerun-marker-9500', 'workflow_run'), 'skip');
  assert.equal(run('rerun-marker-9400', 'workflow_run'), 'due');
  assert.equal(run('rerun-marker-9401', 'workflow_run'), 'skip');
  assert.equal(run('', 'workflow_run'), 'due');
  assert.equal(run('rerun-marker-x', 'workflow_run'), 'due');
  assert.equal(run('rerun-marker-9999', 'schedule'), 'due');
  assert.equal(run('rerun-marker-9999', 'workflow_dispatch'), 'due');
  // the shell in the workflow encodes exactly this rule
  assert.match(RERUN, /elif \[\[ "\$last" =~ \^\[0-9\]\+\$ \]\] && \[ \$\(\(now - last\)\) -lt "\$MIN_INTERVAL_SECONDS" \]; then/);
});

test('t/882 (2): a sparse checkout of main, persist-credentials false, limited to the script and its imports, and no install', () => {
  const co = /- uses: actions\/checkout@[0-9a-f]{40} {2}# v\d+\n {8}if: steps\.gate\.outputs\.due == 'true'\n {8}with:\n((?: {10}.*\n| {12}.*\n)+)/.exec(RERUN);
  assert.ok(co, 'the checkout step');
  assert.match(co[1], /^ {10}ref: main$/m);
  assert.match(co[1], /^ {10}persist-credentials: false$/m);
  assert.match(co[1], /^ {10}sparse-checkout-cone-mode: false$/m);
  const listed = [...co[1].matchAll(/^ {12}(operations\/devops\/\S+)$/gm)].map((m) => m[1]).sort();
  // the closure of local imports starting at the script, read from the files
  const closure = new Set(['operations/devops/rate-limited-rerun-sweep.mjs']);
  const queue = [...closure];
  while (queue.length) {
    const f = queue.pop();
    const text = fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*['"]\.\/([A-Za-z0-9._-]+\.mjs)['"]/g)) {
      const dep = `operations/devops/${m[1]}`;
      if (!closure.has(dep)) { closure.add(dep); queue.push(dep); }
    }
  }
  assert.deepEqual(listed, [...closure].sort(), 'the sparse list is EXACTLY the import closure of the script');
  assert.doesNotMatch(RERUN, /\b(npm|pnpm|yarn|pip|pip3|corepack|apt|apt-get|setup-node|setup-python)\b/, 'no install and no toolchain setup');
});

test('t/882 (3): github.token is on the one step only, and it is the only token in the job', () => {
  const tokens = RERUN.match(/\$\{\{ [^}]*token[^}]* \}\}/g) ?? [];
  assert.deepEqual(tokens, ['${{ github.token }}']);
  assert.equal((RERUN.match(/GH_TOKEN:/g) ?? []).length, 1);
  assert.match(RERUN, /- name: Re-run guards that crashed RATE-LIMITED \(t\/882\)\n {8}if: steps\.gate\.outputs\.due == 'true'\n {8}env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n {10}DRY_RUN:/);
  assert.match(RERUN, /run: node operations\/devops\/rate-limited-rerun-sweep\.mjs "\$\{\{ github\.repository \}\}" \$DRY_RUN/);
  assert.equal((RERUN.match(/^ {6}- /gm) ?? []).length, 6, 'exactly six steps (t/891): marker lookup, gate, marker write, marker save, checkout, sweep');
  assert.equal((RERUN.match(/^ {8}uses: |^ {6}- uses: /gm) ?? []).length, 3, 'only three action steps: cache restore, cache save, checkout');
  // the script reads no other token variable
  assert.doesNotMatch(SCRIPT, /process\.env\.(?!GH_TOKEN\b)\w*TOKEN/);
  assert.doesNotMatch(SCRIPT, /RERUN_GH_TOKEN/);
});

test('t/882 (4): the allowlist names the guard workflows and codeql.yml by path, each a real file; a deploy or release workflow is never on it', () => {
  assert.ok(ALLOWED_WORKFLOWS.length >= 5);
  assert.ok(ALLOWED_WORKFLOWS.includes('.github/workflows/codeql.yml'), 'Security p/131#167: CodeQL Analysis is required, so its rate-limit crashes are re-run too');
  for (const p of ALLOWED_WORKFLOWS) {
    assert.match(p, /^\.github\/workflows\/[a-z0-9-]+\.yml$/, p);
    assert.ok(fs.existsSync(new URL(`../../${p}`, import.meta.url)), `${p} exists`);
  }
  for (const bad of ['deploy-azure', 'continuous-deploy', 'container', 'base-image', 'release', 'ci.yml', 'dependabot-lockfile-heal']) {
    assert.ok(!ALLOWED_WORKFLOWS.some((p) => p.includes(bad)), `${bad} must not be on the allowlist`);
  }
  assert.equal(workflowPathOf({ path: '.github/workflows/tier-check.yml@refs/heads/main' }), '.github/workflows/tier-check.yml');
  assert.equal(workflowPathOf({}), '');
});

test('t/882 (4): a run whose workflow is NOT on the allowlist is never re-run, even for a RATE-LIMITED pull_request run; an unknown path is not on it either', async () => {
  for (const path of ['.github/workflows/deploy-azure.yml@refs/heads/main', '.github/workflows/ci.yml@refs/pull/9/merge', '.github/workflows/codeql-lookalike.yml@refs/heads/main', '.github/workflows/not-codeql.yml@refs/heads/main', '']) {
    const f = fakeIo({ prs: [pr(5681, [check('evaluate')])], runs: { 111: { status: 'completed', run_attempt: 1, head_sha: HEAD, path, event: 'pull_request' } } });
    const { l, log } = lines();
    const r = await sweep({ io: f.io, now: AFTER_RESET, log });
    assert.ok(!f.calls.some((c) => c.startsWith('rerun')), `re-ran ${path}`);
    assert.deepEqual(r.actions, []);
    assert.match(r.skipped.at(-1).why, /is not on the allowlist/);
  }
  // an allowlisted path with an event that is not re-runnable (a workflow_dispatch of a guard) is refused too
  const g = fakeIo({ prs: [pr(1, [check('evaluate')])], runs: { 111: { status: 'completed', run_attempt: 1, head_sha: HEAD, path: '.github/workflows/tier-check.yml@refs/heads/main', event: 'workflow_dispatch' } } });
  assert.deepEqual((await sweep({ io: g.io, now: AFTER_RESET, log: () => {} })).actions, []);
});

test('t/882: the script uses only these actions/GitHub endpoints: rate_limit, graphql, check-run annotations, GET run, and POST rerun-failed-jobs (never dispatches, cancels or deletes)', () => {
  const endpoints = [...SCRIPT.matchAll(/gh\(\[([^\]]*)\]\)/g)].map((m) => m[1]);
  assert.ok(endpoints.length >= 5);
  for (const e of endpoints) assert.match(e, /'api'/, e);
  assert.doesNotMatch(SCRIPT, /dispatches|\/cancel|force-cancel|-X', 'DELETE'|'DELETE'|workflow_dispatch|\/logs|\/caches|gh', \['run'|'workflow'/);
  assert.doesNotMatch(SCRIPT, /-X', 'PUT'|-X', 'PATCH'/);
  const posts = [...SCRIPT.matchAll(/'-X', '(POST|PUT|PATCH|DELETE)', `([^`]*)`/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(posts, ['POST repos/${repo}/actions/runs/${id}/rerun-failed-jobs']);
});

test('t/882: annotation reads are capped per sweep; beyond the cap the remaining PRs are left alone, not guessed', async () => {
  const many = Array.from({ length: MAX_ANNOTATION_READS + 5 }, (_, i) => pr(200 + i, [check('evaluate', { annotations: { nodes: [{ message: 'AssertionError' }] } })]));
  const f = fakeIo({ prs: many });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.equal(r.calls.annotations, MAX_ANNOTATION_READS);
  assert.equal(r.actions.length, 0);
  assert.ok(r.skipped.some((x) => /per-sweep cap of 30 annotation reads/.test(x.why)));
});

test('t/882: the matcher is the one t/867 uses (imported, not copied)', () => {
  assert.match(SCRIPT, /import \{ RATE_LIMITED_RE \} from '\.\/infra-rearm-sweep\.mjs';/);
  assert.doesNotMatch(SCRIPT, /API rate limit \(already/, 'the sweep does not carry its own copy of the pattern');
});

// ── t/882#7 (Security p/131#167): codeql.yml is allowed, and ONLY for a rate-limit crash ──
const CODEQL = '.github/workflows/codeql.yml@refs/heads/main';
const codeqlRun = { 111: { status: 'completed', run_attempt: 1, head_sha: HEAD, path: CODEQL, event: 'pull_request' } };
const codeqlCheck = (name, message, over = {}) => check(name, {
  annotations: { nodes: [{ message }] },
  checkSuite: { workflowRun: { databaseId: 111, event: 'pull_request', workflow: { name: 'CodeQL SAST' } } },
  ...over,
});

test('t/882#7: a CodeQL pull_request run that crashed on the RATE LIMIT is re-run (it is on the allowlist), and the line names codeql.yml', async () => {
  const f = fakeIo({ prs: [pr(5681, [codeqlCheck('Analyze (javascript-typescript)', 'Failed to gather information for telemetry: API rate limit exceeded for installation.')])], runs: codeqlRun });
  const { l, log } = lines();
  const r = await sweep({ io: f.io, now: AFTER_RESET, log });
  assert.deepEqual(r.actions, [{ pr: 5681, run: 111, done: true }]);
  assert.ok(f.calls.includes('rerun 111'));
  assert.ok(l.some((x) => /re-ran the failed jobs of #5681 run 111 \(\.github\/workflows\/codeql\.yml, pull_request\)/.test(x)));
});

test('t/882#7: a CodeQL run that failed on FINDINGS (alerts or an analysis failure, not a rate-limit crash) is NEVER re-run, alone or beside a rate-limit crash', async () => {
  const findings = [
    'CodeQL detected 3 new alerts: js/sql-injection in taxonomy-editor/src/server/query.ts',
    'Code scanning found 1 high severity alert in this pull request.',
    'CodeQL analysis failed: the extractor reported a fatal error while building the database (exit code 32).',
    'Process completed with exit code 1.',
    'A fatal error occurred: Unable to find a CodeQL database for language javascript-typescript',
  ];
  for (const message of findings) {
    const f = fakeIo({ prs: [pr(5700, [codeqlCheck('Analyze (javascript-typescript)', message)])], runs: codeqlRun });
    const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
    assert.deepEqual(r.actions, [], message);
    assert.ok(!f.calls.some((c) => /^(get|rerun)/.test(c)), `no run call for: ${message}`);
    assert.match(r.skipped[0].why, /not a rate limit/, message);
    // the same findings failure next to a genuine rate-limit crash in the SAME run still leaves the PR alone (every failure must be a crash)
    const mixed = fakeIo({ prs: [pr(5701, [codeqlCheck('Analyze (javascript-typescript)', message), codeqlCheck('Analyze (python)', 'Failed to gather information for telemetry: API rate limit exceeded for installation.')])], runs: codeqlRun });
    const rm = await sweep({ io: mixed.io, now: AFTER_RESET, log: () => {} });
    assert.deepEqual(rm.actions, [], `mixed: ${message}`);
    assert.ok(!mixed.calls.some((c) => c.startsWith('rerun')), `mixed: ${message}`);
  }
});

test('t/882#7: CodeQL stays inside the same rules: a merge_group CodeQL run, an attempt-2 run and a push-event run are not re-run', async () => {
  const rl = 'Failed to gather information for telemetry: API rate limit exceeded for installation.';
  for (const [label, meta, ev] of [
    ['merge_group event', { ...codeqlRun[111], event: 'merge_group' }, 'merge_group'],
    ['attempt 2', { ...codeqlRun[111], run_attempt: 2 }, 'pull_request'],
    ['push event', { ...codeqlRun[111], event: 'push' }, 'push'],
  ]) {
    const f = fakeIo({ prs: [pr(1, [codeqlCheck('Analyze (javascript-typescript)', rl, { checkSuite: { workflowRun: { databaseId: 111, event: ev, workflow: { name: 'CodeQL SAST' } } } })])], runs: { 111: meta } });
    const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
    assert.ok(!f.calls.some((c) => c.startsWith('rerun')), label);
    assert.deepEqual(r.actions, [], label);
  }
});

// ── SO's condition (t/882#11): a failed check from a workflow NOT on the allowlist skips the PR with zero reads ──
const ciJob = (name = 'test-node', over = {}) => check(name, {
  annotations: { nodes: [{ message: 'AssertionError: expected 1 to equal 2' }] },
  checkSuite: { workflowRun: { databaseId: 9, event: 'pull_request', workflow: { name: 'CI' } } },
  ...over,
});

test('t/882#11: a red ci.yml job beside a rate-limited guard costs 0 annotation reads and no re-run, in either order', async () => {
  for (const nodes of [[check('evaluate'), ciJob()], [ciJob(), check('evaluate')]]) {
    const f = fakeIo({ prs: [pr(5800, nodes)] });
    const { l, log } = lines();
    const r = await sweep({ io: f.io, now: AFTER_RESET, log });
    assert.equal(r.calls.annotations, 0, 'zero annotation reads');
    assert.ok(!f.calls.includes('annotations'));
    assert.ok(!f.calls.some((c) => /^(get|rerun)/.test(c)), 'no run call and no re-run');
    assert.deepEqual(r.actions, []);
    assert.match(r.skipped[0].why, /test-node failed in workflow "CI", which is not on the allowlist \(no annotation was read\)/);
    assert.ok(!l.some((x) => /re-ran|WOULD re-run/.test(x)));
  }
  // the failed ci.yml job need not have a rate-limit lookalike: ANY non-allowlisted workflow does it (deploy, release, a heal)
  for (const name of ['Deploy to Azure', 'continuous-deploy', 'dependabot-lockfile-heal', 'CodeQL SAST lookalike']) {
    const f = fakeIo({ prs: [pr(5801, [check('evaluate'), ciJob('x', { checkSuite: { workflowRun: { databaseId: 8, event: 'pull_request', workflow: { name } } } })])] });
    const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
    assert.equal(r.calls.annotations, 0, name);
    assert.deepEqual(r.actions, [], name);
  }
});

test('t/882#11: the same PR WITHOUT the red ci.yml job is still re-run (the new rule only adds a disqualifier)', async () => {
  const f = fakeIo({ prs: [pr(5802, [check('evaluate'), { ...ciJob('lint'), conclusion: 'SUCCESS', annotations: { nodes: [] } }])] });
  const r = await sweep({ io: f.io, now: AFTER_RESET, log: () => {} });
  assert.deepEqual(r.actions, [{ pr: 5802, run: 111, done: true }]);
});

test('t/882#11: a failed check that belongs to NO workflow run (code scanning\'s own check) is still judged by its annotations, as before', () => {
  const noRun = check('CodeQL Analysis', { checkSuite: null, annotations: { nodes: [{ message: 'API rate limit exceeded for installation' }] } });
  const v = classifyPr(pr(1, [noRun, check('evaluate')]));
  assert.equal(v.eligible, true, v.why);
  const findings = check('CodeQL Analysis', { checkSuite: null, annotations: { nodes: [{ message: '3 new alerts' }] } });
  assert.equal(classifyPr(pr(1, [findings, check('evaluate')])).eligible, false);
});

test('t/882#11: ALLOWED_WORKFLOW_NAMES is exactly the `name:` of each ALLOWED_WORKFLOWS file (so the two lists cannot drift)', () => {
  const names = ALLOWED_WORKFLOWS.map((p) => /^name:\s*(.+?)\s*$/m.exec(fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n'))?.[1].replace(/^['"]|['"]$/g, ''));
  assert.deepEqual([...ALLOWED_WORKFLOW_NAMES].sort(), names.sort());
  assert.equal(ALLOWED_WORKFLOW_NAMES.length, ALLOWED_WORKFLOWS.length);
});
