// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1927 rule 1 (TL p/9#1610, Security t/1927#2): a required-check failure that is MAIN's own is told once to the DevOps Lead, not once per PR.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decideActions, failureBelongsToMain, mainRedNeed, mainRedKeyOf, ledgerProblem, TEMPLATES, COLLABORATORS, applyValve, recordResults,
} from './pr-doctor-decide.mjs';
import { mainRunOf, failedJobsOf, summaryLine, run, parseArgs } from './pr-doctor-sweep.mjs';

const NOW = Date.parse('2026-12-12T08:00:00Z');
const MAIN_SHA = 'a'.repeat(40);
const FIRST_SHA = 'b'.repeat(40);
const MAIN = (over = {}) => ({
  ok: true, conclusion: 'failure', url: 'https://github.com/o/r/actions/runs/200', headSha: MAIN_SHA,
  failedJobs: ['test-electron-vitest (3)', 'ci-gate'], firstRed: { url: 'https://github.com/o/r/actions/runs/150', headSha: FIRST_SHA }, ...over,
});
const EMPTY = () => ({ version: 1, keys: {}, episodes: {}, days: {} });

/** A required-check-failed item whose failed ci.yml run is run 900+n. */
function item(n, { failedJobs = ['test-electron-vitest (3)'], head = `${String(n).padStart(2, '0')}`.repeat(20), labels = [], headRef = `feat/t${n}-x`, body = 'Tier: T1' } = {}) {
  return {
    ok: true, number: n, failedJobs,
    blocker: { class: 'required-check-failed', detail: { context: 'ci-gate', conclusion: 'failure', runId: 900 + n } },
    facts: { isDraft: false, labels, body, runs: [{ id: 900 + n, path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'failure' }] },
    meta: { headSha: head, headRef },
    owner: { to: `owner-${n}`, why: 't' }, infra: { [900 + n]: false },
  };
}

test('failureBelongsToMain: only a RED main and a non-empty SUBSET of its failed jobs; every doubt is false (fails open to noise, never to silence)', () => {
  assert.equal(failureBelongsToMain(MAIN(), ['test-electron-vitest (3)']), true);
  assert.equal(failureBelongsToMain(MAIN(), ['test-electron-vitest (3)', 'ci-gate']), true, 'a subset can be all of them');
  assert.equal(failureBelongsToMain(MAIN(), ['test-electron-vitest (4)']), false, 'a PR job main did not fail');
  assert.equal(failureBelongsToMain(MAIN(), ['test-electron-vitest (3)', 'lint']), false, 'one job main did not fail voids the whole claim');
  assert.equal(failureBelongsToMain(MAIN(), []), false, 'no job names for the PR');
  assert.equal(failureBelongsToMain(MAIN(), undefined), false);
  assert.equal(failureBelongsToMain(MAIN({ conclusion: 'success' }), ['ci-gate']), false, 'main green');
  assert.equal(failureBelongsToMain(MAIN({ conclusion: 'none' }), ['ci-gate']), false, 'no completed run');
  assert.equal(failureBelongsToMain({ ok: false, reason: 'HTTP 502' }, ['ci-gate']), false, 'a failed read');
  assert.equal(failureBelongsToMain(null, ['ci-gate']), false);
  assert.equal(failureBelongsToMain(MAIN({ failedJobs: [] }), ['ci-gate']), false, 'red main with no job names read');
});

