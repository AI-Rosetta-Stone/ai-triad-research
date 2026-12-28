// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1206: consult-hold-rerun.yml re-runs failed review-event consult-hold-guard runs when the hold label is removed.
// Run: node --test operations/devops/consult-hold-rerun.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { selectRerunRuns, selectSweepRuns, selectStaleHoldRuns, selectHeldGreenRuns } from './consult-hold-rerun.mjs';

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
  assert.equal(all.length, 5, 'five github-script steps');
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
  assert.match(wf, /const nameOk = wr\.name === 'consult-hold-guard';/, 'the sweep acts only on the guard identity (t/2921#14, Security t/2921#31)');
  assert.match(wf, /const SWEEP_PATH = '\.github\/workflows\/consult-hold-guard\.yml';/, 'the sweep also pins the trigger path when present (t/2921#31)');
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
const shaAt = (i) => (i + 1).toString(16).padStart(4, '0') + '0'.repeat(36); // distinct 40-hex heads for fixture arrays
async function runStale({ runs = [], prs = [openPr()], payload = RELAY, eventName = 'workflow_run', listThrows = false, prsThrow = false, rerunThrowsFor = [], rerunAborts = false, abortSignals = false, runNumber, rlRemaining = 5000, rlLimit = 5000, rlThrows = false, rlMalformed = false }) {
  const calls = { listed: [], prs: [], rerun: [], rerunAttempts: 0, rerunAttemptedIds: [], probes: 0 };
  const infos = [];
  const warnings = [];
  const github = { rest: {
    rateLimit: { get: async () => { calls.probes += 1; if (rlThrows) throw new Error('boom'); if (rlMalformed) return { data: { resources: {} } }; return { data: { resources: { core: { remaining: rlRemaining, limit: rlLimit, used: 0, reset: 0 } } } }; } },
    // t/3067: the stub paginates faithfully — it slices per page the way GitHub does, so a walk that stops
    // mid-pagination is exercised the way production would see it.
    pulls: { list: async (a) => { calls.prs.push(a); if (prsThrow) throw new Error('boom'); const per = a.per_page || 100; const page = a.page || 1; return { data: prs.slice((page - 1) * per, page * per) }; } },
    actions: {
      listWorkflowRuns: async (a) => { calls.listed.push(a); if (listThrows) throw new Error('boom'); return { data: { workflow_runs: a.head_sha ? runs.filter((r) => (r.head_sha || '') === a.head_sha) : runs } }; },
      reRunWorkflowFailedJobs: async (a) => { calls.rerunAttempts += 1; calls.rerunAttemptedIds.push(a.run_id); if (rerunThrowsFor.includes(a.run_id)) throw new Error('nope'); if (rerunAborts && a.request && a.request.signal) { await new Promise((resolve) => { if (a.request.signal.aborted) resolve(); else a.request.signal.addEventListener('abort', () => resolve(), { once: true }); }); const e = new Error('The operation was aborted.'); e.name = 'AbortError'; throw e; } calls.rerun.push(a.run_id); return {}; },
    },
  } };
  const context = { repo: { owner: 'o', repo: 'r' }, payload: eventName === 'schedule' ? {} : { workflow_run: payload }, eventName, runNumber };
  const core = { info: (m) => infos.push(m), warning: (m) => warnings.push(m) };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  // t/3067 (#36.2): the abort stub now mimics the real AbortSignal.timeout — a live signal that aborts when the timeout
  // elapses — instead of starting already aborted. The re-run stub (rerunAborts) then waits for the signal's abort before
  // throwing, as a request that never answers would, so the UNKNOWN path is exercised the way production hits it.
  const realTimeout = globalThis.AbortSignal.timeout;
  if (abortSignals) globalThis.AbortSignal.timeout = (ms) => { const ac = new AbortController(); setTimeout(() => ac.abort(), Math.min(ms, 25)); return ac.signal; };
  try {
    await new AsyncFunction('github', 'context', 'core', stepScript(2))(github, context, core);
  } finally {
    globalThis.AbortSignal.timeout = realTimeout;
  }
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

test('t/2921#28.2: ONE rate probe per scan; the scan proceeds when remaining >= floor + 80 and skips one below', async () => {
  // floor = max(100, 0.2 * cap) = 200 at the observed 1,000/h cap; the scan needs remaining >= 280.
  const ok = await runStale({ runs: [guardRun({ id: 11 })] });
  assert.deepEqual(ok.calls.rerun, [11]);
  assert.equal(ok.calls.probes, 1, 'ONE probe per scan, never re-probed mid-scan');
  assert.equal(ok.warnings.length, 0);

  const edge = await runStale({ runs: [guardRun({ id: 11 })], rlRemaining: 280, rlLimit: 1000 });
  assert.deepEqual(edge.calls.rerun, [11], 'exactly floor + budget proceeds');
  const low = await runStale({ runs: [guardRun({ id: 11 })], rlRemaining: 279, rlLimit: 1000 });
  assert.deepEqual(low.calls.rerun, [], 'one below the floor + budget skips');
  assert.deepEqual(low.calls.listed.length + low.calls.prs.length, 0, 'no scan requests at all');
  assert.equal(low.calls.probes, 1);
  assert.equal(low.warnings.length, 1);
  assert.match(low.warnings[0], /remaining=279 of 1000 is under the 200 floor \+ 80-request budget; skipping this scan/);

  // A 5,000/h cap raises the floor to 1,000: 1,079 skips, 1,080 proceeds.
  const bigLow = await runStale({ runs: [guardRun({ id: 11 })], rlRemaining: 1079, rlLimit: 5000 });
  assert.deepEqual(bigLow.calls.rerun, []);
  assert.match(bigLow.warnings[0], /under the 1000 floor \+ 80-request budget/);
  const bigOk = await runStale({ runs: [guardRun({ id: 11 })], rlRemaining: 1080, rlLimit: 5000 });
  assert.deepEqual(bigOk.calls.rerun, [11]);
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
  // t/3067: the stub now paginates faithfully, so the walk needs more than one full page set (≥10 pages = 1000 PRs)
  // to hit the cap and warn about it.
  const capped = await runStale({ runs: [], prs: Array.from({ length: 1000 }, (_, i) => openPr({ number: i + 1 })) });
  // Two warnings name the cap: the walk's own truncation warning (pre-existing, fires whenever the walk
  // hits the page cap) and the stop summary's truncNote (t/2921#28.5: the early-stop WARN names the cap).
  assert.equal(capped.warnings.filter((w) => /capped at 1000/.test(w)).length, 2, 'a capped open-PR walk is an explicit warning');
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
  assert.match(wf, /\n {4}if: github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_run' && github\.event\.workflow_run\.name == 'tier-check' && \(github\.event\.workflow_run\.path == null \|\| github\.event\.workflow_run\.path == '\.github\/workflows\/tier-check\.yml'\)\)\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}concurrency:\n {6}group: consult-hold-stale-repair\n {6}cancel-in-progress: false\n {4}steps:\n/);
  assert.doesNotMatch(wf, /cancel-in-progress: true/, 'the repair group queues, it never cancels: the t/1206 steps must survive a burst');
});

test('t/2921#19: the nightly schedule is the recovery path and runs the same bounded scan with no tier-check payload', async () => {
  const r = await runStale({ eventName: 'schedule', runs: [guardRun({ id: 11 })] });
  assert.deepEqual(r.calls.rerun, [11]);
  assert.ok(r.infos.some((m) => /event=schedule/.test(m)), 'the summary line names the trigger');
});

test('t/2921#28.4: the 3.5-minute deadline is the first thing checked; the scan stops with an explicit WARN', async () => {
  const realNow = Date.now;
  let fake = 0;
  Date.now = () => { fake += 60000; return fake; };
  try {
    const r = await runStale({ runs: [], prs: Array.from({ length: 30 }, (_, i) => openPr({ number: i + 1 })) });
    assert.equal(r.calls.listed.length, 1, 'the deadline stops the scan after the first head (fake clock: +60s per Date.now)');
    assert.equal(r.calls.rerun.length, 0, 'no re-run POST fires once the deadline has passed');
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /scan stopped early \(the 3\.5-minute scan deadline\); 1 of 30 open PRs processed; unprocessed heads:/);
  } finally {
    Date.now = realNow;
  }
});

test('t/2921#28.2: the rate probe happens exactly once per scan, never mid-scan', async () => {
  const prs = Array.from({ length: 30 }, (_, i) => openPr({ number: 100 + i, head: { sha: shaAt(i) } }));
  const runs = prs.map((pr, i) => guardRun({ id: 500 + i, head_sha: pr.head.sha, run_attempt: 1 }));
  const r = await runStale({ prs, runs, runNumber: 1 });
  assert.equal(r.calls.probes, 1, 'ONE probe at the start, not one per 25 PRs');
  assert.equal(r.calls.listed.length, 30, 'every head reached: 1 page + 30 lists + 30 POSTs = 61 chargeable, under the 80 budget');
  assert.equal(r.calls.rerun.length, 30);
});

test('t/2921#28.1: a burst of 25 heads with 6 stale runs each stops at exactly 80 chargeable requests, 5 re-runs per head', async () => {
  const shas = Array.from({ length: 25 }, (_, i) => shaAt(i));
  const prs = Array.from({ length: 25 }, (_, i) => openPr({ number: 100 + i, head: { sha: shas[i] } }));
  const runs = [];
  let id = 1000;
  for (const sha of shas) for (let a = 1; a <= 6; a += 1) runs.push(guardRun({ id: id++, head_sha: sha, run_attempt: 1 }));
  const headOf = new Map(runs.map((r) => [r.id, r.head_sha]));
  const r = await runStale({ prs, runs, runNumber: 1 });
  assert.equal(r.calls.probes, 1);
  assert.equal(r.calls.listed.length, 14, '13 heads fully processed + the 14th listed before the budget stopped the scan');
  assert.equal(r.calls.rerun.length, 65, '13 heads x 5 re-runs (the per-head cap), never more');
  assert.equal(r.calls.rerunAttempts, 65, 'every POST attempted exactly once');
  assert.equal(r.warnings.filter((w) => /scan stopped early \(the 80-request call budget\); 13 of 25 open PRs processed; unprocessed heads:/.test(w)).length, 1);
  const perHead = new Map();
  for (const runId of r.calls.rerun) perHead.set(headOf.get(runId), (perHead.get(headOf.get(runId)) || 0) + 1);
  assert.equal(perHead.size, 13, 'exactly 13 heads got re-runs');
  for (const n of perHead.values()) assert.equal(n, 5, 'the per-head cap of 5 held');
  assert.deepEqual([...perHead.keys()], shas.slice(1, 14), 'rotation order: runNumber 1 starts at PR 101');
});

test('t/2921#30.7: qualifying PRs are sorted by number and rotated by context.runNumber', async () => {
  const shas = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(40)];
  const prs = [openPr({ number: 104, head: { sha: shas[3] } }), openPr({ number: 101, head: { sha: shas[0] } }), openPr({ number: 103, head: { sha: shas[2] } }), openPr({ number: 102, head: { sha: shas[1] } })];
  const runs = prs.map((pr, i) => guardRun({ id: 900 + i, head_sha: pr.head.sha, run_attempt: 1 }));
  const orderFor = async (rn) => (await runStale({ prs, runs, runNumber: rn })).calls.listed.map((a) => a.head_sha);
  assert.deepEqual(await orderFor(1), [shas[1], shas[2], shas[3], shas[0]], 'start = 1 % 4');
  assert.deepEqual(await orderFor(3), [shas[3], shas[0], shas[1], shas[2]], 'start = 3 % 4');
  assert.deepEqual(await orderFor(4), [shas[0], shas[1], shas[2], shas[3]], 'start = 0');
  assert.deepEqual(await orderFor(5), [shas[1], shas[2], shas[3], shas[0]], '5 % 4 = 1: non-consecutive run numbers rotate the same as consecutive ones');
});

