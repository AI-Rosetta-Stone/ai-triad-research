// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/387: which merge-queue ejections get re-armed. Fixtures are shaped on 2026-11-11's real runs
// (render-smoke's Chromium install on the apt DNS outage, t/374; the merge_group guards on the
// installation rate limit, t/313).
// Run: node --test operations/devops/infra-rearm-sweep.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RATE_LIMITED_RE, PLATFORM_RE, classifyEjection, rearmCount, lastEjection, ejectionsSince, ejectingRun, ejectingRuns, evaluateEjection, isRateLimitError, settledBy, failingStepContext, MAX_PER_HEAD, addedBefore, noChecksReported, noChecksAction } from './infra-rearm-sweep.mjs';

const job = (name, conclusion, failedStep, annotations = [], log = null) => ({
  name, conclusion, log,
  steps: [{ name: 'Set up job', conclusion: 'success' }, ...(failedStep ? [{ name: failedStep, conclusion: conclusion === 'failure' ? 'failure' : conclusion }] : [])],
  annotations: annotations.map((message) => ({ message })),
});
const GATE = job('ci-gate', 'failure', 'Block on any failed/cancelled gated job', ['Process completed with exit code 1.']);

test('t/374 shape: render-smoke failed installing Chromium (apt DNS), ci-gate red as a consequence: INFRA', () => {
  const v = classifyEjection({ jobs: [job('render-smoke', 'failure', 'Install Chromium (Playwright, pinned @playwright/test 1.60.0)', ['Process completed with exit code 1.'],
    "Err:1 http://security.ubuntu.com/ubuntu noble-security InRelease\n  Temporary failure resolving 'security.ubuntu.com'\nFailed to install browsers"), GATE, job('lint', 'success')] });
  assert.equal(v.infra, true, JSON.stringify(v));
  assert.deepEqual(v.detail.map((d) => d.job), ['render-smoke'], 'ci-gate is an aggregate and carries no cause of its own');
});

test('t/313 shape: a merge_group guard failed on "API rate limit already exceeded": INFRA via its annotation', () => {
  const v = classifyEjection({ jobs: [job('joint-gv-guard', 'failure', 'Enumerate the group and refuse if any PR carries joint-gv',
    ['Process completed with exit code 1.', 'get-merge-group-prs: could NOT read mergeQueue entries for main after 3 attempts -- API/INFRA failure or no queue configured. Last error: gh: API rate limit already exceeded for site ID installation.'])] });
  assert.equal(v.infra, true);
  assert.match(v.detail[0].why, /^annotation: /);
});

test('the agreed guard line (t/369, p/173#1) is INFRA', () => {
  const v = classifyEjection({ jobs: [job('consult-hold-guard', 'failure', 'Refuse merge while a consult-hold label is present',
    ['INFRA rate-limit: GitHub API quota exhausted (pool=core), resets=2026-11-11T14:40:00Z; not a policy verdict, re-run after the reset'])] });
  assert.equal(v.infra, true);
});

for (const [what, j] of [
  ['runner lost', job('test-powershell (3)', 'failure', 'Run Pester', ['The runner has received a shutdown signal.'])],
  ['cancelled job (batch cancelled / runner loss)', job('test-electron', 'cancelled', 'Install dependencies')],
  ['timed out', job('test-container', 'timed_out', 'Build image')],
  ['checkout failed on the network', job('lib-lint', 'failure', 'Run actions/checkout@v6', [], 'fatal: unable to access https://github.com/...: Failed to connect: Connection timed out')],
  ['pnpm install hit ECONNRESET', job('renderer-tsc', 'failure', 'Install dependencies (retry on transient nuget/network failures — t/2968)', [], 'ERR_PNPM_META_FETCH_FAIL GET https://registry.npmjs.org/x: request failed, reason: read ECONNRESET')],
  ['registry 503', job('test-python', 'failure', 'pip install -r requirements.txt', [], 'ERROR: HTTP error 503 while getting https://files.pythonhosted.org/... 503 Service Unavailable')],
]) {
  test(`INFRA: ${what}`, () => assert.equal(classifyEjection({ jobs: [j, GATE] }).infra, true));
}