test('decideActions: PRs failing main\'s jobs are NOT pinged one by one; ONE ping to the DevOps Lead, key main-red@<sha>, names the run, the jobs, the FIRST red run and the PRs', () => {
  const r = decideActions([item(1), item(2), item(3, { failedJobs: ['test-electron-vitest (3)', 'ci-gate'] })], EMPTY(), NOW, { actClasses: new Set(), dryRun: false, main: MAIN() });
  assert.equal(r.actions.length, 1);
  const a = r.actions[0];
  assert.equal(a.pr, null); assert.equal(a.to, COLLABORATORS['DevOps Lead']); assert.equal(a.template, 'ping-main-red'); assert.equal(a.key, `main-red@${'a'.repeat(9)}`); assert.equal(a.action, 'ping');
  const text = TEMPLATES['ping-main-red'](a);
  assert.match(text, /^PR doctor \(automated, t\/1927\): main is red: https:\/\/github\.com\/o\/r\/actions\/runs\/200 \(head aaaaaaa\), failing: test-electron-vitest \(3\), ci-gate\./);
  assert.ok(text.includes('First red run of this streak: https://github.com/o/r/actions/runs/150 (head bbbbbbb)'), text);
  assert.ok(text.includes('3 open PR(s)') && text.includes('#1 #2 #3'), text);
  assert.equal(r.skipped.filter((s) => /main's/.test(s.reason)).length, 3);
});

test('decideActions: the first red run is not repeated when it IS the newest run; no ping when no PR was held back', () => {
  const n = mainRedNeed(MAIN({ firstRed: { url: MAIN().url, headSha: MAIN_SHA } }), [4]);
  assert.ok(!n.includes('First red run'), n);
  assert.deepEqual(decideActions([], EMPTY(), NOW, { main: MAIN() }).actions, []);
  const green = decideActions([item(1)], EMPTY(), NOW, { main: MAIN() }).actions;
  assert.equal(green.length, 1);
  const none = decideActions([item(5, { failedJobs: ['other-job'] })], EMPTY(), NOW, { main: MAIN() });
  assert.ok(!none.actions.some((a) => a.template === 'ping-main-red'), 'a PR whose job main did not fail is pinged on its own, with no main-red ping');
  assert.deepEqual(none.actions.map((a) => [a.template, a.to]), [['ping-owner', 'owner-5']]);
});

test('decideActions: main green, an unread main, no main facts, a PR job main did not fail: the PR is pinged per PR as before', () => {
  for (const main of [MAIN({ conclusion: 'success' }), { ok: false, reason: 'HTTP 502' }, undefined, MAIN({ conclusion: 'none' })]) {
    const r = decideActions([item(7)], EMPTY(), NOW, { main });
    assert.deepEqual(r.actions.map((a) => [a.template, a.to]), [['ping-owner', 'owner-7']], JSON.stringify(main)?.slice(0, 40));
  }
  const unread = decideActions([item(7)], EMPTY(), NOW, { main: { ok: false, reason: 'HTTP 502' } });
  assert.ok(unread.notes.some((n) => /could not read main's newest ci\.yml run \(HTTP 502\)/.test(n.note)));
  const mixed = decideActions([item(1), item(8, { failedJobs: ['lint'] })], EMPTY(), NOW, { main: MAIN() });
  assert.deepEqual(mixed.actions.map((a) => a.template).sort(), ['ping-main-red', 'ping-owner']);
});

test('decideActions: once per main head sha (ledger key); a NEW red head pings again (red, green, red is a new sha); a deliberate hold label is still skipped first', () => {
  const key = mainRedKeyOf(MAIN_SHA);
  const ledger = { ...EMPTY(), keys: { [key]: { at: new Date(NOW - 3600000).toISOString(), count: 1 } } };
  assert.deepEqual(decideActions([item(1)], ledger, NOW, { main: MAIN() }).actions, [], 'the same red head is not pinged twice');
  const next = decideActions([item(1)], ledger, NOW, { main: MAIN({ headSha: 'c'.repeat(40) }) }).actions;
  assert.equal(next.length, 1); assert.equal(next[0].key, `main-red@${'c'.repeat(9)}`);
  // t/2641: a VALID no-auto-enqueue hold (an area train whose body lists a child still to push) is skipped as a hold label; the invalid use is flagged (covered in pr-doctor.test.mjs).
  const held = decideActions([item(1, { labels: ['no-auto-enqueue'], headRef: 'train/devops-20261218d', body: 'Children still to push: t/2634' })], EMPTY(), NOW, { main: MAIN() });
  assert.deepEqual(held.actions, []); assert.match(held.skipped[0].reason, /hold label/);
});

test('ledger: a main-red key is a valid key and is recorded like any done ping; a malformed one is still refused', () => {
  const key = mainRedKeyOf(MAIN_SHA);
  const next = recordResults(EMPTY(), { done: [{ key, action: 'ping' }] }, NOW);
  assert.ok(next.keys[key]);
  assert.equal(ledgerProblem(next), null);
  assert.equal(ledgerProblem({ ...EMPTY(), keys: { 'main-red@zzz': { at: new Date(NOW).toISOString(), count: 1 } } }), 'a key has an unexpected shape');
  assert.equal(ledgerProblem({ ...EMPTY(), keys: { 'main-red@': { at: new Date(NOW).toISOString(), count: 1 } } }), 'a key has an unexpected shape');
  const v = applyValve([{ key, action: 'ping', pr: null }], EMPTY(), NOW);
  assert.equal(v.run.length, 1, 'the main-red ping is one action under the valve');
});

test('mainRedNeed: job names are sanitised (the template never carries free text), PR numbers sorted', () => {
  const n = mainRedNeed(MAIN({ failedJobs: ['@everyone <script>x</script>'] }), [9, 2]);
  assert.ok(!/[<>@]/.test(n), `no angle bracket or @ survives a job name: ${n}`);
  assert.ok(n.includes('?everyone ?script?x?/script?'), n);
  assert.ok(n.includes('#2 #9'), n);
});

// ---- the impure readers, with a fake gh ----
const ghOf = (script) => { const calls = []; const gh = (args) => { calls.push(args.join(' ')); return script(args.join(' ')); }; gh.calls = calls; return gh; };
const RUNS = (list) => JSON.stringify(list.map(([id, conclusion]) => ({ id, conclusion, url: `https://github.com/o/r/actions/runs/${id}`, headSha: String(id).padEnd(40, '0') })));

test('mainRunOf: green newest run is one call; a red newest run reads its failed jobs and finds the FIRST red run of the streak; cancelled runs are passed over', () => {
  const g = ghOf(() => RUNS([[5, 'success'], [4, 'failure']]));
  assert.equal(mainRunOf('o/r', g).conclusion, 'success'); assert.equal(g.calls.length, 1);
  assert.match(g.calls[0], /actions\/workflows\/ci\.yml\/runs\?branch=main&status=completed/);
  const red = ghOf((c) => (c.includes('/jobs') ? JSON.stringify(['ci-gate', 'test-electron-vitest (3)']) : RUNS([[9, 'failure'], [8, 'cancelled'], [7, 'failure'], [6, 'success'], [5, 'failure']])));
  const m = mainRunOf('o/r', red);
  assert.equal(m.ok, true); assert.equal(m.conclusion, 'failure'); assert.deepEqual(m.failedJobs, ['ci-gate', 'test-electron-vitest (3)']);
  assert.equal(m.url, 'https://github.com/o/r/actions/runs/9');
  assert.equal(m.firstRed.url, 'https://github.com/o/r/actions/runs/7', 'the streak ends at the success (run 6); run 5 is an older, separate failure');
  assert.equal(red.calls.length, 2);
  assert.match(red.calls[1], /actions\/runs\/9\/jobs/);
  assert.equal(mainRunOf('o/r', ghOf(() => RUNS([]))).conclusion, 'none');
  assert.equal(mainRunOf('o/r', ghOf(() => RUNS([[3, 'cancelled']]))).conclusion, 'none');
});

test('mainRunOf: a failed read is {ok:false}, never green; a non-list jobs reply is a failed read', () => {
  const r = mainRunOf('o/r', ghOf(() => { throw new Error('gh: HTTP 502\nsecond line'); }));
  assert.deepEqual(r, { ok: false, reason: 'gh: HTTP 502' });
  const bad = mainRunOf('o/r', ghOf((c) => (c.includes('/jobs') ? '{"x":1}' : RUNS([[9, 'failure']]))));
  assert.equal(bad.ok, false);
  assert.throws(() => failedJobsOf('o/r', 9, ghOf(() => '"nope"')));
});

// ---- the runner ----
function tmpEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1927-'));
  return { dir, ledger: path.join(dir, 'pr-doctor.json'), log: path.join(dir, 'pr-doctor.log'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const baseOpts = (t, extra = {}) => ({ repo: 'o/r', ledger: t.ledger, log: t.log, dryRun: false, sendPings: true, actClasses: new Set(), initLedger: true, appTokenEnv: 'X', daemon: 'http://127.0.0.1:1', maxPerDay: 40, ...extra });
function spy() {
  const s = { pings: [], lines: [], writes: [] };
  s.writer = { tokens: { reads: 'app', comment: 'app', rerun: 'user' }, write: (c) => { s.writes.push(c); return { ok: true }; } };
  s.appRun = async (app, cmd, args) => { s.pings.push({ to: args.to, body: args.body }); return { ping: 'p/1#1' }; };
  s.out = (l) => s.lines.push(l);
  return s;
}
const stripOk = (it) => { const { owner, infra, failedJobs, ...rest } = it; return rest; };
const rdeps = (s, items, extra = {}) => ({
  writer: s.writer, appRun: s.appRun, out: s.out, lateRequests: () => ({ found: [], failed: [] }), now: () => NOW, budget: async () => {}, ghApp: Object.assign(() => '', { usesApp: true }), ghUser: () => '',
  ownerOf: async (it) => ({ to: `owner-${it.number}`, why: 't' }), infraOf: () => false,
  facts: async () => ({ results: items.map(stripOk), calls: { total: 3, list: 1, perPr: {} } }), ...extra,
});

test('runner: three PRs failing main\'s job produce ONE ping to the Lead, and the main-red key is in the ledger; the next run pings nothing; the log line carries cap=', async () => {
  const t = tmpEnv(); let s = spy();
  try {
    const items = [item(1), item(2), item(3)];
    const d = (sp) => rdeps(sp, items, { mainRun: async () => MAIN(), failedJobsOf: async () => ['test-electron-vitest (3)'] });
    assert.equal(await run(baseOpts(t), d(s)), 0);
    assert.deepEqual(s.pings.map((p) => p.to), [COLLABORATORS['DevOps Lead']]);
    assert.match(s.pings[0].body, /^PR doctor \(automated, t\/1927\): main is red: /);
    assert.ok(s.lines.some((l) => l === `pinged ${COLLABORATORS['DevOps Lead']} (ping-main-red): main main-red ping`), s.lines.join('\n'));
    assert.ok(s.lines.some((l) => /^2026-12-12T08:00:00\.000Z mode=pings\+act\[none\] scanned=3 .* ledger=ok cap=40$/.test(l)), 'the summary line says which daily cap was in force');
    assert.equal(s.lines.filter((l) => /^skip #\d: required check failure is main's/.test(l)).length, 3, 'the held PRs are logged by number');
    const saved = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
    assert.ok(saved.keys[mainRedKeyOf(MAIN_SHA)], 'recorded');
    assert.equal(ledgerProblem(saved), null);
    s = spy();
    await run(baseOpts(t, { initLedger: false }), d(s));
    assert.deepEqual(s.pings, [], 'once per main head sha');
  } finally { t.done(); }
});

test('runner: an unreadable main WARNs and each PR is pinged on its own; a green main never reads the PR jobs', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const r = await run(baseOpts(t), rdeps(s, [item(4)], { mainRun: async () => ({ ok: false, reason: 'HTTP 502' }) }));
    assert.equal(r, 0);
    assert.deepEqual(s.pings.map((p) => p.to), ['owner-4']);
    assert.ok(s.lines.some((l) => /WARN: could not read main's newest ci\.yml run \(HTTP 502\)/.test(l)));
  } finally { t.done(); }
  const t2 = tmpEnv(); const s2 = spy(); let jobReads = 0;
  try {
    await run(baseOpts(t2), rdeps(s2, [item(4)], { mainRun: async () => MAIN({ conclusion: 'success' }), failedJobsOf: async () => { jobReads += 1; return []; } }));
    assert.equal(jobReads, 0);
    assert.deepEqual(s2.pings.map((p) => p.to), ['owner-4']);
  } finally { t2.done(); }
  const t3 = tmpEnv(); const s3 = spy(); let mainReads = 0;
  try {
    await run(baseOpts(t3), rdeps(s3, [], { mainRun: async () => { mainReads += 1; return MAIN(); } }));
    assert.equal(mainReads, 0, 'main is read only when some PR has a required-check failure');
  } finally { t3.done(); }
});

test('summaryLine: cap is printed when given and omitted otherwise (old callers unchanged)', () => {
  const a = { nowMs: NOW, mode: 'pings', scanned: 1, classes: {}, wanted: 0, taken: 0, errors: 0, calls: 1, tokens: { reads: 'app', comment: 'app', rerun: 'user' }, ledgerNote: 'ok' };
  assert.ok(summaryLine({ ...a, cap: 60 }).endsWith(' ledger=ok cap=60'));
  assert.ok(!/cap=/.test(summaryLine(a)));
  assert.equal(parseArgs(['--max-actions-per-day=60']).o.maxPerDay, 60);
  assert.ok(parseArgs(['--max-actions-per-day=0']).bad.length === 1, 'an invalid cap is refused');
});

// ---- t/2104 (Security p/131#354): the PR's failed jobs come from the blocker's OWN ci.yml run, never from a first failed run of any workflow ----
import { blockerCiRunOf } from './pr-doctor-sweep.mjs';

test('t/2104 blockerCiRunOf: the blocker\'s own ci.yml run; null for no runId, an unlisted run, or another workflow', () => {
  const ci = { id: 901, path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'failure' };
  const other = { id: 777, path: '.github/workflows/codeql.yml', status: 'completed', conclusion: 'failure' };
  const mk = (runId, runs) => ({ blocker: { detail: { runId } }, facts: { runs } });
  assert.equal(blockerCiRunOf(mk(901, [other, ci])), ci, 'the first failed run in the list is NOT taken: the blocker\'s id is');
  assert.equal(blockerCiRunOf(mk(777, [other, ci])), null, 'a blocker run of another workflow is not compared with main\'s ci.yml jobs');
  assert.equal(blockerCiRunOf(mk(555, [ci])), null, 'a run not in the facts');
  assert.equal(blockerCiRunOf(mk(undefined, [ci])), null);
  assert.equal(blockerCiRunOf({ facts: { runs: [ci] } }), null);
  assert.equal(blockerCiRunOf(mk(901, [{ ...ci, path: '.github/workflows/not-ci.yml' }])), null, 'ends with /ci.yml exactly');
});

test('t/2104 runner: a PR whose FIRST failed run is another workflow but whose blocker is ci.yml reads the ci.yml jobs; a PR blocked on another workflow is pinged on its own and its jobs are never read', async () => {
  const t = tmpEnv(); const s = spy(); const reads = [];
  try {
    const a = item(1); a.facts.runs = [{ id: 777, path: '.github/workflows/codeql.yml', status: 'completed', conclusion: 'failure' }, ...a.facts.runs];   // first failed run is CodeQL
    const b = item(2); b.facts.runs = [{ id: 888, path: '.github/workflows/codeql.yml', status: 'completed', conclusion: 'failure' }]; b.blocker.detail.runId = 888;   // blocked on CodeQL
    const r = await run(baseOpts(t), rdeps(s, [a, b], { mainRun: async () => MAIN(), failedJobsOf: async (id) => { reads.push(id); return ['test-electron-vitest (3)']; } }));
    assert.equal(r, 0);
    assert.deepEqual(reads, [901], 'only the blocker\'s ci.yml run was read: not 777 (CodeQL, first failed) and not 888');
    assert.deepEqual(s.pings.map((p) => p.to).sort(), [COLLABORATORS['DevOps Lead'], 'owner-2'].sort(), 'PR 1 folded into the main-red ping; PR 2 pinged on its own');
    assert.ok(/#1/.test(s.pings.find((p) => p.to === COLLABORATORS['DevOps Lead']).body) && !/#2/.test(s.pings.find((p) => p.to === COLLABORATORS['DevOps Lead']).body));
  } finally { t.done(); }
});

// ---- Quality's must-pins on #6870 (p/119#326, via the Lead p/233#1222) ----
test('must-pin: when reading a PR\'s failed jobs THROWS the PR does NOT take main\'s jobs: it is pinged on its own, with the WARN logged, and is not in the main-red ping', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const a = item(1); const b = item(2);
    const r = await run(baseOpts(t), rdeps(s, [a, b], {
      mainRun: async () => MAIN(),
      failedJobsOf: async (id) => { if (id === 901) throw new Error('gh: HTTP 502\nsecond line'); return ['test-electron-vitest (3)']; },
    }));
    assert.equal(r, 0);
    assert.deepEqual(s.pings.map((p) => p.to).sort(), [COLLABORATORS['DevOps Lead'], 'owner-1'].sort(), 'PR 1 (unreadable jobs) is pinged on its own; PR 2 is folded into the one main-red ping');
    const lead = s.pings.find((p) => p.to === COLLABORATORS['DevOps Lead']).body;
    assert.ok(/#2/.test(lead) && !/#1/.test(lead), `the main-red ping names only the PR whose jobs were read: ${lead}`);
    assert.ok(s.lines.some((l) => /^WARN: #1 could not read the failed jobs of run 901 \(gh: HTTP 502\); pinged per PR as before/.test(l)), s.lines.join('\n'));
  } finally { t.done(); }
});

test('must-pin: failedJobsOf asks for the jobs whose conclusion == "failure" (not != "success": a cancelled or skipped job is not a failure), on the given run, through the jobs API', () => {
  const gh = ghOf(() => JSON.stringify(['a']));
  assert.deepEqual(failedJobsOf('o/r', 123, gh), ['a']);
  assert.equal(gh.calls.length, 1);
  assert.match(gh.calls[0], /^api repos\/o\/r\/actions\/runs\/123\/jobs\?per_page=100 --jq /);
  assert.ok(gh.calls[0].includes('select(.conclusion == "failure")'), gh.calls[0]);
  assert.ok(!gh.calls[0].includes('!= "success"'), 'not the looser filter');
  // and the filter itself, over a fixture, by the same jq the call passes (gh evaluates it; here jq-in-JS is not available, so the filter text is the contract)
  assert.ok(/\.jobs\[\] \| select\(\.conclusion == "failure"\) \| \.name/.test(gh.calls[0]));
});

test('must-pin: safeName cuts a 200-character job name to at most 60 characters in the ping', () => {
  const n = mainRedNeed(MAIN({ failedJobs: ['j'.repeat(200)] }), [1]);
  const named = /failing: (j+)\./.exec(n);
  assert.ok(named, n);
  assert.equal(named[1].length, 60);
  assert.ok(!n.includes('j'.repeat(61)));
});

test('small pins: the PR list in the ping is sorted NUMERICALLY (#9 before #10), and the ledger accepts a main-red key of 1 to 9 hex characters only (a 40-hex key is refused)', () => {
  const n = mainRedNeed(MAIN(), [10, 9, 100, 2]);
  assert.ok(n.includes('#2 #9 #10 #100'), n);
  const at = (k) => ({ ...EMPTY(), keys: { [k]: { at: new Date(NOW).toISOString(), count: 1 } } });
  assert.equal(ledgerProblem(at(`main-red@${'a'.repeat(9)}`)), null);
  assert.equal(ledgerProblem(at('main-red@a')), null);
  assert.equal(ledgerProblem(at(`main-red@${'a'.repeat(10)}`)), 'a key has an unexpected shape');
  assert.equal(ledgerProblem(at(`main-red@${'a'.repeat(40)}`)), 'a key has an unexpected shape');
  assert.equal(mainRedKeyOf('a'.repeat(40)), `main-red@${'a'.repeat(9)}`, 'the key the doctor writes is always 9 characters');
});

test('blockerCiRunOf: the ci.yml match is anchored at the END: ci.yml.old, ci.yml.bak, ci.yml5 and xci.yml are NOT ci.yml (Quality p/119#330)', () => {
  for (const p of ['.github/workflows/ci.yml.old', '.github/workflows/ci.yml.bak', '.github/workflows/ci.yml5', '.github/workflows/xci.yml', 'ci.yml.old', '.github/workflows/ci.yml/']) {
    const it = { blocker: { detail: { runId: 9 } }, facts: { runs: [{ id: 9, path: p }] } };
    assert.equal(blockerCiRunOf(it), null, p);
  }
  for (const p of ['.github/workflows/ci.yml', 'ci.yml']) assert.notEqual(blockerCiRunOf({ blocker: { detail: { runId: 9 } }, facts: { runs: [{ id: 9, path: p }] } }), null, p);
});