test('t/2921#30.7: rotation over successive run numbers reaches every head even when each scan is budget-capped', async () => {
  const n = 25;
  const shas = Array.from({ length: n }, (_, i) => shaAt(i));
  const prs = Array.from({ length: n }, (_, i) => openPr({ number: 100 + i, head: { sha: shas[i] } }));
  const runs = [];
  let id = 1000;
  for (const sha of shas) for (let a = 1; a <= 6; a += 1) runs.push(guardRun({ id: id++, head_sha: sha, run_attempt: 1 }));
  const reached = new Set();
  for (const rn of [1, 4, 7, 10, 13, 16, 19, 22, 25, 28]) {
    const r = await runStale({ prs, runs, runNumber: rn });
    r.calls.listed.forEach((a) => reached.add(a.head_sha));
  }
  assert.equal(reached.size, n, 'step-3 rotation over 25 heads (gcd(3,25)=1) reaches all of them across successive scans');
});

test('t/2921#28.3: an unreadable or unknown rate-limit response skips the scan with a WARN (fail-closed)', async () => {
  const threw = await runStale({ runs: [guardRun({ id: 11 })], rlThrows: true });
  assert.deepEqual(threw.calls.rerun, []);
  assert.deepEqual(threw.calls.listed.length + threw.calls.prs.length, 0, 'fail-closed: no scan requests');
  assert.equal(threw.warnings.length, 1);
  assert.match(threw.warnings[0], /could not read GET \/rate_limit/);
  assert.match(threw.warnings[0], /skipping this scan \(fail-closed/);

  const malformed = await runStale({ runs: [guardRun({ id: 11 })], rlMalformed: true });
  assert.deepEqual(malformed.calls.rerun, []);
  assert.deepEqual(malformed.calls.listed.length + malformed.calls.prs.length, 0);
  assert.equal(malformed.warnings.length, 1);
  assert.match(malformed.warnings[0], /unknown rate-limit response; skipping this scan \(fail-closed/);
});

test('t/2921#30.8: a timed-out re-run POST is UNKNOWN — counted once, warned, never repeated in-scan', async () => {
  const prs = [openPr({ number: 101, head: { sha: shaAt(0) } }), openPr({ number: 102, head: { sha: shaAt(1) } }), openPr({ number: 103, head: { sha: shaAt(2) } })];
  const runs = prs.map((pr, i) => guardRun({ id: 900 + i, head_sha: pr.head.sha, run_attempt: 1 }));
  const r = await runStale({ prs, runs, runNumber: 1, abortSignals: true, rerunAborts: true });
  assert.equal(r.calls.rerun.length, 0, 'nothing is confirmed when every POST times out');
  assert.equal(r.calls.rerunAttempts, 3, 'each POST was attempted exactly once — never repeated in this scan');
  assert.equal(r.calls.listed.length, 3, 'the scan still walked every head');
  assert.equal(r.warnings.filter((w) => /timed out after 15000 ms; outcome UNKNOWN/.test(w)).length, 3);
});

test('t/2921#30.7: at most maxRerunsPerHead runs are re-run per head per scan (default 5)', () => {
  const runs = Array.from({ length: 8 }, (_, i) => ({ id: 200 + i, head_sha: SHA, status: 'completed', conclusion: 'failure', run_attempt: 1 }));
  const sel = selectStaleHoldRuns(runs, [openPr()], 2);
  assert.equal(sel.rerun.length, 5, 'the per-head cap holds even when 8 stale runs exist');
  assert.equal(sel.exhausted.length, 0, 'stale runs remain, so the head is not exhausted');
});

// t/3067 (DevOps Lead t/2921#43, Security t/2921#39, SO t/2921#37): the five follow-up fixes to the scan.
test('t/3067: scan-wide dedup — two open PRs on one head share the 5-per-head cap and never double-POST a run', async () => {
  const prs = [openPr({ number: 101, head: { sha: SHA } }), openPr({ number: 102, head: { sha: SHA } })];
  const runs = Array.from({ length: 8 }, (_, i) => guardRun({ id: 900 + i, head_sha: SHA, run_attempt: 1 }));
  const r = await runStale({ prs, runs, runNumber: 1 });
  assert.equal(r.calls.rerun.length, 5, 'the per-head cap holds across PRs sharing the head: 5, never 10');
  assert.equal(r.calls.rerunAttempts, 5, 'no run id is POSTed twice in one scan');
  assert.equal(new Set(r.calls.rerun).size, 5, 'no duplicate run ids');
});

test('t/3067: the #40 case — two PRs on one commit with a first POST that times out: 5 attempts, never 10', async () => {
  const prs = [openPr({ number: 101, head: { sha: SHA } }), openPr({ number: 102, head: { sha: SHA } })];
  const runs = Array.from({ length: 8 }, (_, i) => guardRun({ id: 900 + i, head_sha: SHA, run_attempt: 1 }));
  const r = await runStale({ prs, runs, runNumber: 1, abortSignals: true, rerunAborts: true });
  assert.equal(r.calls.rerunAttempts, 5, 'timed-out POSTs are not repeated across the two PRs on the shared head');
  assert.equal(r.calls.rerun.length, 0, 'nothing is confirmed when every POST times out');
  assert.equal(r.warnings.filter((w) => /timed out after 15000 ms; outcome UNKNOWN/.test(w)).length, 5, 'five UNKNOWNs, not ten');
});

// t/3067#7 (TL t/3067#7.2, DevOps Lead t/3067#6.2): the per-head cap of five HIDES the run-id check when a head has
// five or more eligible runs — the first PR spends the whole cap, so the second cannot POST even with `seen` removed.
// With ONE eligible run the cap never binds: only the scan-wide `seen` set keeps the second PR from re-POSTing the same
// run id after the first POST's outcome is UNKNOWN. This test pins `seen` itself, not the cap.
test('t/3067#7: one stale run on two PRs sharing a head is attempted exactly once — pins `seen`, not the cap', async () => {
  const prs = [openPr({ number: 101, head: { sha: SHA } }), openPr({ number: 102, head: { sha: SHA } })];
  const runs = [guardRun({ id: 901, head_sha: SHA, run_attempt: 1 })];
  const r = await runStale({ prs, runs, runNumber: 1, abortSignals: true, rerunAborts: true });
  assert.deepEqual(r.calls.rerunAttemptedIds, [901], 'the exact run id is attempted exactly once across the two PRs');
  assert.equal(r.calls.rerunAttempts, 1, 'a timed-out POST is not repeated in this scan');
  assert.equal(r.calls.rerun.length, 0, 'nothing is confirmed when the only POST times out');
  assert.equal(r.warnings.filter((w) => /timed out after 15000 ms; outcome UNKNOWN/.test(w)).length, 1, 'one UNKNOWN, not two');
});

test('t/3067: the deadline stops the open-PR walk mid-pagination and the WARN says the PR list is incomplete (#36.1)', async () => {
  const realNow = Date.now;
  let fake = 0;
  Date.now = () => { fake += 60000; return fake; };
  try {
    // 250 open PRs = 3 pages of 100; the fake clock (+60s per Date.now) runs the deadline out inside the walk.
    const prs = Array.from({ length: 250 }, (_, i) => openPr({ number: 100 + i, head: { sha: shaAt(i) } }));
    const r = await runStale({ prs, runs: [] });
    assert.equal(r.calls.prs.length, 2, 'the walk fetched two pages before the deadline stopped it');
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /scan stopped early \(the 3\.5-minute scan deadline\); 0 of 200 open PRs processed; unprocessed heads:/);
    assert.match(r.warnings[0], /the open PR list is incomplete \(the walk stopped at page 3 of 10\)/);
  } finally {
    Date.now = realNow;
  }
});

test('t/3067: the deadline stops the scan before the first re-run POST (#36.2)', async () => {
  const realNow = Date.now;
  let fake = 0;
  Date.now = () => { fake += 60000; return fake; };
  try {
    const r = await runStale({ runs: [guardRun({ id: 11 })], prs: [openPr()], runNumber: 1 });
    assert.equal(r.calls.listed.length, 1, 'the head was listed');
    assert.equal(r.calls.rerunAttempts, 0, 'the POST was never attempted once the deadline had passed');
    assert.match(r.warnings[0], /scan stopped early \(the 3\.5-minute scan deadline\); 0 of 1 open PRs processed/);
  } finally {
    Date.now = realNow;
  }
});

test('t/3067: the exhausted-head warning wording is pinned (SO t/2921#37)', async () => {
  const r = await runStale({ runs: [guardRun({ id: 11, run_attempt: 3 })], prs: [openPr()] });
  assert.deepEqual(r.calls.rerun, []);
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0], `t/2921: head ${SHA} has only exhausted guard runs (run_attempt > 2); a failed guard run on an unheld head can be a legitimate red (a T2 PR awaiting Second Opinion clearance fails closed), so this is informational — a human should look`);
});

