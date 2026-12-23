// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1206: consult-hold-rerun.yml re-runs failed review-event consult-hold-guard runs when the hold label is removed.
// Run: node --test operations/devops/consult-hold-rerun.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectRerunRuns, selectSweepRuns } from './consult-hold-rerun.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const wf = read(path.join(root, '.github', 'workflows', 'consult-hold-rerun.yml'));
const mjs = read(path.join(here, 'consult-hold-rerun.mjs'));
const guard = read(path.join(root, '.github', 'workflows', 'consult-hold-guard.yml'));

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const run = (o) => ({ id: 1, event: 'pull_request_review', head_sha: SHA, status: 'completed', conclusion: 'failure', ...o });

function block(text, indent, name = 'select-reruns') {
  const m = text.match(new RegExp(`^ *// BEGIN ${name}\\n([\\s\\S]*?)^ *// END ${name}$`, 'm'));
  assert.ok(m, `${name} block present`);
  return m[1].split('\n').map((l) => l.slice(indent)).join('\n');
}
function stepScript(n = 0) {
  const all = [...wf.matchAll(/script: \|\n((?: {12}.*\n|\n)+)/g)];
  assert.equal(all.length, 3, 'three github-script steps');
  const m = all[n];
  return m[1].split('\n').map((l) => l.slice(12)).join('\n');
}
async function runStep({ label = 'consult-hold', base = 'main', sha = SHA, runs = [], listThrows = false, rerunThrowsFor = [] }) {
  const calls = { listed: [], rerun: [] };
  const infos = [];
  const warnings = [];
  const github = { rest: { actions: {
    listWorkflowRuns: async (a) => { calls.listed.push(a); if (listThrows) throw new Error('boom'); return { data: { workflow_runs: runs } }; },
    reRunWorkflowFailedJobs: async (a) => { if (rerunThrowsFor.includes(a.run_id)) throw new Error('nope'); calls.rerun.push(a.run_id); return {}; },
  } } };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { label: { name: label }, pull_request: { number: 7, base: { ref: base }, head: { sha } } } };
  const core = { info: (m) => infos.push(m), warning: (m) => warnings.push(m) };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', stepScript())(github, context, core);
  return { calls, infos, warnings };
}

test('selection: only failed, completed pull_request_review runs of this head', () => {
  const runs = [
    run({ id: 1 }),
    run({ id: 2, event: 'pull_request' }),
    run({ id: 3, head_sha: OTHER }),
    run({ id: 4, conclusion: 'success' }),
    run({ id: 5, status: 'in_progress', conclusion: null }),
    run({ id: 6, conclusion: 'cancelled' }),
    run({ id: 7 }),
  ];
  assert.deepEqual(selectRerunRuns(runs, SHA), [1, 7]);
  assert.deepEqual(selectRerunRuns([], SHA), []);
  assert.deepEqual(selectRerunRuns(undefined, SHA), []);
});

test('selection is bounded to the first 30 runs', () => {
  const runs = Array.from({ length: 40 }, (_, i) => run({ id: i + 1 }));
  assert.equal(selectRerunRuns(runs, SHA).length, 30);
});

test('the copy of selectRerunRuns inside the workflow is identical to the tested module', () => {
  assert.equal(block(wf, 12).trim(), block(mjs, 0).trim());
});

test('the real step script: re-runs only the failed review-event runs of that head, and logs one line', async () => {
  const runs = [run({ id: 11 }), run({ id: 12, conclusion: 'success' }), run({ id: 13, head_sha: OTHER }), run({ id: 14, event: 'pull_request' })];
  const r = await runStep({ runs });
  assert.deepEqual(r.calls.rerun, [11]);
  assert.equal(r.calls.listed.length, 1);
  assert.equal(r.calls.listed[0].workflow_id, 'consult-hold-guard.yml');
  assert.equal(r.calls.listed[0].head_sha, SHA);
  assert.equal(r.calls.listed[0].event, 'pull_request_review');
  assert.equal(r.calls.listed[0].per_page, 30);
  assert.deepEqual(r.infos, [`t/1206 rerun: pr=7 sha=${SHA} rerun=11 reason=label removed; failed review-event runs re-run`]);
  assert.deepEqual(r.warnings, []);
});