test('NOT INFRA: a real test failure (even next to an infra one) is never re-armed', () => {
  const v = classifyEjection({ jobs: [job('render-smoke', 'failure', 'Install Chromium (Playwright)', [], 'Temporary failure resolving'), job('test-electron-vitest (2)', 'failure', 'Run vitest shard', ['AssertionError: expected 3 to equal 4']), GATE] });
  assert.equal(v.infra, false);
  assert.match(v.detail.find((d) => !d.infra).why, /test\/check failure in step: Run vitest shard/);
});

test('NOT INFRA (fail safe): an unreadable run, or no failed job besides the aggregate gate', () => {
  assert.equal(classifyEjection({ jobs: null }).infra, false);
  assert.equal(classifyEjection({ jobs: [GATE, job('lint', 'success')] }).infra, false);
  assert.equal(classifyEjection({ jobs: [] }).infra, false);
});

// Quality's probes (#5113 p/119#40, #42): a step NAME alone never makes a failure infra, and a
// NETWORK-looking annotation from a TEST step is the test's own failure (vitest reports as annotations).
for (const [what, j] of [
  ['a test step annotation "connect ETIMEDOUT"', job('test-electron-vitest (3)', 'failure', 'Run vitest shard', ['Error: connect ETIMEDOUT 10.0.0.5:443 ❯ src/main/net.test.ts:42'])],
  ['a test step annotation "TypeError: Failed to fetch"', job('test-electron-vitest (1)', 'failure', 'Run vitest shard', ['TypeError: Failed to fetch ❯ src/renderer/api.test.ts:17'])],
  ['an e2e test hitting a crashed server (ECONNREFUSED 127.0.0.1:3000)', job('render-smoke', 'failure', 'Run render smoke', ['Error: connect ECONNREFUSED 127.0.0.1:3000'])],
  ['a check printing "503 Service Unavailable"', job('test-server-prod-config', 'failure', 'Check /health', ['expected 200, got 503 Service Unavailable'])],
  ['DNS in a test step', job('test-python', 'failure', 'Run tests', ['curl: (6) Could not resolve host: pypi.org'])],
  ['a retried ECONNRESET followed by a real ETARGET in the same setup step', job('renderer-tsc', 'failure', 'Install dependencies (retry on transient nuget/network failures — t/2968)', [],
    'npm WARN fetch ECONNRESET registry.npmjs.org, will retry\nnpm http fetch GET 200 https://registry.npmjs.org/a\nnpm ERR! code ETARGET\nnpm ERR! notarget No matching version found for left-pad@9.9.9\n##[error]Process completed with exit code 1.')],
  ['pnpm install with ERR_PNPM_OUTDATED_LOCKFILE (#4968 today)', job('test-electron', 'failure', 'pnpm install --frozen-lockfile', ['Process completed with exit code 1.'], 'ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with package.json')],
  ['a test step named "Run cache invalidation tests"', job('test-electron-vitest (1)', 'failure', 'Run cache invalidation tests', ['AssertionError: expected stale entry to be evicted'])],
  ['a test step named "Run checkout flow e2e"', job('render-smoke', 'failure', 'Run checkout flow e2e', ['locator.click: Timeout 5000ms exceeded'])],
  ['Setup Python with a version that does not exist', job('test-python', 'failure', 'Setup Python 3.15', ['Version 3.15 was not found in the local cache'], 'Error: Version 3.15 was not found in the local cache')],
  ['a setup step whose log was not read', job('test-container', 'failure', 'Install buildx')],
]) {
  test(`NOT INFRA: ${what}`, () => {
    const v = classifyEjection({ jobs: [j, GATE] });
    assert.equal(v.infra, false, JSON.stringify(v.detail));
  });
}

test('NOT INFRA: a guard policy verdict (consult-hold present) is a real block', () => {
  assert.equal(classifyEjection({ jobs: [job('consult-hold-guard', 'failure', 'Refuse merge while a consult-hold label is present',
    ["consult-hold-guard: this PR carries the 'consult-hold' label"])] }).infra, false);
});