// ---- t/2632: a passed guard run on a HELD pull request is re-run, so an automatically added hold turns the guard red ----
const green = (o) => run({ conclusion: 'success', ...o });
const held = (o = {}) => openPr({ labels: [{ name: 'consult-hold' }], ...o });
const GUARD_RUN = { id: 50, name: 'consult-hold-guard', path: '.github/workflows/consult-hold-guard.yml', event: 'pull_request', status: 'completed', conclusion: 'success', head_sha: SHA, pull_requests: [{ number: 7 }], run_attempt: 1 };
// step 3 is the guard-triggered job, step 4 the walk
async function runHeld(step, { payload = RELAY, eventName = 'workflow_run', prs = [held()], runs = [green()], pr = held(), rerunThrows = false, listThrows = false, rl = { remaining: 5000, limit: 5000 } }) {
  const calls = { probes: 0, prs: 0, got: [], listed: [], rerun: [], unsignalled: 0 };
  const infos = []; const warnings = [];
  const signalled = (a) => { if (!(a.request && a.request.signal)) calls.unsignalled += 1; };
  const github = { rest: {
    rateLimit: { get: async (a) => { calls.probes += 1; signalled(a); return { data: { resources: rl ? { core: rl } : {} } }; } },
    pulls: { list: async (a) => { calls.prs += 1; signalled(a); if (listThrows) throw new Error('boom'); return { data: prs.slice((a.page - 1) * 100, a.page * 100) }; }, get: async (a) => { calls.got.push(a.pull_number); signalled(a); return { data: pr }; } },
    actions: {
      listWorkflowRuns: async (a) => { calls.listed.push(a); signalled(a); return { data: { workflow_runs: runs.map((r) => ({ ...r, head_sha: r.head_sha === SHA ? a.head_sha : r.head_sha })) } }; },
      reRunWorkflow: async (a) => { signalled(a); if (rerunThrows) throw new Error('nope'); calls.rerun.push(a.run_id); },
    },
  } };
  const context = { repo: { owner: 'o', repo: 'r' }, eventName, payload: eventName === 'schedule' ? {} : { workflow_run: payload } };
  const core = { info: (m) => infos.push(m), warning: (m) => warnings.push(m) };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', stepScript(step))(github, context, core);
  return { calls, infos, warnings: warnings.join('\n') };
}
const walk = (o = {}) => runHeld(4, o);
const onGuard = (o = {}) => runHeld(3, { payload: GUARD_RUN, ...o });