test('the real step script: another label does nothing, with no API call', async () => {
  const r = await runStep({ label: 'no-auto-enqueue', runs: [run({ id: 11 })] });
  assert.deepEqual(r.calls.rerun, []);
  assert.equal(r.calls.listed.length, 0);
  assert.match(r.infos[0], /^t\/1206 rerun: pr=7 sha=a{40} rerun=none reason=label "no-auto-enqueue" is not consult-hold$/);
});

test('the real step script: nothing when no run failed, and nothing when the base is not main', async () => {
  const none = await runStep({ runs: [run({ id: 12, conclusion: 'success' })] });
  assert.deepEqual(none.calls.rerun, []);
  assert.match(none.infos[0], /rerun=none reason=no failed pull_request_review run/);
  const notMain = await runStep({ base: 'feature', runs: [run({ id: 11 })] });
  assert.equal(notMain.calls.listed.length, 0);
  assert.match(notMain.infos[0], /rerun=none reason=PR base is not main/);
  const noSha = await runStep({ sha: 'abc' });
  assert.equal(noSha.calls.listed.length, 0);
});

test('the real step script: a failed list or a failed re-run is a warning, never a throw', async () => {
  const l = await runStep({ listThrows: true });
  assert.equal(l.warnings.length, 1);
  assert.match(l.infos[0], /rerun=none reason=list failed/);
  const r = await runStep({ runs: [run({ id: 11 }), run({ id: 12 })], rerunThrowsFor: [11] });
  assert.deepEqual(r.calls.rerun, [12]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.infos[0], /rerun=12 /);
});