test('failingStepContext: only the lines before the first ##[error], retry announcements dropped', () => {
  const log = ['early: ECONNRESET in an unrelated earlier step', ...Array.from({ length: 30 }, (_, i) => `line ${i}`), 'ECONNRESET, retrying in 3s', 'npm ERR! code ETARGET', '##[error]Process completed with exit code 1.', 'Post job cleanup: Temporary failure resolving'].join('\n');
  const ctx = failingStepContext(log);
  assert.doesNotMatch(ctx, /early: ECONNRESET/, 'outside the last lines before the error');
  assert.doesNotMatch(ctx, /retrying in/, 'a retry announcement is not the cause');
  assert.doesNotMatch(ctx, /Post job cleanup/, 'after the error');
  assert.match(ctx, /ETARGET/);
});

test('settledBy: markers decide BEFORE any API call (Quality #5113 items 2-3)', () => {
  const H = 'a'.repeat(40), AT = Date.parse('2026-11-11T16:00:00Z');
  assert.deepEqual(settledBy([], H, AT), {}, 'nothing yet: classify');
  assert.equal(settledBy([{ body: `<!-- infra-rearm-notinfra head=${H} at=${AT} -->\nnot infra` }], H, AT).skip, true, 'notice for THIS ejection: skip, no API calls');
  assert.deepEqual(settledBy([{ body: `<!-- infra-rearm-notinfra head=${H} at=${AT - 3600e3} -->` }], H, AT), {}, 'a notice for an EARLIER ejection: the new one is classified');
  assert.deepEqual(settledBy([{ body: `<!-- infra-rearm-notinfra head=${'b'.repeat(40)} at=${AT} -->` }], H, AT), {}, 'another head');
  const twice = [{ body: `<!-- infra-rearm head=${H} n=1 -->` }, { body: `<!-- infra-rearm head=${H} n=2 -->` }];
  assert.deepEqual(settledBy(twice, H, AT), { action: 'cap' }, 'cap reached: post the CAP notice, no classification');
  assert.equal(settledBy([...twice, { body: `<!-- infra-rearm-cap head=${H} -->` }], H, AT).skip, true, 'CAP already posted: never twice');
  assert.deepEqual(settledBy([{ body: `<!-- infra-rearm head=${H} n=1 -->` }], H, AT), {}, 'one re-arm so far: classify again');
});

test('attempt cap: counted per head from comment markers; another head does not count', () => {
  const H = 'a'.repeat(40), OTHER = 'b'.repeat(40);
  const comments = [{ body: `<!-- infra-rearm head=${H} n=1 -->\nRe-armed` }, { body: `<!-- infra-rearm head=${OTHER} n=2 -->` }, { body: 'hi' }];
  assert.equal(rearmCount(comments, H), 1);
  assert.equal(rearmCount([...comments, { body: `<!-- infra-rearm head=${H} n=2 -->` }], H), MAX_PER_HEAD);
  assert.equal(rearmCount(comments, 'c'.repeat(40)), 0);
});