test('t/2632: the copy of selectHeldGreenRuns inside the workflow is identical to the tested module', () => {
  assert.equal(block(wf, 12, 'select-held-green'), block(mjs, 0, 'select-held-green'));
});

test('t/2632: only completed successful guard runs of this head; past the attempt bound they are reported, not re-run', () => {
  const runs = [green({ id: 1 }), green({ id: 2, event: 'pull_request' }), run({ id: 3 }), green({ id: 4, head_sha: OTHER }), green({ id: 5, status: 'in_progress' }), green({ id: 6, event: 'push' }), green({ id: 7, run_attempt: 6 })];
  assert.deepEqual(selectHeldGreenRuns(runs, SHA), { rerun: [1, 2], exhausted: [7] });
});

test('t/2632 walk: after a tier-check run, and nightly, a held PR with a passed guard has it re-run; others are left alone', async () => {
  for (const eventName of ['workflow_run', 'schedule']) {
    const r = await walk({ eventName, prs: [held(), openPr({ number: 8, head: { sha: OTHER } })] });
    assert.deepEqual(r.calls.rerun, [1]);
    assert.equal(r.calls.listed.length, 1);
    assert.equal(r.calls.listed[0].status, 'success');
    assert.equal(r.calls.probes, 1, 'one rate probe');
    assert.equal(r.calls.unsignalled, 0, 'every request carries a timeout signal');
    assert.equal(r.warnings, '');
  }
  assert.deepEqual((await walk({ prs: [openPr()] })).calls.rerun, []);
  assert.deepEqual((await walk({ prs: [held({ base: { ref: 'epic/x' } })] })).calls.rerun, []);
  assert.deepEqual((await walk({ runs: [run()] })).calls.rerun, [], 'a failed guard on a held PR is already red');
});