test('security pins: pull_request_target unlabeled only, exactly actions: write + pull-requests: read, no checkout, no secrets, nothing interpolated, continue-on-error', () => {
  const code = wf.replace(/^ *#.*$/gm, '');
  assert.match(wf, /\non:\n {2}pull_request_target:\n {4}types: \[unlabeled\]\n/);
  assert.match(wf, /\npermissions:\n {2}actions: write\n {2}pull-requests: read\n\njobs:/);
  assert.doesNotMatch(code, /\n {4}permissions:|\n {6}permissions:/, 'no job-level permission change');
  assert.doesNotMatch(code, /actions\/checkout|secrets\.|\n {2}pull_request:|workflow_dispatch/);
  assert.match(wf, /\n {2}schedule:\n {4}- cron: '[^']+'\n/, 'the t/2921#19 recovery schedule is present and bounded');
  assert.doesNotMatch(code, /\$\{\{/, 'no expression anywhere outside comments, so nothing is interpolated into the script');
  assert.match(wf, /continue-on-error: true\n {8}uses: actions\/github-script@[0-9a-f]{40}/);
});

test('the guard still reads the LIVE labels (a re-run reuses the original payload): PR number only from the payload, labels from the REST read', () => {
  assert.match(guard, /PR_NUMBER="\$\{\{ github\.event\.pull_request\.number \}\}"/);
  assert.match(guard, /guard_read_pr consult-hold-guard "\$REPO" "\$PR_NUMBER" "a hold"/);
  assert.match(guard, /gh api -i "repos\/\$\{repo\}\/pulls\/\$\{pr\}"/);
  assert.match(guard, /HAS_HOLD=\$\(echo "\$PR_JSON" \| jq -r '\[\.labels\[\]\.name\] \| contains\(\["consult-hold"\]\) \| tostring'\)/);
  assert.doesNotMatch(guard, /github\.event\.pull_request\.labels/, 'the guard must never read labels from the event payload');
});

// ---- t/1206#9: the sweep (workflow_run on consult-hold-guard completed) ----
const guardRun = (o) => ({ id: 1, event: 'pull_request', head_sha: SHA, status: 'completed', conclusion: 'failure', ...o });
async function runSweep({ trigger = {}, pr = {}, runs = [], getThrows = false, listThrows = false, rerunThrowsFor = [] }) {
  const calls = { listed: [], rerun: [], got: [] };
  const infos = [];
  const warnings = [];
  const github = { rest: {
    pulls: { get: async (a) => { calls.got.push(a); if (getThrows) throw new Error('boom'); return { data: { base: { ref: 'main' }, head: { sha: SHA }, ...pr } }; } },
    actions: {
      listWorkflowRuns: async (a) => { calls.listed.push(a); if (listThrows) throw new Error('boom'); return { data: { workflow_runs: runs } }; },
      reRunWorkflowFailedJobs: async (a) => { if (rerunThrowsFor.includes(a.run_id)) throw new Error('nope'); calls.rerun.push(a.run_id); return {}; },
    },
  } };
  const workflow_run = { id: 900, name: 'consult-hold-guard', event: 'pull_request_review', conclusion: 'success', head_sha: SHA, pull_requests: [{ number: 7 }], ...trigger };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: { workflow_run } };
  const core = { info: (m) => infos.push(m), warning: (m) => warnings.push(m) };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', stepScript(1))(github, context, core);
  return { calls, infos, warnings };
}

test('sweep selection: failed completed runs of EITHER guard event for this head only', () => {
  const runs = [
    guardRun({ id: 1 }), guardRun({ id: 2, event: 'pull_request_review' }), guardRun({ id: 3, event: 'push' }),
    guardRun({ id: 4, head_sha: OTHER }), guardRun({ id: 5, conclusion: 'success' }), guardRun({ id: 6, status: 'in_progress', conclusion: null }),
  ];
  assert.deepEqual(selectSweepRuns(runs, SHA), [1, 2]);
  assert.deepEqual(selectSweepRuns(undefined, SHA), []);
  assert.equal(selectSweepRuns(Array.from({ length: 40 }, (_, i) => guardRun({ id: i + 1 })), SHA).length, 30);
});

test('the sweep copy inside the workflow is identical to the tested module', () => {
  assert.equal(block(wf, 12, 'select-sweep').trim(), block(mjs, 0, 'select-sweep').trim());
});

test('sweep, the real step script: a passing review-event run re-runs the failed runs of that head (both events), not itself', async () => {
  const runs = [guardRun({ id: 11 }), guardRun({ id: 12, event: 'pull_request_review' }), guardRun({ id: 13, conclusion: 'success' }), guardRun({ id: 14, head_sha: OTHER }), guardRun({ id: 900, event: 'pull_request_review' })];
  const r = await runSweep({ runs });
  assert.deepEqual(r.calls.rerun, [11, 12]);
  assert.equal(r.calls.listed[0].workflow_id, 'consult-hold-guard.yml');
  assert.equal(r.calls.listed[0].head_sha, SHA);
  assert.equal(r.calls.listed[0].per_page, 30);
  assert.deepEqual(r.infos, [`t/1206 rerun: pr=7 sha=${SHA} rerun=11,12 reason=review-event run passed; failed guard runs of this head re-run`]);
  assert.deepEqual(r.warnings, []);
});

test('sweep, the real step script: only a SUCCESSFUL review-event run OF THE GUARD triggers it (a tier-check run, a pull_request run, or a failed review run cannot retrigger)', async () => {
  const runs = [guardRun({ id: 11 })];
  for (const trigger of [{ name: 'tier-check' }, { name: 'tier-check', event: 'pull_request_review', conclusion: 'success' }, { event: 'pull_request' }, { event: 'pull_request', conclusion: 'failure' }, { event: 'pull_request_review', conclusion: 'failure' }, { event: 'pull_request_review', conclusion: 'cancelled' }, { event: 'push' }]) {
    const r = await runSweep({ trigger, runs });
    assert.deepEqual(r.calls.rerun, [], JSON.stringify(trigger));
    assert.equal(r.calls.listed.length + r.calls.got.length, 0, 'no API call');
    assert.match(r.infos[0], /rerun=none reason=trigger (run event|run conclusion|workflow)/);
  }
});

test('sweep, the real step script: nothing for a non-main base, a moved head, no linked PR, a bad sha, or no failed run', async () => {
  const runs = [guardRun({ id: 11 })];
  const notMain = await runSweep({ pr: { base: { ref: 'feature' } }, runs });
  assert.deepEqual(notMain.calls.rerun, []);
  assert.match(notMain.infos[0], /PR base is not main/);
  const moved = await runSweep({ pr: { head: { sha: OTHER } }, runs });
  assert.deepEqual(moved.calls.rerun, []);
  assert.match(moved.infos[0], /head moved on/);
  const noPr = await runSweep({ trigger: { pull_requests: [] }, runs });
  assert.equal(noPr.calls.got.length, 0);
  assert.match(noPr.infos[0], /no pull request linked/);
  const badSha = await runSweep({ trigger: { head_sha: 'abc' }, runs });
  assert.equal(badSha.calls.got.length, 0);
  const none = await runSweep({ runs: [guardRun({ id: 12, conclusion: 'success' })] });
  assert.deepEqual(none.calls.rerun, []);
  assert.match(none.infos[0], /rerun=none reason=no failed consult-hold-guard run/);
});

test('sweep, the real step script: a failed read or re-run is a warning, never a throw', async () => {
  const g = await runSweep({ getThrows: true });
  assert.equal(g.warnings.length, 1);
  assert.match(g.infos[0], /reason=read failed/);
  const l = await runSweep({ listThrows: true });
  assert.equal(l.warnings.length, 1);
  const r = await runSweep({ runs: [guardRun({ id: 11 }), guardRun({ id: 12 })], rerunThrowsFor: [11] });
  assert.deepEqual(r.calls.rerun, [12]);
  assert.equal(r.warnings.length, 1);
});

test('sweep security pins: workflow_run on consult-hold-guard completed, each step gated by its own event, permissions unchanged', () => {
  assert.match(wf, /wr\.name !== 'consult-hold-guard'/, 'the sweep acts only on the guard identity (t/2921#14, Security)');
  assert.match(wf, /\n {2}workflow_run:\n {4}workflows: \[consult-hold-guard, tier-check\]\n {4}types: \[completed\]\n/);
  assert.match(wf, /if: github\.event_name == 'pull_request_target'\n {8}continue-on-error: true/);
  assert.match(wf, /if: github\.event_name == 'workflow_run'\n {8}continue-on-error: true/);
  assert.match(wf, /\npermissions:\n {2}actions: write\n {2}pull-requests: read\n\njobs:/);
});

// ---- t/2921, t/2946: the third step (stale failed guard runs once the hold label is gone; triggers from tier-check identity only, t/2921#16) ----
// The payload is deliberately useless for PR RESOLUTION (a relay or comment run of tier-check: main's sha, no linked PR): the
// step must not read the PR from it. The one payload field it does read is the trigger identity (wr.name === 'tier-check').
const MAIN = 'c'.repeat(40);
const RELAY = { id: 900, name: 'tier-check', event: 'workflow_run', conclusion: 'success', head_sha: MAIN, head_branch: 'main', pull_requests: [] };
const openPr = (o = {}) => ({ number: 7, base: { ref: 'main' }, head: { sha: SHA }, labels: [], ...o });
async function runStale({ runs = [], prs = [openPr()], payload = RELAY, eventName = 'workflow_run', listThrows = false, prsThrow = false, rerunThrowsFor = [], rlRemaining = 5000, rlLimit = 5000, rlThrows = false, rlMalformed = false }) {
  const calls = { listed: [], prs: [], rerun: [] };
  const infos = [];
  const warnings = [];
  let rlProbeCount = 0;
  const github = { rest: {
    rateLimit: { get: async () => { if (rlThrows) throw new Error('boom'); if (rlMalformed) return { data: { resources: {} } }; const rem = Array.isArray(rlRemaining) ? rlRemaining[Math.min(++rlProbeCount - 1, rlRemaining.length - 1)] : rlRemaining; return { data: { resources: { core: { remaining: rem, limit: rlLimit, used: 0, reset: 0 } } } }; } },
    pulls: { list: async (a) => { calls.prs.push(a); if (prsThrow) throw new Error('boom'); return { data: prs }; } },
    actions: {
      listWorkflowRuns: async (a) => { calls.listed.push(a); if (listThrows) throw new Error('boom'); return { data: { workflow_runs: a.head_sha ? runs.filter((r) => (r.head_sha || '') === a.head_sha) : runs } }; },
      reRunWorkflowFailedJobs: async (a) => { if (rerunThrowsFor.includes(a.run_id)) throw new Error('nope'); calls.rerun.push(a.run_id); return {}; },
    },
  } };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: eventName === 'schedule' ? {} : { workflow_run: payload }, eventName };
  const core = { info: (m) => infos.push(m), warning: (m) => warnings.push(m) };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', stepScript(2))(github, context, core);
  return { calls, infos, warnings };
}

test('t/2921: the copy of selectStaleHoldRuns inside the workflow is identical to the tested module', () => {
  assert.equal(block(wf, 12, 'select-stale-hold').trim(), block(mjs, 0, 'select-stale-hold').trim());
});

test('t/2921: a relay-run payload (main sha, no PR) still repairs the PR whose hold is gone', async () => {
  const r = await runStale({ runs: [guardRun({ id: 11 }), guardRun({ id: 12, event: 'pull_request_review' })] });
  assert.deepEqual(r.calls.rerun, [11, 12]);
  assert.equal(r.calls.listed[0].workflow_id, 'consult-hold-guard.yml');
  assert.equal(r.calls.listed[0].status, 'failure');
  assert.equal(r.calls.listed[0].head_sha, SHA, 'the list is narrowed by the open PR head resolved from repo state, never by the payload');
  assert.ok(r.calls.listed.every((a) => /^[0-9a-f]{40}$/.test(a.head_sha || '')), 'every failed-run list is per-head: there is no repo-wide window to fall off');
  assert.equal(r.calls.prs[0].state, 'open');
  assert.deepEqual(r.warnings, []);
});

test('t/2921#16: the repair triggers from ONE workflow (tier-check); a guard-name or nameless payload skips with no API call', async () => {
  const runs = [guardRun({ id: 11 })];
  const guardPayload = { id: 5, name: 'consult-hold-guard', event: 'pull_request', conclusion: 'failure', head_sha: OTHER, pull_requests: [{ number: 99 }] };
  // NOTE: an explicitly-undefined payload would hit runStale's default (RELAY), so the nameless case is the {} payload:
  // context.payload.workflow_run = {} gives wr.name === undefined, the same fail-closed skip path.
  for (const payload of [guardPayload, {}]) {
    const r = await runStale({ runs, payload });
    assert.deepEqual(r.calls.rerun, [], JSON.stringify(payload) || '(undefined)');
    assert.equal(r.calls.listed.length + r.calls.prs.length, 0, 'no API call for a non-tier-check trigger');
    assert.match(r.infos[0], /trigger workflow .* is not tier-check; nothing re-run/);
  }
  assert.deepEqual((await runStale({ runs })).calls.rerun, [11], 'the tier-check trigger repairs, resolved from repo state');
});

test('t/2921#16: the rate-limit guard skips the scan with a WARN under the floor and proceeds over it; a failed read never blocks', async () => {
  const runs = [guardRun({ id: 11 })];
  const low = await runStale({ runs, rlRemaining: 50, rlLimit: 1000 });
  assert.deepEqual(low.calls.rerun, []);
  assert.equal(low.calls.listed.length + low.calls.prs.length, 0, 'no scan when the token is nearly exhausted');
  assert.equal(low.warnings.length, 1);
  assert.match(low.warnings[0], /remaining=50 of 1000 is under the 200 floor; skipping this scan/);
  const high = await runStale({ runs, rlRemaining: 200, rlLimit: 1000 });
  assert.deepEqual(high.calls.rerun, [11]);
  assert.equal(high.warnings.length, 0);
  const threw = await runStale({ runs, rlThrows: true });
  assert.deepEqual(threw.calls.rerun, [11], 'a failed rate-limit read is a WARN, never a block');
  assert.equal(threw.warnings.length, 1);
  assert.match(threw.warnings[0], /could not read GET \/rate_limit/);
});

test('t/2921: a failed run is matched to its PR by head sha; a run of a head that moved on, or of no open PR, is left alone', async () => {
  const runs = [guardRun({ id: 11 }), guardRun({ id: 12, head_sha: OTHER })];
  assert.deepEqual((await runStale({ runs })).calls.rerun, [11]);
  assert.deepEqual((await runStale({ runs, prs: [openPr({ head: { sha: MAIN } })] })).calls.rerun, []);
  assert.deepEqual((await runStale({ runs, prs: [] })).calls.rerun, []);
  assert.deepEqual((await runStale({ runs, prs: [openPr(), openPr({ number: 8, head: { sha: OTHER } })] })).calls.rerun, [11, 12]);
});

test('t/2921: the hold label still on (first, or added again) means no re-run; another label does not hold', async () => {
  const runs = [guardRun({ id: 11 })];
  assert.deepEqual((await runStale({ runs, prs: [openPr({ labels: [{ name: 'consult-hold' }] })] })).calls.rerun, []);
  assert.deepEqual((await runStale({ runs, prs: [openPr({ labels: [{ name: 'no-auto-enqueue' }] })] })).calls.rerun, [11]);
});

test('t/2921: only completed failures, on a PR into main', async () => {
  const runs = [guardRun({ id: 11, conclusion: 'success' }), guardRun({ id: 12, status: 'in_progress', conclusion: null }), guardRun({ id: 13, conclusion: 'cancelled' })];
  assert.deepEqual((await runStale({ runs })).calls.rerun, []);
  assert.deepEqual((await runStale({ runs: [guardRun({ id: 11 })], prs: [openPr({ base: { ref: 'feature' } })] })).calls.rerun, []);
});

test('t/2921: the attempt bound ends the chain, and an exhausted head is surfaced', async () => {
  for (const [attempt, expected] of [[1, [11]], [2, [11]], [3, []], [9, []]]) {
    const r = await runStale({ runs: [guardRun({ id: 11, run_attempt: attempt })] });
    assert.deepEqual(r.calls.rerun, expected, `attempt ${attempt}`);
    assert.equal(r.warnings.filter((w) => /only exhausted guard runs/.test(w)).length, expected.length ? 0 : 1, `attempt ${attempt}`);
  }
});

test('t/2921#14: a failure beyond any first page is still repaired, and a capped open-PR walk warns explicitly', async () => {
  // 1,543 failed guard runs repo-wide would defeat a first-page window; the step never lists repo-wide, it resolves per head.
  const runs = Array.from({ length: 40 }, (_, i) => guardRun({ id: 100 + i, head_sha: i === 0 ? SHA : 'd'.repeat(40) }));
  const r = await runStale({ runs, prs: [openPr()] });
  assert.deepEqual(r.calls.rerun, [100], 'the open PR is repaired no matter how many failed runs sit repo-wide');
  assert.ok(r.calls.listed.every((a) => a.head_sha === SHA), 'every failed-run list is per-head');
  const capped = await runStale({ runs: [], prs: Array.from({ length: 100 }, (_, i) => openPr({ number: i + 1 })) });
  assert.equal(capped.warnings.filter((w) => /capped at 1000/.test(w)).length, 1, 'a capped open-PR walk is an explicit warning');
});

test('t/2921: a guard that keeps failing is re-run a bounded number of times (no loop)', async () => {
  const run1 = guardRun({ id: 11, run_attempt: 1 });
  let reruns = 0;
  for (let i = 0; i < 10; i += 1) {
    const r = await runStale({ runs: [run1] });
    if (!r.calls.rerun.length) break;
    reruns += 1;
    run1.run_attempt += 1; // the re-run completes, fails again, and triggers this workflow again
  }
  assert.equal(reruns, 2);
});

test('t/2921: a failed list, PR list or re-run is a warning, never a throw, and the other runs still go', async () => {
  const runs = [guardRun({ id: 11 }), guardRun({ id: 12 })];
  for (const arm of [{ listThrows: true }, { prsThrow: true }]) {
    const r = await runStale({ runs, ...arm });
    assert.deepEqual(r.calls.rerun, [], JSON.stringify(arm));
    assert.equal(r.warnings.length, 1, JSON.stringify(arm));
  }
  const r = await runStale({ runs, rerunThrowsFor: [11] });
  assert.deepEqual(r.calls.rerun, [12]);
  assert.equal(r.warnings.length, 1);
});

test('t/2921 security pins: the third step is gated on workflow_run, cannot fail the job, and reads nothing to identify a PR from the payload', () => {
  const step = wf.slice(wf.indexOf('Re-run stale guard runs after the hold label is gone'));
  assert.match(step, /if: github\.event_name == 'workflow_run' \|\| github\.event_name == 'schedule'\n {8}continue-on-error: true/);
  assert.doesNotMatch(stepScript(2), /workflow_run[^\n]*(head_sha|pull_requests)/);
});

test('t/2921#16: the repair job is separate, serialized by a concurrency group that queues instead of cancelling', () => {
  assert.match(wf, /\n  rerun:\n {4}if: github\.event_name != 'schedule'[^\n]*\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}steps:\n/);
  assert.match(wf, /\n  repair-stale-hold:\n/);
  assert.match(wf, /\n {4}if: github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_run' && github\.event\.workflow_run\.name == 'tier-check'\)\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}concurrency:\n {6}group: consult-hold-stale-repair\n {6}cancel-in-progress: false\n {4}steps:\n/);
  assert.doesNotMatch(wf, /cancel-in-progress: true/, 'the repair group queues, it never cancels: the t/1206 steps must survive a burst');
});

test('t/2921#19: the nightly schedule is the recovery path and runs the same bounded scan with no tier-check payload', async () => {
  const r = await runStale({ eventName: 'schedule', runs: [guardRun({ id: 11 })] });
  assert.deepEqual(r.calls.rerun, [11]);
  assert.ok(r.infos.some((m) => /event=schedule/.test(m)), 'the summary line names the trigger');
});

test('t/2921#19: the scan is bounded in wall-clock; unprocessed heads are an explicit WARN', async () => {
  const realNow = Date.now;
  let fake = 0;
  Date.now = () => { fake += 60000; return fake; };
  try {
    const r = await runStale({ runs: [], prs: Array.from({ length: 30 }, (_, i) => openPr({ number: i + 1 })) });
    assert.equal(r.calls.listed.length, 3, 'only the first 3 PRs are scanned before the deadline');
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /scan stopped early \(the 4-minute scan deadline\); 3 of 30 open PRs processed; unprocessed heads:/);
  } finally {
    Date.now = realNow;
  }
});

test('t/2921#19: a rate-limit read that goes bad mid-scan stops the scan with an explicit WARN', async () => {
  const r = await runStale({ runs: [], prs: Array.from({ length: 30 }, (_, i) => openPr({ number: i + 1 })), rlRemaining: [5000, 50], rlLimit: 1000 });
  assert.equal(r.calls.listed.length, 25, 'the re-probe at PR 25 stops the scan');
  assert.equal(r.warnings.length, 1, 'one warning carries the stop reason and the unprocessed heads');
  assert.match(r.warnings[0], /GITHUB_TOKEN core remaining=50 of 1000 is under the 200 floor mid-scan/);
  assert.match(r.warnings[0], /unprocessed heads:/);
});

test('t/2921#19: an unknown rate-limit response is a WARN, never a silent proceed', async () => {
  const r = await runStale({ runs: [guardRun({ id: 11 })], rlMalformed: true });
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /unknown rate-limit response/);
  assert.deepEqual(r.calls.rerun, [11], 'the scan still runs, bounded');
});