test('lastEjection: within 24h and not merged/manual; replay sees every earlier ejection of a since-merged PR', () => {
  const now = Date.parse('2026-11-11T18:00:00Z');
  const pr = { timelineItems: { nodes: [
    { __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-11-11T14:21:17Z', reason: 'FAILED_CHECKS' },
    { __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-11-11T18:11:10Z', reason: 'MERGED' },
  ] } };
  assert.equal(lastEjection(pr, now), null, 'the last removal was a merge');
  assert.deepEqual(ejectionsSince(pr, '2026-11-11T12:00:00Z').map((e) => e.reason), ['failed_checks']);
  const old = { timelineItems: { nodes: [{ __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-11-10T10:00:00Z', reason: 'FAILED_CHECKS' }] } };
  assert.equal(lastEjection(old, now), null, 'older than 24h');
  const manual = { timelineItems: { nodes: [{ __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-11-11T17:00:00Z', reason: 'MANUAL' }] } };
  assert.equal(lastEjection(manual, now), null, 'a person pulled it: respect that');
});

test('ejectingRun: the latest completed merge_group run for that PR before the removal (branch suffix is the base SHA)', () => {
  const at = Date.parse('2026-11-11T14:21:17Z');
  const r = (id, n, created, status = 'completed') => ({ id, head_branch: `gh-readonly-queue/main/pr-${n}-${'9'.repeat(40)}`, created_at: created, status });
  const runs = [r(1, 5063, '2026-11-11T13:20:00Z'), r(2, 5063, '2026-11-11T14:00:00Z'), r(3, 5063, '2026-11-11T14:30:00Z'), r(4, 50630, '2026-11-11T14:10:00Z'), r(5, 5063, '2026-11-11T14:15:00Z', 'in_progress')];
  assert.equal(ejectingRun(runs, 5063, at).id, 2);
  assert.equal(ejectingRun(runs, 1, at), null);
});

// ── t/867: classify an ejection from EVERY failed run on the merge-group head; a rate-limited READ defers, never settles ──

const SHA = 'a'.repeat(40);
const mg = (id, workflow, conclusion, n = 5656, created = '2026-11-27T19:55:00Z', sha = SHA) => ({
  id, name: workflow, path: `.github/workflows/${workflow}.yml@refs/heads/gh-readonly-queue/main/pr-${n}-${sha}`,
  head_branch: `gh-readonly-queue/main/pr-${n}-${sha}`, created_at: created, status: 'completed', conclusion, html_url: `https://example.invalid/runs/${id}`,
});
const AT = Date.parse('2026-11-27T19:59:39Z');
/** io over a map: runId -> jobs; annotations/logs from the jobs themselves. A value that is an Error is thrown. */
const ioOf = (byRun) => ({
  jobs: (id) => { const v = byRun[id]; if (v instanceof Error) throw v; if (!v) throw new Error('404'); return structuredClone(v); },
  annotations: (jobId) => { for (const v of Object.values(byRun)) for (const j of Array.isArray(v) ? v : []) if (j.id === jobId) { if (j.annError) throw j.annError; return (j.ann ?? []).map((message) => ({ message })); } return []; },
  log: () => '',
});
const guardJob = (id, name, ann) => ({ id, name, conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run actions/github-script@v9', conclusion: 'failure' }], ann });
const RL = ['t1-approval-guard: RATE-LIMITED, re-run after 20:10Z. GitHub API quota exhausted.'];
const RL2 = ['tier-check: HttpError: API rate limit exceeded for installation ID 12345'];
const evalOn = (runs, byRun, n = 5656) => evaluateEjection({ ciRuns: runs.filter((r) => /\/ci\.yml@/.test(r.path)), headRuns: ejectingRuns(runs, n, AT), io: ioOf(byRun) });

test('t/867 replay of #5656: required guards failed with RATE-LIMITED, no ci.yml merge_group run exists: INFRA, so it is re-armed', () => {
  const runs = [mg(1, 't1-approval-guard', 'failure'), mg(2, 'tier-check', 'failure'), mg(3, 'merge-approval', 'success')];
  const v = evalOn(runs, { 1: [guardJob(11, 'evaluate', RL)], 2: [guardJob(21, 'tier-check', RL2)], 3: [{ id: 31, name: 'compute', conclusion: 'success', steps: [] }] });
  assert.equal(v.kind, 'infra', JSON.stringify(v.verdict));
  assert.deepEqual(v.verdict.detail.map((d) => d.job).sort(), ['evaluate', 'tier-check']);
  assert.equal(ejectingRun(runs.filter((r) => /ci\.yml/.test(r.path)), 5656, AT), null, 'there really is no CI run: the old code said "(not found)"');
});

test('t/867: a real CI test failure still is NOT infra, even next to a rate-limited guard', () => {
  const runs = [mg(1, 'ci', 'failure'), mg(2, 't1-approval-guard', 'failure')];
  const ciFail = { id: 12, name: 'test-node', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }], ann: ['AssertionError: expected 1 to equal 2'] };
  const v = evalOn(runs, { 1: [ciFail, GATE], 2: [guardJob(21, 'evaluate', RL)] });
  assert.equal(v.kind, 'notinfra');
  assert.match(v.verdict.detail.map((d) => d.why).join('|'), /test\/check failure in step: Run tests/);
});

test('t/867: a guard POLICY verdict (not a rate limit) on the head is NOT infra', () => {
  const runs = [mg(1, 'consult-hold-guard', 'failure')];
  const v = evalOn(runs, { 1: [guardJob(11, 'check', ['consult-hold label present: merge blocked'])] });
  assert.equal(v.kind, 'notinfra');
});

test('t/867: an unreadable run (not a rate limit) is NOT infra and settles as before; no run at all is unreadable too', () => {
  const runs = [mg(1, 't1-approval-guard', 'failure')];
  const v = evalOn(runs, { 1: new Error('HTTP 404: Not Found') });
  assert.equal(v.kind, 'notinfra');
  assert.match(v.verdict.reason, /unreadable/);
  const none = evaluateEjection({ ciRuns: [], headRuns: [], io: ioOf({}) });
  assert.equal(none.kind, 'notinfra');
  assert.match(none.verdict.reason, /unreadable/);
});

test('t/867: a READ that is rate-limited defers (not "not infra"), whether the jobs call or an annotation call hit the limit', () => {
  const limited = Object.assign(new Error('gh: API rate limit exceeded for installation (HTTP 403)'), { stderr: '' });
  const runs = [mg(1, 't1-approval-guard', 'failure')];
  const a = evalOn(runs, { 1: limited });
  assert.equal(a.kind, 'deferred');
  assert.equal(a.rateLimited, true);
  const jobWithLimitedAnn = { ...guardJob(11, 'evaluate', []), annError: limited };
  const b = evalOn(runs, { 1: [jobWithLimitedAnn] });
  assert.equal(b.kind, 'deferred', 'the annotation could not be read, so "no infra signature" proves nothing');
  // but an infra verdict that is already proven stands even if another read was limited
  const mix = evalOn([mg(1, 't1-approval-guard', 'failure'), mg(2, 'tier-check', 'failure')], { 1: [guardJob(11, 'evaluate', RL)], 2: limited });
  assert.equal(mix.kind, 'deferred', 'one failed run is unread: the verdict cannot be infra for every failed job');
});

test('t/867: isRateLimitError recognises the messages gh and the guards print, and not an ordinary 404', () => {
  for (const m of ['gh: API rate limit exceeded for installation ID 1 (HTTP 403)', 'RATE-LIMITED, re-run after 20:10Z', 'You have exceeded a secondary rate limit', 'HTTP 429: Too Many Requests', 'abuse detection mechanism']) {
    assert.equal(isRateLimitError(new Error(m)), true, m);
  }
  assert.equal(isRateLimitError(Object.assign(new Error('Command failed'), { stderr: 'gh: API rate limit exceeded' })), true, 'stderr counts');
  for (const m of ['HTTP 404: Not Found', 'HTTP 502', 'ETIMEDOUT']) assert.equal(isRateLimitError(new Error(m)), false, m);
});

test('t/867: ejectingRuns takes every completed run on the LATEST ejecting merge-group head, and no other head or PR', () => {
  const old = 'b'.repeat(40);
  const runs = [mg(1, 'ci', 'failure', 5656, '2026-11-27T19:00:00Z', old), mg(2, 't1-approval-guard', 'failure', 5656, '2026-11-27T19:50:00Z'), mg(3, 'tier-check', 'failure', 5656, '2026-11-27T19:51:00Z'),
    mg(4, 'tier-check', 'failure', 56560, '2026-11-27T19:52:00Z'), mg(5, 'merge-approval', 'failure', 5656, '2026-11-27T20:30:00Z'), { ...mg(6, 'ci', null), status: 'in_progress' }];
  assert.deepEqual(ejectingRuns(runs, 5656, AT).map((r) => r.id).sort(), [2, 3, 6], 'an in-progress run on the head is included (its failed jobs are readable)');
  assert.deepEqual(ejectingRuns(runs, 1, AT), []);
});

test('t/867: the sweep wiring lists merge_group runs of ALL workflows, reads every failed run on the head, and defers on a rate-limited read', () => {
  const src = fs.readFileSync(new URL('./infra-rearm-sweep.mjs', import.meta.url), 'utf8');
  assert.match(src, /actions\/runs\?event=merge_group/);
  assert.doesNotMatch(src, /actions\/workflows\/ci\.yml\/runs/);
  assert.match(src, /ejectingRuns\(runs, n, ej\.at\)/);
  assert.match(src, /could not read: rate-limited, retry after/);
  assert.match(src, /infra-rearm-ratelimited/);
  // the deferred notice must NOT carry the settling NOT-INFRA marker (the next sweep has to retry)
  const deferred = src.slice(src.indexOf("ev.kind === 'deferred'"), src.indexOf('const done = rearmCount'));
  assert.doesNotMatch(deferred, /infra-rearm-notinfra/);
});

test('t/867 real shape of #5656 (runs 46059831630/46059831748): guards report EJECTED (a consequence), CodeQL carries the rate-limit cause: INFRA', () => {
  const EJ = ['get-merge-group-prs: EJECTED -- PR #5656 at merge_group head 0cea0dbd5: mergeQueue entries for main is EMPTY, so this batch\'s entry was removed from the queue. Exit 3 (non-success, not a pass); the sweep must not re-queue it.'];
  const codeql = { id: 41, name: 'CodeQL Analysis', conclusion: 'failure', steps: [{ name: 'Perform CodeQL Analysis', conclusion: 'failure' }], ann: ['Failed to gather information for telemetry: API rate limit exceeded for installation. If you reach out to GitHub Support'] };
  const runs = [mg(1, 'ci', 'failure'), mg(2, 'codeql', 'failure'), mg(3, 'merge-approval-group-relay', 'success')];
  const v = evalOn(runs, { 1: [guardJob(11, 't1-approval-guard', EJ), guardJob(12, 'consult-hold-guard', EJ), guardJob(13, 'joint-gv-guard', EJ), GATE], 2: [codeql], 3: [] });
  assert.equal(v.kind, 'infra', JSON.stringify(v.verdict));
  assert.deepEqual(v.verdict.detail.map((d) => d.job), ['CodeQL Analysis'], 'the EJECTED guards are consequences, not causes');
  // the same guards with NO other failed job: nothing explains the ejection, so NOT infra
  const alone = evalOn([mg(1, 'ci', 'failure')], { 1: [guardJob(11, 't1-approval-guard', EJ), GATE] });
  assert.equal(alone.kind, 'notinfra');
  assert.match(alone.verdict.reason, /only ejection-consequence failures/);
  // and a real test failure beside them is still a real failure
  const real = { id: 42, name: 'test-node', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }], ann: ['AssertionError: boom'] };
  assert.equal(evalOn([mg(1, 'ci', 'failure')], { 1: [real, guardJob(11, 't1-approval-guard', EJ), GATE] }).kind, 'notinfra');
});

test('t/867 timing of the real #5656 case: CodeQL had failed on the rate limit but ci.yml was still IN PROGRESS when the sweep ran', () => {
  const codeql = { id: 41, name: 'CodeQL Analysis', conclusion: 'failure', steps: [{ name: 'Perform CodeQL Analysis', conclusion: 'failure' }], ann: ['Failed to gather information for telemetry: API rate limit exceeded for installation.'] };
  const inProgress = (id, workflow) => ({ ...mg(id, workflow, null), status: 'in_progress', conclusion: null });
  // ci.yml still running, its jobs so far all fine or running: the completed CodeQL failure explains the ejection
  const running = [{ id: 51, name: 'lint', conclusion: 'success', steps: [] }, { id: 52, name: 'test-node', conclusion: null, steps: [] }];
  const a = evalOn([mg(2, 'codeql', 'failure'), inProgress(1, 'ci')], { 1: running, 2: [codeql] });
  assert.equal(a.kind, 'infra', JSON.stringify(a.verdict));
  // ci.yml still running but a job in it ALREADY failed for real: not infra
  const realFail = [{ id: 53, name: 'test-node', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }], ann: ['AssertionError: boom'] }];
  assert.equal(evalOn([mg(2, 'codeql', 'failure'), inProgress(1, 'ci')], { 1: realFail, 2: [codeql] }).kind, 'notinfra');
  // nothing failed anywhere yet and nothing explains the ejection: not infra
  assert.equal(evalOn([inProgress(1, 'ci')], { 1: running }).kind, 'notinfra');
});

test('t/882: RATE_LIMITED_RE is the one definition PLATFORM_RE is built from, and the re-run sweep imports it', () => {
  assert.ok(PLATFORM_RE.source.startsWith(RATE_LIMITED_RE.source), 'PLATFORM_RE starts with the shared source');
  for (const m of ['t1-approval-guard: RATE-LIMITED, re-run after 12:42Z', 'HttpError: API rate limit exceeded for installation', 'You have exceeded a secondary rate limit', 'abuse detection mechanism', 'INFRA rate-limit: quota exhausted']) {
    assert.equal(RATE_LIMITED_RE.test(m), true, m);
    assert.equal(PLATFORM_RE.test(m), true, m);
  }
  // runner loss is platform infra but NOT a rate limit
  assert.equal(PLATFORM_RE.test('The hosted runner encountered an error'), true);
  assert.equal(RATE_LIMITED_RE.test('The hosted runner encountered an error'), false);
  const sweep = fs.readFileSync(new URL('./rate-limited-rerun-sweep.mjs', import.meta.url), 'utf8');
  assert.match(sweep, /import \{ RATE_LIMITED_RE \} from '\.\/infra-rearm-sweep\.mjs';/);
  assert.doesNotMatch(sweep, /rate limit \(already/i, 'the sweep does not carry its own copy of the pattern');
});

// ── t/905: an ejection with NO merge_group run for the entry (checks never reported) is infra, re-armed once per head ──
// Real shape of #5619 (read 2026-11-30 ~23:58Z): added 22:12:50Z, removed 23:13:49Z checks_timed_out, re-added 23:26:57Z, merged 23:39:00Z.
// merge_group runs 22:14:53Z..23:27:13Z: other PRs' entries only until 23:27:11Z, when pr-5619-d9b4687a... (the second entry) got its first run.
const H5619 = '222336cdee2eb30adfc6bfaa8f5f8245c3c85922';
const PR5619 = { number: 5619, headRefOid: H5619, timelineItems: { nodes: [
  { __typename: 'AddedToMergeQueueEvent', createdAt: '2026-11-30T22:12:50Z' },
  { __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-11-30T23:13:49Z', reason: 'CHECKS_TIMED_OUT' },
  { __typename: 'AddedToMergeQueueEvent', createdAt: '2026-11-30T23:26:57Z' },
  { __typename: 'RemovedFromMergeQueueEvent', createdAt: '2026-11-30T23:39:00Z', reason: 'MERGED' },
] } };
const AT5619 = Date.parse('2026-11-30T23:13:49Z');
const RUNS5619 = [
  mg(1, 'ci', 'success', 5690, '2026-11-30T22:14:53Z', '7481603c54550468a9d80e077fbc2282d39bb2ac'),
  mg(2, 'codeql', 'failure', 5669, '2026-11-30T22:38:23Z', '1215d0ad6267d66c63cbd7a2f964af31791f1b85'),
  mg(3, 'ci', 'success', 5690, '2026-11-30T23:13:54Z', '593e7df87d104954b4a57ca67a300b6016f6065b'),
  mg(4, 'ci', 'success', 5619, '2026-11-30T23:27:11Z', 'd9b4687ac936593b486061f3a6673169fd37d851'),
];

test('t/905 reproduction of #5619: the t/867 classification alone says "not infra: no failed job"; the run list shows no run for the entry', () => {
  const headRuns = ejectingRuns(RUNS5619, 5619, AT5619);
  assert.deepEqual(headRuns, [], 'the only pr-5619 run is the second entry, after the removal');
  const ev = evaluateEjection({ ciRuns: RUNS5619.filter((r) => /\/ci\.yml@/.test(r.path)), headRuns, io: ioOf({}) });
  assert.equal(ev.kind, 'notinfra');
  assert.match(ev.verdict.reason, /no failed job in the merge_group run/, 'the 23:14:14Z comment on #5619');
  assert.equal(addedBefore(PR5619, AT5619), Date.parse('2026-11-30T22:12:50Z'), 'the add of THIS entry, not the later re-add');
  assert.equal(noChecksReported({ runs: RUNS5619, n: 5619, addedAt: addedBefore(PR5619, AT5619), at: AT5619, runsComplete: true, listedFrom: Date.parse('2026-11-30T16:00:00Z') }), true);
});

test('t/905 no-checks: re-armed once per head, the second such ejection escalates (comment, no re-arm), then settles; another head starts over', () => {
  const rearmed = { body: `<!-- infra-rearm head=${H5619} n=1 -->\n<!-- infra-rearm-nochecks head=${H5619} -->\n**Re-armed ...**` };
  const capped = { body: `<!-- infra-rearm-nochecks-cap head=${H5619} -->\n**Not re-armed again (t/905)**` };
  assert.equal(noChecksAction([], H5619), 'rearm');
  assert.equal(noChecksAction([rearmed], H5619), 'escalate');
  assert.equal(noChecksAction([rearmed, capped], H5619), 'skip');
  assert.equal(noChecksAction([rearmed, capped], 'b'.repeat(40)), 'rearm', 'a new head is a new episode');
  assert.equal(rearmCount([rearmed], H5619), 1, 'the no-checks re-arm counts toward the t/387 per-head cap too');
  // an ordinary infra re-arm (no nochecks marker) does not use up the no-checks re-arm
  assert.equal(noChecksAction([{ body: `<!-- infra-rearm head=${H5619} n=1 -->` }], H5619), 'rearm');
});

test('t/905 no-checks is claimed only when CERTAIN: a run for the entry, a cut-off or late-starting run list, or an unknown add -> false', () => {
  const base = { runs: RUNS5619, n: 5619, addedAt: Date.parse('2026-11-30T22:12:50Z'), at: AT5619, runsComplete: true, listedFrom: Date.parse('2026-11-30T16:00:00Z') };
  assert.equal(noChecksReported(base), true);
  assert.equal(noChecksReported({ ...base, runsComplete: false }), false, 'the 5-page cap cut the list: a missing run proves nothing');
  assert.equal(noChecksReported({ ...base, addedAt: null }), false, 'no AddedToMergeQueueEvent in the timeline');
  assert.equal(noChecksReported({ ...base, listedFrom: Date.parse('2026-11-30T23:00:00Z') }), false, 'the run list starts after the add');
  assert.equal(noChecksReported({ ...base, runs: null }), false);
  const withRun = [...RUNS5619, mg(9, 'codeql', 'cancelled', 5619, '2026-11-30T22:20:00Z', 'e'.repeat(40))];
  assert.equal(noChecksReported({ ...base, runs: withRun }), false, 'any run (any workflow, any status) for the entry -> the t/867 classification decides');
});

test('t/905: a real red required job is still NOT infra (the no-checks rule does not apply when the entry has a run)', () => {
  const runs = [mg(11, 'ci', 'failure', 5656, '2026-11-27T19:55:00Z')];
  const jobs = { 11: [{ id: 111, name: 'test', conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run tests', conclusion: 'failure' }], ann: ['1 test failed'] }] };
  assert.equal(noChecksReported({ runs, n: 5656, addedAt: Date.parse('2026-11-27T19:00:00Z'), at: AT, runsComplete: true }), false);
  const v = evalOn(runs, jobs);
  assert.equal(v.kind, 'notinfra');
  assert.match(v.verdict.reason, /a real failure/);
});

test('t/905 wiring: the timeline query reads the add events; the run list records whether it was complete; the no-checks branch runs before the t/867 classification and after the rate-limit early return', () => {
  const src = fs.readFileSync(new URL('./infra-rearm-sweep.mjs', import.meta.url), 'utf8');
  assert.match(src, /\.\.\. on AddedToMergeQueueEvent\{createdAt\}/);
  assert.match(src, /if \(b\.workflow_runs\.length < 100\) \{ runsComplete = true; break; \}/);
  const main = src.slice(src.indexOf('async function main()'));
  const rl = main.indexOf('could not read the merge_group runs: rate-limited');
  const nc = main.indexOf('noChecksReported({ runs, n, addedAt: addedBefore(pr, ej.at)');
  const ev = main.indexOf('const ev = evaluateEjection(');
  assert.ok(rl > 0 && nc > rl && ev > nc, `order: rate-limit return ${rl} < no-checks ${nc} < classification ${ev}`);
  const branch = main.slice(nc, ev);
  assert.match(branch, /infra-rearm-nochecks-cap head=/);
  assert.ok(branch.includes('<!-- infra-rearm head=${head} n=${prior + 1} -->'), 'the no-checks re-arm carries the t/387 counting marker');
  assert.ok(branch.includes('<!-- infra-rearm-nochecks head=${head} -->'), 'and the once-per-head no-checks marker');
});