test('t/2632 walk: too little quota, or an unreadable rate response, skips it with a WARN and no further call', async () => {
  assert.deepEqual((await walk({ rl: { remaining: 280, limit: 1000 } })).calls.rerun, [1], 'floor 200 + budget 80 is enough');
  for (const rl of [{ remaining: 279, limit: 1000 }, null]) {
    const r = await walk({ rl });
    assert.deepEqual([r.calls.prs, r.calls.rerun.length], [0, 0]);
    assert.match(r.warnings, /walk skipped/);
  }
});

test('t/2632 walk: nothing is dropped silently (attempt bound, per-head cap, request budget)', async () => {
  const past = await walk({ runs: [green({ id: 9, run_attempt: 6 })] });
  assert.deepEqual(past.calls.rerun, []);
  assert.match(past.warnings, /pr=7 .*9 are past the attempt limit/);
  const many = await walk({ runs: [1, 2, 3, 4, 5, 6, 7].map((id) => green({ id })) });
  assert.deepEqual(many.calls.rerun, [1, 2, 3, 4, 5]);
  assert.match(many.warnings, /6,7 left for the next walk/);
  const prs = Array.from({ length: 90 }, (_, i) => held({ number: i + 1, head: { sha: shaAt(i) } }));
  const flood = await walk({ prs, runs: [] });
  assert.equal(flood.calls.prs + flood.calls.listed.length + flood.calls.rerun.length, 80);
  assert.match(flood.warnings, /held PRs not checked: 80,.*,90/);
});

test('t/2632 guard run: one that passes after the label was added is re-run by itself', async () => {
  const r = await onGuard();
  assert.deepEqual(r.calls.rerun, [50]);
  assert.deepEqual(r.calls.got, [7]);
  assert.deepEqual([r.calls.prs, r.calls.unsignalled], [0, 0]);
});

test('t/2632 guard run: nothing for an unheld PR, a moved head, a failed run, no linked PR or another path; past the bound it WARNs', async () => {
  for (const o of [{ pr: openPr() }, { pr: held({ head: { sha: OTHER } }) }, { payload: { ...GUARD_RUN, conclusion: 'failure' } }, { payload: { ...GUARD_RUN, pull_requests: [] } }, { payload: { ...GUARD_RUN, path: '.github/workflows/other.yml' } }]) {
    assert.deepEqual((await onGuard(o)).calls.rerun, [], JSON.stringify(o));
  }
  const past = await onGuard({ payload: { ...GUARD_RUN, run_attempt: 6 } });
  assert.deepEqual(past.calls.rerun, []);
  assert.match(past.warnings, /pr=7 .*NOT re-run/);
});

test('t/2632: another trigger workflow makes no API call, and a failed read or re-run is a warning, never a throw', async () => {
  const other = await walk({ payload: { ...RELAY, name: 'something-else' } });
  assert.equal(other.calls.unsignalled, 0);
  assert.match((await walk({ rerunThrows: true })).warnings, /could not re-run run 1/);
  assert.match((await walk({ listThrows: true })).warnings, /may stay green/);
  assert.match((await onGuard({ rerunThrows: true })).warnings, /may stay green/);
});

test('t/2632: both jobs cannot fail the run; only the walk is in a concurrency group, and it queues', () => {
  assert.match(wf, /\n {2}red-held-guard:\n {4}if: github\.event_name == 'workflow_run' && github\.event\.workflow_run\.name == 'consult-hold-guard' && github\.event\.workflow_run\.conclusion == 'success'\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}steps:\n/);
  assert.match(wf, /\n {2}red-held-walk:\n {4}if: >-\n {6}github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_run' && github\.event\.workflow_run\.name == 'tier-check' &&\n[^\n]*\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: 5\n {4}concurrency:\n {6}group: consult-hold-held-walk\n {6}cancel-in-progress: false\n {4}steps:\n/);
  assert.equal(wf.slice(wf.indexOf('\n  red-held-guard:')).match(/continue-on-error: true\n {8}uses: actions\/github-script@[0-9a-f]{40}/g).length, 2);
});
