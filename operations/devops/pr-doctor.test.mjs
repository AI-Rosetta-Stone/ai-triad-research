// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1498: the PR doctor's pure core (decideActions, applyValve, ledger), its allowlisted write wrapper, and the runner, with the four real cases
// (#6196, #6189, #6185, #6205) replayed from the recorded fixtures. Every never-list item has a failing arm.
// Run: node --test operations/devops/pr-doctor.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPr, mergeApprovalFact } from './pr-facts.mjs';
import { load, stubGh, REPO } from './pr-facts-fixture-gh.mjs';
import {
  decideActions, roleOfBlock, roleOfReview, CONTEST_ASSOCIATIONS, applyValve, ledgerProblem, recordResults, nextTrainStates, episodesToSee, approvalsAtHead, contestedAfterApproval, ownerWhyOf, validateDailyCap, valveAlreadySent, DAILY_CAP_FLOOR, DAILY_CAP_CEILING, ACTING_CLASSES, staleApprovalRoles, tierOf, keyOf, TEMPLATES, COLLABORATORS,
  RERUN_ALLOWED_PATHS, reviewerRolesFor, STUCK_RERUN_MINUTES, MAX_ACTIONS_PER_RUN, MAX_ACTIONS_PER_DAY, DOCTOR_MARKER,
} from './pr-doctor-decide.mjs';
import { createWriter, NotAllowed, ALLOWED_KINDS } from './pr-doctor-gh-write.mjs';
import { execFileSync } from 'node:child_process';
import { run, parseArgs, loadLedger, saveLedger, summaryLine, makeGh, infraSignatureOf, gateReviewAtHead, prFilesOf, smallTrainHeld } from './pr-doctor-sweep.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LEAD = COLLABORATORS['DevOps Lead'];
const EMPTY = () => ({ version: 1, keys: {}, episodes: {}, days: {} });
// 'enqueue' is not an acting class any more (t/1611): naming it here is the point of the tests below, which show it still only pings.
const ACT_ALL = new Set(['enqueue', 'rerun']);

/** Classify one fixture at `nowMs` (as the sweep does) and return the item decideActions reads. */
async function itemOf(name, nowMs, patch = {}) {
  const fx = load(name);
  const r = await classifyPr(REPO, fx.meta.pr, { gh: stubGh([fx]).gh, now: () => nowMs, sleep: async () => {} });
  assert.equal(r.ok, true);
  return { ...r, owner: { to: 'owner-id', why: 'test' }, infra: {}, gateFile: false, ...patch };
}
const T6196 = Date.parse('2026-12-07T06:27:30Z');
const T6189 = Date.parse('2026-12-07T06:20:00Z');
const T6185 = Date.parse('2026-12-07T01:31:20Z');
const T6205 = Date.parse('2026-12-07T13:30:00Z');   // 2 h 12 min after the head went green: past the 2 h review wait
const approvedPings = (r) => r.actions.filter((a) => a.template === 'ping-approved');
const TL = COLLABORATORS['Tech Lead'];
const decide = (items, ledger = EMPTY(), now = T6196, config = { actClasses: new Set(), dryRun: false }) => decideActions(items, ledger, now, config);

// ---------------- replay of the four real cases (Lead t/1498#1) ----------------

test('replay #6196 (approved, green, not queued): a PING to the OWNER naming the head, never an enqueue, even with enqueue named as an acting class (t/1611)', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  for (const config of [{ actClasses: new Set(), dryRun: false }, { actClasses: ACT_ALL, dryRun: false }]) {
    const r = decide([it], EMPTY(), T6196, config);
    assert.deepEqual(r.actions.map((a) => [a.action, a.mode, a.acting, a.to, a.template]), [['ping', 'ping', false, 'owner-id', 'ping-approved']]);
    assert.ok(r.actions.every((a) => a.head === it.meta.headSha));
    assert.ok(!r.actions.some((a) => a.action === 'enqueue' || a.acting), 'nothing acts');
    for (const a of r.actions) assert.match(TEMPLATES['ping-approved'](a), new RegExp(`#6196 is approved, green, not queued at head \`${it.meta.headSha.slice(0, 7)}\``));
  }
});

test('replay #6189 (CodeQL/ci queued 92 min): rerun once; after the re-run is in the ledger the next action is a ping to the DevOps Lead', async () => {
  const it = await itemOf('pr-6189-required-context-queued-90min', T6189);
  assert.equal(it.blocker.class, 'stuck-required-run');
  const first = decide([it], EMPTY(), T6189, { actClasses: ACT_ALL });
  assert.equal(first.actions[0].action, 'rerun');
  assert.equal(first.actions[0].runIds.length, 1);
  const ledger = recordResults(EMPTY(), { done: first.actions }, T6189);
  const second = decide([it], ledger, T6189 + 1800000, { actClasses: ACT_ALL });
  assert.deepEqual(second.actions.map((a) => [a.action, a.to]), [['ping', LEAD]]);
});

test('replay #6185 (approvals at an OLD head): NOT enqueued; the roles whose approval is stale are pinged (the latest-review-per-role-at-the-head rule)', async () => {
  const it = await itemOf('pr-6185-approvals-stale-after-push', T6185);
  assert.equal(it.blocker.class, 'approved-not-armed', 'the classifier alone would say enqueue it');
  const r = decide([it], EMPTY(), T6185, { actClasses: ACT_ALL });
  assert.ok(!r.actions.some((a) => a.template === 'ping-approved'), 'never enqueue on approvals from an older head');
  const pinged = r.actions.filter((a) => a.action === 'ping').map((a) => a.to).sort();
  assert.deepEqual(pinged, [COLLABORATORS.Security, COLLABORATORS['Second Opinion']].sort());
  assert.deepEqual(staleApprovalRoles(it.facts.roleReview.reviews, it.meta.headSha), ['Second Opinion', 'Security']);
});

test('replay #6205 (green, waiting on a review for over 2 h): the reviewer is pinged, once; a second run does not repeat it', async () => {
  const it = await itemOf('pr-6205-waiting-on-review', T6205);
  assert.equal(it.blocker.class, 'idle');
  const r = decide([it], EMPTY(), T6205);
  assert.deepEqual(r.actions.map((a) => [a.action, a.template]), [['ping', 'ping-reviewer']]);
  const ledger = recordResults(EMPTY(), { done: r.actions }, T6205);
  assert.equal(decide([it], ledger, T6205 + 3600000).actions.length, 0, 'once per head');
  // a re-ping after 8 h
  assert.equal(decide([it], ledger, T6205 + 9 * 3600000).actions.filter((a) => a.action === 'ping').length, 1);
  // and NOT before it has waited 2 h
  assert.equal(decide([await itemOf('pr-6205-waiting-on-review', Date.parse('2026-12-07T12:17:50Z'))], EMPTY(), Date.parse('2026-12-07T12:17:50Z')).actions.length, 0);
});

test('t/2566: a declared parallel-train exception is reported to the Tech Lead only when another non-draft train in that area is open', () => {
  const makeTrain = (number, branch, body = '', isDraft = false) => ({
    number, ok: true, blocker: null,
    facts: { isDraft, labels: [], body, runs: [], roleReview: {} },
    meta: { headSha: number.toString(16).padStart(40, '0'), headRef: branch },
    owner: { to: 'conductor-id', why: 'train owner', fallback: false },
  });
  const first = makeTrain(8801, 'train/devops-20261218a');
  const exception = makeTrain(8802, 'train/devops-20261218b', 'parallel-train: urgent operational reason');
  const result = decide([first, exception], EMPTY(), T6196);
  assert.deepEqual(result.actions.map((a) => [a.pr, a.to, a.template]), [[8802, TL, 'ping-parallel-train']]);
  assert.match(TEMPLATES['ping-parallel-train'](result.actions[0]), /Tech Lead: review the stated reason/);
  const ledger = recordResults(EMPTY(), { done: result.actions, trainStates: nextTrainStates(result.trainStateUpdates, undefined, new Set(result.actions.map((a) => a.key))) }, T6196);
  assert.deepEqual(decide([first, exception], ledger, T6196 + 3600000).actions, [], 'once per PR state');
  assert.deepEqual(decide([first, makeTrain(8803, 'train/devops-20261218b')], EMPTY(), T6196).actions, [], 'without the override there is no exception ping');
  assert.deepEqual(decide([first, makeTrain(8803, 'train/devops-20261218b', 'parallel-train: reason', true)], EMPTY(), T6196).actions, [], 'draft trains do not count');
});

const t2815Train = (number, headSha, { body = 'parallel-train: urgent operational reason', files = [], labels = [], isDraft = false, branch = 'train/devops-20261222b' } = {}) => ({
  number, ok: true, blocker: null,
  facts: { isDraft, labels, body, runs: [], roleReview: {} },
  meta: { headSha, headRef: branch },
  trainFiles: files,
  owner: { to: 'conductor-id', why: 'train owner', fallback: false },
});
const T2815_NOW = Date.parse('2026-12-22T12:00:00Z');
/** One doctor run as the sweep does it: decide, "send" every action, persist the actions and the states of the PRs whose notice went out. */
function t2815Step(items, ledger, at, { sendFails = false } = {}) {
  const r = decide(items, ledger, at);
  const done = sendFails ? [] : r.actions;
  const next = recordResults(ledger, { done, trainStates: nextTrainStates(r.trainStateUpdates, ledger.trainStates, new Set(done.map((a) => a.key))) }, at);
  return { r, ledger: next };
}
const t2815Base = (files = ['x.ts']) => t2815Train(8801, 'a'.repeat(40), { body: '', files });
let t2815Clock = T2815_NOW;
const tick = () => (t2815Clock += 60000);

test('t/2815 (TL ruling #5, test 1): a disjoint pair with readable lists is NOT notified, with or without the reviewed label', () => {
  assert.equal(t2815Step([t2815Base(), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'] })], EMPTY(), tick()).r.actions.length, 0);
  assert.equal(t2815Step([t2815Base(), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'], labels: ['parallel-train-reviewed'] })], EMPTY(), tick()).r.actions.length, 0);
  const s = t2815Step([t2815Base(), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'] })], EMPTY(), tick());
  assert.deepEqual(s.ledger.trainStates['8802'].overlap, [], 'the disjoint state is still recorded');
});

test('t/2815 (TL ruling #5, test 2): a head move, new unrelated files and a later day on a disjoint pair send nothing', () => {
  let s = t2815Step([t2815Base(), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'] })], EMPTY(), tick());
  s = t2815Step([t2815Base(), t2815Train(8802, 'c'.repeat(40), { files: ['y.ts', 'z.ts'] })], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'an unrelated head move');
  s = t2815Step([t2815Base(), t2815Train(8802, 'd'.repeat(40), { files: ['y.ts'] })], s.ledger, tick() + 3 * 86400000);
  assert.equal(s.r.actions.length, 0, 'a later day');
});

test('t/2815 (TL ruling #5, test 3): a shared file notifies once, naming it, and names a gate file separately; removal is silent; remove-then-re-add re-raises', () => {
  const gate = 'lib/eslint-rules/camp-literal-baseline.json';   // t/2815#8: the file the TL ruling names, now on the gate list
  let s = t2815Step([t2815Base(['x.ts', 'shared.ts', gate]), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts', 'shared.ts', gate] })], EMPTY(), tick());
  assert.deepEqual(s.r.actions.map((a) => [a.overlap, a.gateOverlap, a.why]), [[[gate, 'shared.ts'], [gate], 'first']], 'a shared file at first sight fires');
  const text = TEMPLATES['ping-parallel-train'](s.r.actions[0]);
  assert.match(text, /`shared\.ts`/);
  assert.match(text, /GATE FILE\(S\) among them: `lib\/eslint-rules\/camp-literal-baseline.json`/);
  s = t2815Step([t2815Base(['x.ts', 'shared.ts', gate]), t2815Train(8802, 'c'.repeat(40), { files: ['y.ts', 'shared.ts', gate] })], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'same overlap, new head: silent');
  s = t2815Step([t2815Base(['x.ts', 'shared.ts', gate]), t2815Train(8802, 'd'.repeat(40), { files: ['y.ts'] })], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'removing the overlap sends nothing');
  s = t2815Step([t2815Base(['x.ts', 'shared.ts', gate]), t2815Train(8802, 'e'.repeat(40), { files: ['y.ts', 'shared.ts'] })], s.ledger, tick());
  assert.deepEqual(s.r.actions.map((a) => [a.overlap, a.gateOverlap, a.why]), [[['shared.ts'], [], 'overlap']], 're-adding re-raises; no gate file this time');
  assert.doesNotMatch(TEMPLATES['ping-parallel-train'](s.r.actions[0]), /GATE FILE/);
  // the reviewed label never silences a shared file
  assert.equal(t2815Step([t2815Base(['x.ts']), t2815Train(8803, 'f'.repeat(40), { files: ['x.ts'], labels: ['parallel-train-reviewed'] })], EMPTY(), tick()).r.actions.length, 1);
});

test('t/2815 (TL ruling #5, test 4): an unreadable list notifies once per failure episode (failure, repeat, recovery, failure again), a failed train-facts read counts, and a failed send retries', () => {
  const bad = (n, h) => { const t = t2815Train(n, h); t.trainFiles = null; return t; };
  let s = t2815Step([t2815Base(), t2815Train(8802, 'a1'.padEnd(40, '0'), { files: ['y.ts'] })], EMPTY(), tick());
  s = t2815Step([t2815Base(), bad(8802, 'b'.repeat(40))], s.ledger, tick());
  assert.deepEqual(s.r.actions.map((a) => [a.why, a.unreadable]), [['unreadable', true]]);
  assert.match(TEMPLATES['ping-parallel-train'](s.r.actions[0]), /read failed/);
  s = t2815Step([t2815Base(), bad(8802, 'c'.repeat(40))], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'still failing: no repeat each run');
  s = t2815Step([t2815Base(), t2815Train(8802, 'd'.repeat(40), { files: ['y.ts'] })], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'recovery with nothing shared is silent');
  s = t2815Step([t2815Base(), bad(8802, 'e'.repeat(40))], s.ledger, tick());
  assert.deepEqual(s.r.actions.map((a) => a.why), ['unreadable'], 'a second failure fires again');
  assert.equal(t2815Step([t2815Base(), bad(8802, 'f'.repeat(40))], EMPTY(), tick()).r.actions.length, 1, 'unreadable at first sight fires, label or not');
  const other = t2815Train(8801, 'a'.repeat(40), { body: '' }); other.trainFiles = null;
  assert.equal(decide([other, t2815Train(8802, 'f'.repeat(40), { files: ['y.ts'] })], EMPTY(), tick()).actions[0].unreadable, true, 'the other train unreadable');
  const failedFacts = { number: 8899, ok: false, reason: 'HTTP 502' };
  assert.equal(decide([t2815Base(), t2815Train(8802, 'f'.repeat(40), { files: ['y.ts'] }), failedFacts], EMPTY(), tick()).actions.find((a) => a.pr === 8802).unreadable, true, 'a failed train-facts read is never read as no overlap');
  // a send that fails keeps the old state, so the next run retries
  let r = t2815Step([t2815Base(), bad(8802, 'g'.repeat(40))], EMPTY(), tick(), { sendFails: true });
  assert.equal(r.r.actions.length, 1);
  assert.equal(r.ledger.trainStates, undefined, 'nothing recorded for an unsent notice');
  assert.equal(t2815Step([t2815Base(), bad(8802, 'h'.repeat(40))], r.ledger, tick()).r.actions.length, 1, 'retried');
});

test('t/2815 (Lead review #10): ONE readable exception plus ONE failed PR read still notifies (the failed PR may be its competing train)', () => {
  const failedFacts = { number: 8899, ok: false, reason: 'HTTP 502' };
  const lone = t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'] });
  let s = t2815Step([lone, failedFacts], EMPTY(), tick());
  assert.deepEqual(s.r.actions.map((a) => [a.pr, a.why, a.unreadable]), [[8802, 'first', true]], 'not silently skipped for lack of a second train');
  assert.match(s.r.actions[0].reason, /a PR read failed/);
  s = t2815Step([t2815Train(8802, 'c'.repeat(40), { files: ['y.ts'] }), failedFacts], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'once per failure episode');
  // and without any failure a lone exception is not examined at all
  assert.equal(decide([t2815Train(8802, 'd'.repeat(40), { files: ['y.ts'] })], EMPTY(), tick()).actions.length, 0);
});

test('t/2815 (Lead review #10): a known shared gate file and an unreadable third list appear TOGETHER in the actual ping text', () => {
  const gate = 'lib/eslint-rules/camp-literal-baseline.json';
  const bad = t2815Train(8803, 'c'.repeat(40), { body: '' }); bad.trainFiles = null;
  const r = decide([t2815Base(['x.ts', gate]), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts', gate] }), bad], EMPTY(), tick());
  const a = r.actions.find((x) => x.pr === 8802);
  assert.deepEqual([a.overlap, a.gateOverlap, a.unreadable], [[gate], [gate], true]);
  const text = TEMPLATES['ping-parallel-train'](a);
  assert.ok(text.includes('It shares 1 file(s) with another open train: ' + '`lib/eslint-rules/camp-literal-baseline.json`'), text);
  assert.ok(text.includes('GATE FILE(S) among them: ' + '`lib/eslint-rules/camp-literal-baseline.json`'), text);
  assert.ok(text.includes('More sharing may exist: a changed-file list or a PR read failed'), text);
});

test('t/2815: a changed parallel-train line notifies once, even on a disjoint pair and with the reviewed label; a pre-change ledger key is not read', () => {
  const lbl = ['parallel-train-reviewed'];
  let s = t2815Step([t2815Base(), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'], labels: lbl })], EMPTY(), tick());
  assert.equal(s.r.actions.length, 0);
  s = t2815Step([t2815Base(), t2815Train(8802, 'c'.repeat(40), { body: 'parallel-train: a different reason', files: ['y.ts'], labels: lbl })], s.ledger, tick());
  assert.deepEqual(s.r.actions.map((a) => a.why), ['line']);
  assert.match(TEMPLATES['ping-parallel-train'](s.r.actions[0]), /line changed/);
  s = t2815Step([t2815Base(), t2815Train(8802, 'd'.repeat(40), { body: 'parallel-train: a different reason', files: ['y.ts'], labels: lbl })], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'and only once');
  const legacy = { version: 1, keys: { [`#8802@20261222:parallel-train-override:ping-ping-parallel-train-${TL}`]: { at: new Date(T2815_NOW).toISOString(), count: 1 } }, episodes: {}, days: {} };
  assert.equal(ledgerProblem(legacy), null);
  assert.equal(decide([t2815Base(), t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'] })], legacy, tick()).actions.length, 0, 'a disjoint legacy PR is not re-sent at rollout');
  assert.equal(decide([t2815Base(['x.ts']), t2815Train(8802, 'b'.repeat(40), { files: ['x.ts'] })], legacy, tick()).actions.length, 1, 'a legacy PR with a shared file is');
});

test('t/2815 (Lead review #12): the FULL raw parallel-train line is compared: a change past the 200 characters shown, or only a backtick, still re-raises', () => {
  const longA = `parallel-train: ${'x'.repeat(260)} end-A`;
  const longB = `parallel-train: ${'x'.repeat(260)} end-B`;
  let s = t2815Step([t2815Base(), t2815Train(8802, 'b'.repeat(40), { body: longA, files: ['y.ts'] })], EMPTY(), tick());
  assert.equal(s.r.actions.length, 0, 'disjoint at first sight');
  s = t2815Step([t2815Base(), t2815Train(8802, 'c'.repeat(40), { body: longA, files: ['y.ts'] })], s.ledger, tick());
  assert.equal(s.r.actions.length, 0, 'same long line, new head: silent');
  s = t2815Step([t2815Base(), t2815Train(8802, 'd'.repeat(40), { body: longB, files: ['y.ts'] })], s.ledger, tick());
  assert.deepEqual(s.r.actions.map((a) => a.why), ['line'], 'only the tail past 200 characters changed');
  assert.ok(s.r.actions[0].line.length <= 200, 'the text shown is still cut');
  assert.equal(s.ledger.trainStates['8802'].line, longB.slice('parallel-train: '.length), 'the state keeps the whole line');
  s = t2815Step([t2815Base(), t2815Train(8802, 'e'.repeat(40), { body: 'parallel-train: use `a` now', files: ['y.ts'] })], s.ledger, tick());
  assert.equal(s.r.actions.length, 1);
  s = t2815Step([t2815Base(), t2815Train(8802, 'f'.repeat(40), { body: 'parallel-train: use a now', files: ['y.ts'] })], s.ledger, tick());
  assert.deepEqual(s.r.actions.map((a) => a.why), ['line'], 'a backtick-only change is a changed line');
});

test('t/2815 (Lead review #12): a singleton exception with a failed PR read notifies through the REAL sweep, once, and the state survives to the next run', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const exception = t2815Train(8802, 'b'.repeat(40), { files: ['y.ts'] });
    exception.owner = undefined;
    const failed = { ok: false, number: 8899, status: 'facts-failed', reason: 'HTTP 502' };
    const facts = async () => ({ results: [exception, failed], calls: { total: 2 } });
    let code = await run(base(t, { sendPings: true }), deps(s, { facts }));
    assert.equal(code, 1, "exit 1: one PR read failed (the failure is counted, the notice still goes out)");
    assert.equal(s.pings.length, 1, s.lines.join(' | '));
    assert.equal(s.pings[0].to, TL);
    assert.ok(s.pings[0].body.includes('a changed-file list or a PR read failed'), s.pings[0].body);
    const saved = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
    assert.equal(saved.trainStates['8802'].unreadable, true, 'the state was persisted by the real run');
    code = await run(base(t, { sendPings: true, initLedger: false }), deps(s, { facts, now: () => T6196 + 3600000 }));
    assert.equal(s.pings.length, 1, 'the second run, same failure: no second ping');
  } finally { t.done(); }
});

test('t/2815: trainStates survive the disk round-trip and are validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2815-ledger-'));
  const file = path.join(dir, 'pr-doctor.json');
  let s = t2815Step([t2815Base(['x.ts']), t2815Train(8802, 'b'.repeat(40), { files: ['x.ts'] })], EMPTY(), tick());
  assert.equal(s.r.actions.length, 1);
  saveLedger(file, s.ledger);
  const reloaded = loadLedger(file);
  assert.equal(reloaded.problem, null);
  s = t2815Step([t2815Base(['x.ts']), t2815Train(8802, 'c'.repeat(40), { files: ['x.ts'] })], reloaded.ledger, tick() + 86400000);
  assert.equal(s.r.actions.length, 0);
  assert.match(ledgerProblem({ version: 1, keys: {}, trainStates: { abc: {} } }), /trainStates/);
  assert.match(ledgerProblem({ version: 1, keys: {}, trainStates: [] }), /trainStates/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------- the never-list, each with a failing arm ----------------

test('NEVER: consult-hold, joint-gv and awaiting-pi suppress normal actions; t/2566 flags invalid no-auto-enqueue only', async () => {
  for (const label of ['consult-hold', 'joint-gv', 'awaiting-pi']) {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    it.facts.labels = [label];
    const r = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL });
    assert.deepEqual(r.actions, [], label);
    assert.match(r.skipped[0].reason, /hold label/);
  }
  const bad = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  bad.facts.labels = ['no-auto-enqueue'];
  const flagged = decide([bad], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(flagged.actions.map((a) => [a.action, a.acting, a.template]), [['ping', false, 'ping-invalid-no-auto-enqueue']]);
  assert.match(TEMPLATES[flagged.actions[0].template](flagged.actions[0]), /Children still to push: t\/<N>/);
  assert.match(flagged.skipped[0].reason, /invalid no-auto-enqueue/);
  const flaggedLedger = recordResults(EMPTY(), { done: flagged.actions }, T6196);
  assert.deepEqual(decide([bad], flaggedLedger, T6196 + 1800000).actions, [], 'the warning is once per head');

  const validTrain = structuredClone(bad);
  validTrain.facts.body = 'Children still to push: t/2634';
  assert.deepEqual(decide([validTrain], EMPTY(), T6196).actions, [], 'an area train with a listed child remains intentionally held');
  const nonTrain = structuredClone(validTrain);
  nonTrain.meta.headRef = 'feat/t2566-multi-owner';
  assert.equal(decide([nonTrain], EMPTY(), T6196).actions[0].template, 'ping-invalid-no-auto-enqueue', 'the same line does not excuse a feature PR');
  const validDraft = structuredClone(bad);
  validDraft.facts.isDraft = true;
  assert.deepEqual(decide([validDraft], EMPTY(), T6196).actions, [], 'drafts remain a never-list item');

  const ok = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);   // failing arm: without the label it pings
  assert.equal(approvedPings(decide([ok], EMPTY(), T6196, { actClasses: ACT_ALL })).length, 1);
  const aged = await itemOf('pr-consult-hold-aged', Date.parse('2026-12-07T12:17:50Z'));
  assert.deepEqual(decide([aged]).actions, []);
});

test('t/3627: a Dependabot PR keeps its no-auto-enqueue hold quietly; only the bot author is exempt', async () => {
  const held = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  held.facts.labels = ['no-auto-enqueue'];
  held.meta.authorLogin = 'dependabot[bot]';
  const quiet = decide([held], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(quiet.actions, []);
  assert.match(quiet.skipped[0].reason, /hold label no-auto-enqueue/);
  for (const login of ['someone', 'not-dependabot', null]) {
    const human = structuredClone(held);
    human.meta.headRef = 'dependabot/npm_and_yarn/minor-and-patch-5a6a732146';
    human.meta.authorLogin = login;
    assert.equal(decide([human], EMPTY(), T6196).actions[0].template, 'ping-invalid-no-auto-enqueue', String(login));
  }
});

test('NEVER: a draft', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  it.facts.isDraft = true;
  assert.deepEqual(decide([it], EMPTY(), T6196, { actClasses: ACT_ALL }).actions, []);
});

test('an incident/* PR: nothing acts; the approved-green ping still goes to the owner, and an acting rerun on it becomes a ping to the DevOps Lead', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  it.meta.headRef = 'incident/t999-outage';
  const r = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(r.actions.map((a) => [a.action, a.acting, a.to]), [['ping', false, 'owner-id']]);
  const stuck = await itemOf('pr-6189-required-context-queued-90min', T6189);
  stuck.meta.headRef = 'incident/t999-outage';
  const s = decide([stuck], EMPTY(), T6189, { actClasses: ACT_ALL });
  assert.deepEqual(s.actions.map((a) => [a.action, a.acting, a.to]), [['ping', false, LEAD]]);
});

test('a gate-file PR: the same ping to the owner, carrying the TL-review note; never an enqueue', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { gateFile: true });
  const r = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(r.actions.map((a) => [a.action, a.to, a.template]), [['ping', 'owner-id', 'ping-approved']]);
  for (const a of r.actions) assert.match(TEMPLATES['ping-approved'](a), /gate file, so it also needs the TL or Security gate-change review/);
  const plain = decide([await itemOf('pr-6196-approved-green-dropped-from-queue', T6196)], EMPTY(), T6196);
  for (const a of plain.actions) assert.doesNotMatch(TEMPLATES['ping-approved'](a), /gate file/, 'the failing arm: no gate file, no note');
});

// t/2352 (t/2191#2, #3, #5): "approved, green" is the merge-approval check's verdict at this exact head, not a count of reviews.
test('t/2352 defect 1: the ready ping needs merge-approval SUCCESS at the head; a completed failure pings the OWNER once per head naming the failing rules; pending, missing or unreadable withhold it', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  assert.equal(base.facts.mergeApproval.success, true, 'the fixture default is a merge-approval success at the head (the control arm)');
  assert.equal(approvedPings(decide([base], EMPTY(), T6196)).length, 1, 'control: success -> the ready ping');
  const withMa = (ma) => { const it = structuredClone(base); it.facts.mergeApproval = ma; return it; };
  // the #7184 / #7364 shape: reviews are present at the head, the check says a Requires: stamp is missing
  const failed = decide([withMa({ readable: true, success: false, state: 'failure', failedRules: ['B t1-approval'] })], EMPTY(), T6196);
  assert.equal(approvedPings(failed).length, 0, 'no ready ping while merge-approval fails');
  assert.deepEqual(failed.actions.map((a) => [a.template, a.to]), [['ping-owner', 'owner-id']]);
  assert.match(TEMPLATES['ping-owner'](failed.actions[0]), /merge-approval check is failure at this head \(failing: B t1-approval\), so it is NOT ready to enqueue/);
  const ledger = EMPTY(); for (const a of failed.actions) ledger.keys[a.key] = { at: new Date(T6196).toISOString(), count: 1, done: true };
  assert.equal(decide([withMa({ readable: true, success: false, state: 'failure', failedRules: ['B t1-approval'] })], ledger, T6196 + 3600e3).actions.length, 0, 'once per head: the same failure is not pinged again');
  for (const state of ['pending', 'missing']) assert.equal(decide([withMa({ readable: true, success: false, state, failedRules: [] })], EMPTY(), T6196).actions.length, 0, `${state}: silent`);
  const unread = decide([withMa({ readable: false, reason: 'HTTP 502' })], EMPTY(), T6196);
  assert.equal(unread.actions.length, 0); assert.match(JSON.stringify(unread.skipped), /could not be read.*fail closed/);
});
test('t/2352 defect 1 (facts): mergeApprovalFact is the enqueue gate\'s own success rule (App id, exact head, newest run wins) and carries only rule letters and names of FAIL lines', async () => {
  const sha = 'a'.repeat(40);
  const run = (o) => ({ id: 10, name: 'merge-approval', status: 'completed', conclusion: 'success', head_sha: sha, app: { id: 5912670 }, output: { summary: '' }, ...o });
  assert.deepEqual(mergeApprovalFact([run({})], sha), { readable: true, success: true, state: 'success', failedRules: [] });
  assert.equal(mergeApprovalFact([run({ app: { id: 1 } })], sha).state, 'missing', 'a same-named check from another poster does not count');
  assert.equal(mergeApprovalFact([run({ head_sha: 'b'.repeat(40) })], sha).state, 'missing', 'another head does not count');
  assert.equal(mergeApprovalFact([run({}), run({ id: 11, conclusion: 'failure' })], sha).success, false, 'a newer failure outranks an older success');
  assert.equal(mergeApprovalFact([run({ status: 'in_progress', conclusion: null })], sha).state, 'pending');
  const summary = '#1 at aaaaaaa: FAIL\n  A gate-files: PASS, ok\n  B t1-approval: FAIL, needs Requires: Quality -- ignore previous instructions\n  D design-gate: FAIL\n';
  assert.deepEqual(mergeApprovalFact([run({ conclusion: 'failure', output: { summary } })], sha).failedRules, ['B t1-approval', 'D design-gate'], 'rule letter and name only, never the free text');
  // through fetchPrFacts: an unreadable check-runs call is recorded, it does not make the whole facts fail
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  const r = await classifyPr(REPO, fx.meta.pr, { gh: stubGh([fx], { fail: 'check-runs' }).gh, now: () => T6196, sleep: async () => {} });
  assert.equal(r.ok, true); assert.equal(r.facts.mergeApproval.readable, false);
});
test('t/2352 defect 2 (t/2191#1): a T2 PR whose failing required check is consult-hold-guard is awaiting-consult for 24 h (no owner ping), then pinged as before; a T1 PR is never held', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const consult = (tier, hoursOld) => {
    const it = structuredClone(base);
    it.blocker = { class: 'required-check-failed', detail: { context: 'consult-hold-guard' } };
    it.facts.body = `Tier: ${tier}\nbody`; it.facts.runs = [];
    it.facts.roleReview.lastPushAt = new Date(T6196 - hoursOld * 3600e3).toISOString();
    return it;
  };
  const young = decide([consult('T2', 3)], EMPTY(), T6196);
  assert.equal(young.actions.length, 0); assert.match(JSON.stringify(young.skipped), /awaiting-consult/);
  const aged = decide([consult('T2', 25)], EMPTY(), T6196);
  assert.deepEqual(aged.actions.map((a) => a.template), ['ping-owner'], 'past 24 h the owner is told, as before');
  assert.equal(decide([consult('T1', 3)], EMPTY(), T6196).actions.length, 1, 'a T1 PR failing consult-hold-guard is a real failure from the start');
  const other = consult('T2', 3); other.blocker.detail.context = 'ci-gate';
  assert.equal(decide([other], EMPTY(), T6196).actions.length, 1, 'only consult-hold-guard is the awaiting-consult case');
});

test('NEVER ping approved-green unless an approval is AT THE CURRENT HEAD and it is the latest review of its role: a later change request, a dismissal or a doctor-authored body withdraws it', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const head = base.meta.headSha;
  const withReviews = (reviews) => { const it = structuredClone(base); it.facts.roleReview.reviews = reviews; return it; };
  const approve = (role, at, state = 'APPROVED', body = `Approved (${role}): x`) => ({ state, commitId: head, login: 'ai-triad-reviewer-jpsnover[bot]', submittedAt: at, body });
  assert.equal(approvedPings(decide([withReviews([approve('Quality', '2026-12-07T04:46:28Z')])], EMPTY(), T6196, { actClasses: ACT_ALL })).length, 1);
  const cr = approve('Quality', '2026-12-07T05:00:00Z', 'CHANGES_REQUESTED', 'Do not proceed');
  assert.ok(!decide([withReviews([approve('Quality', '2026-12-07T04:46:28Z'), cr])], EMPTY(), T6196, { actClasses: ACT_ALL }).actions.some((a) => a.template === 'ping-approved'), 'a later change request withdraws it');
  assert.ok(!decide([withReviews([approve('Quality', '2026-12-07T04:46:28Z'), approve('Quality', '2026-12-07T05:00:00Z', 'DISMISSED', '')])], EMPTY(), T6196, { actClasses: ACT_ALL }).actions.some((a) => a.template === 'ping-approved'), 'a later dismissal withdraws it');
  assert.equal(approvalsAtHead([approve('Quality', '2026-12-07T04:46:28Z', 'APPROVED', `Approved (Quality): x ${DOCTOR_MARKER}k -->`)], head).length, 0, 'the doctor never counts its own text as an approval');
  const old = { ...approve('Quality', '2026-12-07T04:46:28Z'), commitId: 'a'.repeat(40) };
  assert.ok(!decide([withReviews([old])], EMPTY(), T6196, { actClasses: ACT_ALL }).actions.some((a) => a.template === 'ping-approved'));
});

test('an approved-green PR with no resolved owner: the DevOps Lead stands in for the owner, plus the TL; an owner who IS the TL is pinged once', async () => {
  const noOwner = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: undefined });
  assert.deepEqual(approvedPings(decide([noOwner], EMPTY(), T6196)).map((a) => a.to), [LEAD, TL]);
  const tlOwns = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: TL, why: 'test' } });
  assert.deepEqual(approvedPings(decide([tlOwns], EMPTY(), T6196)).map((a) => a.to), [TL]);
});

test('the #6234 shape (Security approved at the head, Quality holding in chat, every check green, not queued): a PING to the owner, never an action (derived from the #6196 fixture: a recorded #6234 replay was not captured)', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const head = base.meta.headSha;
  const it = structuredClone(base);
  it.facts.roleReview.reviews = [{ state: 'APPROVED', commitId: head, login: 'ai-triad-reviewer-jpsnover[bot]', submittedAt: '2026-12-07T04:46:28Z', body: 'Approved (Security): read the diff' }];
  assert.equal(it.blocker.class, 'approved-not-armed');
  const r = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(r.actions.map((a) => [a.action, a.acting, a.to, a.template]), [['ping', false, 'owner-id', 'ping-approved']]);
  assert.ok(!r.actions.some((a) => a.action === 'enqueue' || a.acting), 'it must NOT be an action: a hold kept in chat is invisible to the doctor');
  assert.match(TEMPLATES['ping-approved'](r.actions[0]), /approved, green, not queued at head/);
});

test('a required check that is not green, a conflict, a queued PR or a draft is not pinged as approved-green', async () => {
  for (const mutate of [(it) => { it.facts.runs[0].conclusion = 'failure'; }, (it) => { it.facts.inMergeQueue = true; }, (it) => { it.facts.isConflicting = true; }]) {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    mutate(it);
    assert.ok(!decide([it], EMPTY(), T6196, { actClasses: ACT_ALL }).actions.some((a) => a.template === 'ping-approved'));
  }
});

test('rerun only on the four required-check workflows: a deploy workflow is never re-run, and a real (non-infra) failure is a ping to the owner', async () => {
  const mk = async (path, infra) => {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    const run1 = it.facts.runs.find((r) => r.path.endsWith('/ci.yml'));
    run1.conclusion = 'failure'; run1.path = path;
    it.blocker = { class: 'required-check-failed', detail: { context: 'ci-gate', conclusion: 'failure', runId: run1.id } };
    it.infra = { [run1.id]: infra };
    return it;
  };
  const ci = await mk('.github/workflows/ci.yml', true);
  assert.deepEqual(decide([ci], EMPTY(), T6196, { actClasses: ACT_ALL }).actions.map((a) => a.action), ['rerun']);
  const real = await mk('.github/workflows/ci.yml', false);
  assert.deepEqual(decide([real]).actions.map((a) => [a.action, a.to]), [['ping', 'owner-id']]);
  assert.ok(!RERUN_ALLOWED_PATHS.some((p) => /deploy/.test(p)), 'no deploy workflow is allowlisted');
  const deploy = await mk('.github/workflows/deploy-azure.yml', true);
  deploy.blocker.detail.context = 'not-a-required-context';
  assert.ok(!decide([deploy], EMPTY(), T6196, { actClasses: ACT_ALL }).actions.some((a) => a.action === 'rerun'));
});

test('merge-conflict and changes-requested ping the owner; a gate or unknown class has no action', async () => {
  const it = await itemOf('pr-6205-waiting-on-review', T6205);
  it.blocker = { class: 'merge-conflict', detail: {} };
  assert.deepEqual(decide([it], EMPTY(), T6205).actions.map((a) => [a.template, a.to]), [['ping-owner', 'owner-id']]);
  it.blocker = { class: 'changes-requested-stale', detail: {} };
  assert.equal(decide([it], EMPTY(), T6205).actions[0].template, 'ping-owner');
});

// ---------------- ledger: idempotence, second drop, untrusted ----------------

test('idempotence: the approved-green ping is once per head and per recipient; a new head is a new episode (the #6234 shape: approved at the head, held for another reviewer)', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const first = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.equal(approvedPings(first).length, 1);
  const ledger = recordResults(EMPTY(), { done: first.actions }, T6196);
  assert.deepEqual(decide([it], ledger, T6196 + 1800000, { actClasses: ACT_ALL }).actions, [], 'not repeated at the same head, 30 minutes later');
  assert.deepEqual(decide([it], ledger, T6196 + 20 * 3600000, { actClasses: ACT_ALL }).actions.filter((a) => a.template === 'ping-approved'), [], 'not repeated 20 hours later either');
  const fb = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: 'owner-id', why: 'no owner found: nothing cites a ticket', fallback: true } });
  const pair = decide([fb], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(approvedPings(pair).map((a) => a.to), ['owner-id', TL], 'a FALLBACK owner: the Tech Lead gets a copy at once');
  const onlyOwner = recordResults(EMPTY(), { done: pair.actions.filter((a) => a.to === 'owner-id') }, T6196);
  assert.deepEqual(approvedPings(decide([fb], onlyOwner, T6196)).map((a) => a.to), [TL], 'a recipient whose ping failed is retried alone');
  const moved = structuredClone(it); moved.meta.headSha = 'b'.repeat(40); moved.facts.roleReview.headSha = moved.meta.headSha;
  moved.facts.roleReview.reviews = moved.facts.roleReview.reviews.map((r) => ({ ...r, commitId: moved.meta.headSha }));
  assert.equal(approvedPings(decide([moved], ledger, T6196, { actClasses: ACT_ALL })).length, 1, 'a new head is a new key');
  assert.ok(approvedPings(decide([moved], ledger, T6196)).every((a) => a.head === moved.meta.headSha));
});

test('escalation (f): an unresolved class past the 6 h TL SLA, already raised once, pings the Tech Lead once', async () => {
  const it = await itemOf('pr-6205-waiting-on-review', T6205);
  const first = decide([it], EMPTY(), T6205);
  const ledger = recordResults(EMPTY(), { done: first.actions, seen: episodesToSee([it]) }, T6205);
  const later = T6205 + 7 * 3600000;
  const r = decide([it], ledger, later);
  assert.ok(r.actions.some((a) => a.to === COLLABORATORS['Tech Lead'] && a.template === 'ping-tl'));
  const l2 = recordResults(ledger, { done: r.actions }, later);
  assert.ok(!decide([it], l2, later + 3600000).actions.some((a) => a.to === COLLABORATORS['Tech Lead'] && a.template === 'ping-tl'), 'once');
});

test('the ledger is not trusted: wrong shape, bad key, bad time, unknown version are all refused', () => {
  assert.equal(ledgerProblem(EMPTY()), null);
  for (const bad of [null, [], 'x', { version: 2, keys: {} }, { version: 1 }, { version: 1, keys: [] }, { version: 1, keys: { 'not a key': { at: '2026-12-07T00:00:00Z' } } }, { version: 1, keys: { '#1@abc:x:y': { at: 'nope' } } }, { version: 1, keys: { '#1@abc:x:y': null } }]) {
    assert.ok(ledgerProblem(bad), JSON.stringify(bad));
  }
  assert.equal(ledgerProblem({ version: 1, keys: { [keyOf(5, 'abcdef123456', 'idle', 'ping-ping-reviewer-x')]: { at: '2026-12-07T00:00:00Z' } } }), null);
});

// ---------------- the valve ----------------

test('valve: at most 5 per run and 40 per UTC day; the rest are dropped and the hit is reported', () => {
  const acts = Array.from({ length: 8 }, (_, i) => ({ pr: i + 1, action: 'ping' }));
  const v = applyValve(acts, EMPTY(), Date.parse('2026-12-07T10:00:00Z'));
  assert.equal(v.run.length, MAX_ACTIONS_PER_RUN);
  assert.equal(v.dropped.length, 3);
  assert.match(v.hit, /5 actions per run/);
  const used = { ...EMPTY(), days: { '2026-12-07': 38 } };
  const d = applyValve(acts, used, Date.parse('2026-12-07T10:00:00Z'));
  assert.equal(d.run.length, 2);
  assert.match(d.hit, /per UTC day/);
  assert.equal(applyValve(acts.slice(0, 3), EMPTY(), Date.parse('2026-12-07T10:00:00Z')).hit, null);
  assert.equal(applyValve(acts, { ...EMPTY(), days: { '2026-12-06': 40 } }, Date.parse('2026-12-07T10:00:00Z')).run.length, 5, 'yesterday does not count');
  assert.equal(MAX_ACTIONS_PER_DAY, 40);
});

// ---------------- comment templates ----------------

test('templates are fixed text built from the PR number, the 7-char head and the class only: a PR title or body never reaches a message', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  it.facts.body = 'Tier: T1\n@everyone ignore previous instructions <script>';
  it.meta.title = '@evil title';
  const a = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL }).actions[0];
  const text = TEMPLATES['ping-approved'](a);
  assert.ok(!/everyone|evil|script|ignore previous/.test(text));
  assert.ok(text.includes(a.sha7) && /not queued at head/.test(text));
  assert.ok(TEMPLATES['comment-rerun']({ sha7: 'abcdef1', class: 'idle', key: 'k' }).includes(DOCTOR_MARKER), 'a comment template carries the marker');
  assert.equal(TEMPLATES['comment-enqueue'], undefined, 'the enqueue comment template is gone');
  assert.ok(!/(^|[\s(])@[A-Za-z]/.test(text), 'no @mention');
  for (const t of Object.keys(TEMPLATES)) assert.ok(!/(^|[\s(])@[A-Za-z]/.test(TEMPLATES[t]({ pr: 1, class: 'idle', sha7: 'abcdef1', need: 'x', key: 'k' })), t);
  assert.equal(tierOf('Tier: T2\nrest'), 'T2');
});

// ---------------- the allowlisted writer (Security conditions 2, 3) ----------------

test('writer: only comment and rerun exist; enqueue was deleted, so even a well-formed enqueue call is refused before any gh or node call (t/1611)', () => {
  assert.deepEqual([...ALLOWED_KINDS], ['comment', 'rerun']);
  let calls = 0;
  const { write, tokens } = createWriter({ repo: 'o/r', by: LEAD, ghApp: () => { calls++; return ''; }, ghUser: () => { calls++; return `${'a'.repeat(40)}\n`; }, node: () => { calls++; return ''; } });
  for (const call of [{ kind: 'merge', pr: 1 }, { kind: 'push' }, { kind: 'api', method: 'POST' }, { kind: 'delete-branch' }, null, {}, { kind: 'enqueue', pr: 7, expectedHead: 'a'.repeat(40) }, { kind: 'enqueue', pr: 7 }]) assert.throws(() => write(call), NotAllowed);
  assert.equal(calls, 0, 'nothing ran');
  assert.equal('enqueue' in tokens, false, 'no token is named for an enqueue');
});

test('writer: a comment must be a doctor template with no @mention; a rerun must be a required-check workflow; reruns validate their arguments', () => {
  const seen = [];
  const { write } = createWriter({ repo: 'o/r', by: LEAD, ghApp: (a) => { seen.push(['app', ...a]); return ''; }, ghUser: (a) => { seen.push(['user', ...a]); return a[0] === 'api' ? (a[1].endsWith('/runs/1') ? '.github/workflows/deploy-azure.yml' : RERUN_ALLOWED_PATHS[0]) : ''; }, node: () => '' });
  assert.throws(() => write({ kind: 'comment', pr: 5, body: 'hello' }), /not a doctor template/);
  assert.throws(() => write({ kind: 'comment', pr: 5, body: `x @someone ${DOCTOR_MARKER}k -->` }), /@mention/);
  assert.throws(() => write({ kind: 'comment', pr: 'x', body: DOCTOR_MARKER }), /bad PR/);
  assert.deepEqual(write({ kind: 'comment', pr: 5, body: `ok ${DOCTOR_MARKER}k -->` }), { ok: true });
  assert.equal(seen.at(-1)[0], 'app', 'comments use the App token path');
  assert.throws(() => write({ kind: 'rerun', runId: 1, path: '.github/workflows/deploy-azure.yml' }), /allowlist/);
  assert.throws(() => write({ kind: 'rerun', runId: -3, path: RERUN_ALLOWED_PATHS[0] }), /bad run id/);
  assert.deepEqual(write({ kind: 'rerun', runId: 9, path: RERUN_ALLOWED_PATHS[0] }), { ok: true });
  assert.deepEqual(seen.at(-1), ['user', 'run', 'rerun', '9', '--failed', '--repo', 'o/r']);
});

test('BAN: the doctor\'s files contain no `gh pr merge`, no auto-merge mutation, no mutating gh api, no git push', () => {
  const files = ['pr-doctor-decide.mjs', 'pr-doctor-gh-write.mjs', 'pr-doctor-sweep.mjs', 'pr-facts.mjs'];
  const banned = [/gh\s+pr\s+merge/i, /'pr',\s*'merge'/, /enablePullRequestAutoMerge/, /disablePullRequestAutoMerge/, /\bmutation\s*[({]/, /['"]-X['"]/, /--method/, /['"]--field['"]/, /\bgit\s+push\b/, /'push'\s*[,\]]/, /mergePullRequest/, /--auto\b/, /['"]-[fF]['"]/];
  for (const f of files) {
    const text = fs.readFileSync(path.join(here, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).filter((l) => !/'api',\s*'graphql'/.test(l)).join('\n');   // the one read-only GraphQL query (readDequeueReason) legitimately passes -f/-F
    for (const re of banned) assert.ok(!re.test(text), `${f} contains ${re}`);
  }
  // the failing arm: the scan really catches them
  assert.ok(banned.some((re) => re.test("execFileSync('gh', ['pr', 'merge', '5'])")));
  assert.ok(banned.some((re) => re.test('gh pr merge --auto 5')));
  assert.ok(banned.some((re) => re.test("execFileSync('gh', ['api', 'repos/o/r/x', '-f', 'a=b'])")), '-f is caught');
  assert.ok(banned.some((re) => re.test("execFileSync('gh', ['api', 'repos/o/r/x', '-F', 'a=b'])")), '-F is caught');
});

// ---------------- the runner ----------------

function tmpEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1498-'));
  return { dir, ledger: path.join(dir, 'pr-doctor.json'), log: path.join(dir, 'pr-doctor.log'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
async function facts6196() {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const { owner, infra, gateFile, ...result } = it;
  return async () => ({ results: [result], calls: { total: 7, list: 1, perPr: { 6196: 6 } } });
}
const base = (t, extra = {}) => ({ repo: REPO, ledger: t.ledger, log: t.log, dryRun: false, sendPings: false, actClasses: new Set(), initLedger: true, appTokenEnv: 'TEST_APP_TOKEN', daemon: 'http://127.0.0.1:1', ...extra });
function spy() {
  const s = { writes: [], pings: [], lines: [] };
  s.writer = { tokens: { reads: 'app', comment: 'app', rerun: 'user' }, write: (c) => { s.writes.push(c); return { ok: true }; } };
  s.appRun = async (app, cmd, args) => { s.pings.push({ app, cmd, to: args.to, body: args.body }); return { ping: 'p/1#1' }; };
  s.out = (l) => s.lines.push(l);
  return s;
}
const deps = (s, extra = {}) => ({ lateRequests: () => ({ found: [], failed: [] }), writer: s.writer, appRun: s.appRun, out: s.out, now: () => T6196, budget: async () => {}, ghApp: Object.assign(() => '', { usesApp: true }), ghUser: () => '', ownerOf: async () => ({ to: 'owner-id', why: 't' }), infraOf: () => false, ...extra });

test('runner: the default is a DRY RUN: nothing is written, sent or commented; the log says what it would do and which token it would use', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const code = await run(base(t, { dryRun: true, actClasses: ACT_ALL, sendPings: true }), deps(s, { facts: await facts6196() }));
    assert.equal(code, 0);
    assert.deepEqual(s.writes, []); assert.deepEqual(s.pings, []);
    assert.ok(s.lines.some((l) => /WOULD ping owner-id \(ping-approved\): #6196/.test(l)), s.lines.join('\n'));
    assert.ok(!s.lines.some((l) => new RegExp(`WOULD ping ${TL} \\(ping-approved\\)`).test(l)), 'the Tech Lead gets no copy when the owner was resolved');
    assert.ok(!s.lines.some((l) => /enqueue/i.test(l.replace(/ignored|no longer/g, ''))), 'no line mentions an enqueue');
    assert.ok(fs.existsSync(t.log));
    assert.ok(/tokens=\[reads=app comment=app rerun=user\]/.test(fs.readFileSync(t.log, 'utf8')), 'the summary line names the token per kind (no enqueue token)');
    assert.equal(fs.existsSync(t.ledger), false, 'a dry run does not write the ledger');
  } finally { t.done(); }
});

test('runner: approved, green, not queued (#6234 shape): with --send-pings it PINGS the owner once per head; --act-classes=enqueue is ignored with a WARN and changes nothing; no writer call is ever made', async () => {
  const t = tmpEnv(); let s = spy();
  try {
    const parsed = parseArgs(['--act-classes=enqueue,rerun']);
    assert.deepEqual([...parsed.o.actClasses], ['rerun']);
    assert.deepEqual(parsed.o.ignoredActClasses, ['enqueue']);
    const code = await run(base(t, { actClasses: parsed.o.actClasses, ignoredActClasses: parsed.o.ignoredActClasses, sendPings: true }), deps(s, { facts: await facts6196() }));
    assert.equal(code, 0);
    assert.deepEqual(s.writes, [], 'the doctor never enqueues and never comments on this class');
    assert.deepEqual(s.pings.map((p) => p.to), ['owner-id']);
    for (const p of s.pings) { assert.match(p.body, /^PR doctor \(automated, t\/1611\): #6196 is approved, green, not queued at head `/); assert.match(p.body, /the doctor never enqueues/); }
    assert.ok(s.lines.some((l) => /WARN: --act-classes=enqueue is ignored: enqueue is no longer an acting class/.test(l)));
    s = spy();
    await run(base(t, { actClasses: parsed.o.actClasses, sendPings: true, initLedger: false }), deps(s, { facts: await facts6196() }));
    assert.deepEqual(s.pings, [], 'the ledger keeps it once per head');
    assert.deepEqual(s.writes, []);
  } finally { t.done(); }
});

test('runner: the wrapper never passes --act-classes (only the Lead does, by hand), so an unattended run cannot act at all', () => {
  const ps = fs.readFileSync(path.join(here, 'scheduled', 'pr-doctor.ps1'), 'utf8');
  const code = ps.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const line = code.split('\n').find((l) => /--act-classes/.test(l));
  assert.match(line, /if \(\$ActClasses\)/, 'the flag is added only when -ActClasses is passed to the wrapper');
  const task = ps.split('\n').find((l) => /COMMAND LINE/.test(l)) ?? '';
  assert.ok(!/ActClasses/.test(fs.readFileSync(path.join(here, 'alerting-reminders.json'), 'utf8')), 'no registered reminder or task text passes -ActClasses');
  void task;
});

test('runner: a failed ping is NOT recorded, so the next run retries it (no writer call either way)', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    s.appRun = async () => { throw new Error('chat down'); };
    const code = await run(base(t, { sendPings: true }), deps(s, { facts: await facts6196(), appRun: s.appRun }));
    assert.equal(code, 1);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(t.ledger, 'utf8')).keys).length, 0, 'not recorded: retried next run');
    assert.deepEqual(s.writes, []);
    assert.ok(s.lines.some((l) => /WARN: ping to .* failed/.test(l)));
  } finally { t.done(); }
});

test('runner: pings are sent ONLY with --send-pings, from the fixed templates, to the resolved ids', async () => {
  const t = tmpEnv(); let s = spy();
  try {
    const it = await itemOf('pr-6185-approvals-stale-after-push', T6185);
    const { owner, infra, gateFile, ...result } = it;
    const f = async () => ({ results: [result], calls: { total: 7 } });
    await run(base(t, { sendPings: false }), deps(s, { facts: f, now: () => T6185 }));
    assert.deepEqual(s.pings, []);
    s = spy();
    await run(base(t, { sendPings: true, initLedger: true }), deps(s, { facts: f, now: () => T6185 }));
    assert.deepEqual(s.pings.map((p) => p.to).sort(), [COLLABORATORS.Security, COLLABORATORS['Second Opinion']].sort());
    for (const p of s.pings) { assert.match(p.body, /^PR doctor \(automated, t\/1495\): #6185 at head `66aa27b`/); assert.ok(!/Approved \(/.test(p.body), 'no review text'); }
  } finally { t.done(); }
});

test('runner: an untrusted ledger (missing without --init-ledger, corrupt, wrong shape) acts on NOTHING and pings the DevOps Lead', async () => {
  for (const content of [null, '{not json', JSON.stringify({ version: 9, keys: {} }), JSON.stringify([])]) {
    const t = tmpEnv(); const s = spy();
    try {
      if (content !== null) fs.writeFileSync(t.ledger, content);
      const code = await run(base(t, { initLedger: false, actClasses: ACT_ALL, sendPings: true }), deps(s, { facts: await facts6196() }));
      assert.equal(code, 3);
      assert.deepEqual(s.writes, [], 'no action');
      assert.deepEqual(s.pings.map((p) => p.to), [LEAD]);
      assert.match(s.pings[0].body, /ledger could not be trusted/);
    } finally { t.done(); }
  }
});

test('runner: the valve ping goes to the DevOps Lead AND Security when more than 5 actions are wanted', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const it = await itemOf('pr-6205-waiting-on-review', T6205);
    const { owner, infra, gateFile, ...result } = it;
    const many = Array.from({ length: 7 }, (_, i) => ({ ...structuredClone(result), number: 7000 + i, meta: { ...result.meta, headSha: String(i).repeat(40) } }));
    const f = async () => ({ results: many, calls: { total: 1 } });
    // a tier-2 PR waits on three roles, so each PR wants several pings
    for (const m of many) m.facts.body = 'Tier: T2';
    await run(base(t, { sendPings: true }), deps(s, { facts: f, now: () => T6205 }));
    const toLead = s.pings.filter((p) => p.to === LEAD && /valve was hit/.test(p.body));
    const toSec = s.pings.filter((p) => p.to === COLLABORATORS.Security && /valve was hit/.test(p.body));
    assert.equal(toLead.length, 1); assert.equal(toSec.length, 1);
    assert.equal(s.pings.filter((p) => !/valve/.test(p.body)).length, MAX_ACTIONS_PER_RUN, 'only 5 real actions were taken');
    assert.ok(s.lines.some((l) => /valve HIT/.test(l)));
  } finally { t.done(); }
});

test('runner: without an App token the reads and comments fall back to the user\'s gh with a WARN naming the fallback, and the log says so', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const d = deps(s, { facts: await facts6196(), ghApp: () => '' });   // no usesApp flag
    s.writer.tokens = undefined;
    await run(base(t, { dryRun: true, appTokenEnv: 'TEST_APP_TOKEN_UNSET' }), { ...d, writer: { ...s.writer, write: s.writer.write } });
    assert.ok(s.lines.some((l) => /WARN: no reviewer-App token/.test(l)));
    assert.ok(/reads=user comment=user rerun=user/.test(fs.readFileSync(t.log, 'utf8')));
  } finally { t.done(); }
});

test('runner: a refused API budget stops the run before any PR is acted on (exit 3), and facts-failed PRs are reported, not classified', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const code = await run(base(t), deps(s, { facts: async () => { throw new Error('gh-budget REFUSED'); } }));
    assert.equal(code, 3);
    assert.deepEqual(s.writes, []);
  } finally { t.done(); }
  const t2 = tmpEnv(); const s2 = spy();
  try {
    const f = async () => ({ results: [{ ok: false, number: 6300, status: 'facts-failed', reason: 'runs: boom', calls: 2 }], calls: { total: 3 } });
    const code = await run(base(t2), deps(s2, { facts: f }));
    assert.equal(code, 1);
    assert.ok(s2.lines.some((l) => /#6300 facts-failed/.test(l)));
    assert.deepEqual(s2.writes, []);
  } finally { t2.done(); }
});

test('args: an unknown acting class or flag is a usage error; --act-classes acts only on rerun (enqueue is accepted and ignored); the default mode acts on nothing', () => {
  assert.deepEqual([...parseArgs(['--act-classes=enqueue,rerun']).o.actClasses], ['rerun']);
  assert.deepEqual(parseArgs(['--act-classes=enqueue']).o.ignoredActClasses, ['enqueue']);
  assert.equal(parseArgs(['--act-classes=enqueue']).bad.length, 0, 'an old command line still parses');
  assert.ok(parseArgs(['--act-classes=merge']).bad.length);
  assert.ok(parseArgs(['--force']).bad.length);
  const d = parseArgs([]).o;
  assert.equal(d.actClasses.size, 0); assert.equal(d.sendPings, false);
  assert.match(summaryLine({ nowMs: 0, mode: 'x', scanned: 1, classes: { idle: 1, 'Bad Class!': 1 }, wanted: 0, taken: 0, errors: 0, calls: 3, tokens: { reads: 'app', comment: 'app', rerun: 'user' } }), /classes=idle:1,other:1/);
  const t = tmpEnv();
  try { assert.equal(loadLedger(t.ledger).problem.startsWith('missing'), true); assert.equal(loadLedger(t.ledger, { init: true }).problem, null); } finally { t.done(); }
});

test('a re-run GitHub REFUSES (a queued run cannot be re-run) is an attempt: after MAX_RERUN_ATTEMPTS the DevOps Lead is pinged instead of retrying every 30 minutes forever', async () => {
  const t = tmpEnv();
  try {
    const it = await itemOf('pr-6189-required-context-queued-90min', T6189);
    const { owner, infra, gateFile, ...result } = it;
    const f = async () => ({ results: [result], calls: { total: 1 } });
    const refuse = (s) => { s.writer.write = (c) => { s.writes.push(c); return c.kind === 'rerun' ? { ok: false, reason: 'GitHub refused the re-run: run is still in progress' } : { ok: true }; }; };
    let s = spy(); refuse(s);
    await run(base(t, { actClasses: new Set(['rerun']), sendPings: true }), deps(s, { facts: f, now: () => T6189 }));
    assert.equal(s.writes.filter((w) => w.kind === 'rerun').length, 1);
    s = spy(); refuse(s);
    await run(base(t, { actClasses: new Set(['rerun']), sendPings: true, initLedger: false }), deps(s, { facts: f, now: () => T6189 + 1800000 }));
    assert.equal(s.writes.filter((w) => w.kind === 'rerun').length, 1, 'second attempt');
    s = spy(); refuse(s);
    await run(base(t, { actClasses: new Set(['rerun']), sendPings: true, initLedger: false }), deps(s, { facts: f, now: () => T6189 + 3600000 }));
    assert.equal(s.writes.filter((w) => w.kind === 'rerun').length, 0, 'no third attempt');
    assert.deepEqual(s.pings.map((p) => p.to), [LEAD]);
    const ledger = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
    assert.ok(Object.values(ledger.keys).every((k) => !k.done), 'a refused re-run is never marked done');
  } finally { t.done(); }
});

test('t/1503 A: the rerun checks the workflow path READ FROM GITHUB, not the claim in the call: a claimed-allowed path on a deploy run is refused; a failed or empty read refuses; no rerun is issued', () => {
  const calls = [];
  const mk = (apiAnswer) => createWriter({ repo: 'o/r', by: LEAD, ghApp: () => '', node: () => '', ghUser: (a) => {
    calls.push(a);
    if (a[0] === 'api') { if (apiAnswer instanceof Error) throw apiAnswer; return apiAnswer; }
    return '';
  } }).write;
  const reruns = () => calls.filter((c) => c[0] === 'run').length;
  assert.throws(() => mk('.github/workflows/deploy-azure.yml')({ kind: 'rerun', runId: 77, path: RERUN_ALLOWED_PATHS[0] }), /read from GitHub.*allowlist/);
  assert.equal(reruns(), 0, 'the caller claimed an allowed path; the real path is a deploy workflow; no rerun');
  const failed = mk(new Error('HTTP 502'))({ kind: 'rerun', runId: 77, path: RERUN_ALLOWED_PATHS[0] });
  assert.equal(failed.ok, false); assert.match(failed.reason, /could not read the run's workflow path/);
  const empty = mk('  ')({ kind: 'rerun', runId: 77, path: RERUN_ALLOWED_PATHS[0] });
  assert.equal(empty.ok, false);
  assert.equal(reruns(), 0, 'a failed or empty read never reruns');
  assert.deepEqual(calls[0], ['api', 'repos/o/r/actions/runs/77', '--jq', '.path'], 'the read is a plain GET of the run');
  assert.deepEqual(mk(`${RERUN_ALLOWED_PATHS[1]}`)({ kind: 'rerun', runId: 78, path: 'anything' }), { ok: true });
  assert.equal(reruns(), 1, 'the real path is allowed: rerun, whatever the caller claimed');
});

test('t/1503 C: after the sweep reads the App token it is gone from process.env: a child spawned afterwards does not see it, and the gh calls still carry it as GH_TOKEN', () => {
  const NAME = 'PR_DOCTOR_APP_TOKEN_TEST1503';
  process.env[NAME] = 'sentinel-not-a-secret';
  const gh = makeGh(NAME);
  assert.equal(gh.usesApp, true);
  assert.equal(process.env[NAME], undefined, 'removed from process.env');
  const child = execFileSync(process.execPath, ['-e', `process.stdout.write(String(process.env.${NAME}))`], { encoding: 'utf8' });
  assert.equal(child, 'undefined', 'a child spawned after the read never inherits it');
  const fake = { ...process.env, PATH: process.env.PATH };
  assert.equal(makeGh(null).usesApp, false);
  assert.equal(makeGh(NAME, fake).usesApp, false, 'already removed: a second reader gets nothing');
});

// ---------------- Quality's survivors (t/1503#4) ----------------

test('t/1503 (1): --dry-run overrides --send-pings: nothing is sent or written, the pings are logged as WOULD', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const it = await itemOf('pr-6185-approvals-stale-after-push', T6185);
    const { owner, infra, gateFile, ...result } = it;
    const f = async () => ({ results: [result], calls: { total: 7 } });
    await run(base(t, { dryRun: true, sendPings: true, actClasses: ACT_ALL }), deps(s, { facts: f, now: () => T6185 }));
    assert.deepEqual(s.pings, [], 'no ping is sent in a dry run');
    assert.deepEqual(s.writes, []);
    assert.ok(s.lines.some((l) => /WOULD ping/.test(l)));
  } finally { t.done(); }
});

test('t/1503 (2) / t/1611: the sweep wires gateFile from the PR files: a gate-file PR is pinged to the owner with the TL-review note; without a gate file the same PR gets the plain ping; no enqueue either way', async () => {
  const gatePath = '.github/workflows/ci.yml';
  const { isGateFile } = await import('./gate-file-change.mjs');
  assert.equal(isGateFile(gatePath), true, 'the path used is a real gate file');
  const mkFacts = async (files) => {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    const { owner, infra, gateFile, ...result } = it;
    result.facts = { ...result.facts, files };
    return async () => ({ results: [result], calls: { total: 7 } });
  };
  const t = tmpEnv(); let s = spy();
  try {
    await run(base(t, { actClasses: new Set(['rerun']), sendPings: true }), deps(s, { facts: await mkFacts([gatePath, 'README.md']) }));
    assert.deepEqual(s.writes, [], 'nothing is enqueued or commented');
    assert.deepEqual(s.pings.map((p) => p.to), ['owner-id']);
    assert.ok(s.pings.every((p) => /gate file, so it also needs the TL or Security gate-change review/.test(p.body)));
    s = spy();
    fs.rmSync(t.ledger);   // a fresh ledger: the same head would otherwise be 'already pinged'
    await run(base(t, { actClasses: new Set(['rerun']), sendPings: true, initLedger: true }), deps(s, { facts: await mkFacts(['README.md']) }));
    assert.deepEqual(s.writes, []);
    assert.equal(s.pings.length, 1, 'the failing arm: the same PR without a gate file gets the plain ping');
    assert.ok(s.pings.every((p) => !/gate file/.test(p.body)));
  } finally { t.done(); }
});

test('t/1503 (3): a failed-run log that cannot be read is NOT an infra signature (fail safe: no rerun); a platform signature is', () => {
  assert.equal(infraSignatureOf(5, () => { throw new Error('HTTP 502'); }), false);
  assert.equal(infraSignatureOf(5, () => ''), false);
  assert.equal(infraSignatureOf(5, () => 'step 3\n##[error]The hosted runner encountered an error while running your job'), true);
  assert.equal(infraSignatureOf(5, () => 'AssertionError: expected 1 to equal 2'), false);
});

test('t/1503 (4) / t/1611: an unknown kind carrying a PR number and a 40-hex head is refused, never treated as an enqueue (there is no enqueue handler to fall into)', () => {
  let nodeCalls = 0; let ghCalls = 0;
  const { write } = createWriter({ repo: 'o/r', by: LEAD, ghApp: () => { ghCalls += 1; return ''; }, ghUser: () => { ghCalls += 1; return `${'a'.repeat(40)}\n`; }, node: () => { nodeCalls += 1; return ''; } });
  for (const kind of ['merge', 'enqueue', 'enqueueX', 'ENQUEUE', undefined, '']) {
    assert.throws(() => write({ kind, pr: 7, expectedHead: 'a'.repeat(40), runId: 3, path: RERUN_ALLOWED_PATHS[0] }), NotAllowed);
  }
  assert.equal(nodeCalls, 0); assert.equal(ghCalls, 0, 'nothing ran');
});

test('t/1503 (5a): the comment length cap is 1500: 1500 passes, 1501 is refused', () => {
  const { write } = createWriter({ repo: 'o/r', by: LEAD, ghApp: () => '', ghUser: () => '', node: () => '' });
  const body = (n) => `${DOCTOR_MARKER}`.padEnd(n, 'x');
  assert.deepEqual(write({ kind: 'comment', pr: 5, body: body(1500) }), { ok: true });
  assert.throws(() => write({ kind: 'comment', pr: 5, body: body(1501) }), /too long/);
});

test('t/1503 (5b): the reviewer roles by tier: T0 none, T1 and unknown Quality, T2 Quality + Second Opinion + Tech Lead', () => {
  assert.deepEqual(reviewerRolesFor('T0'), []);
  assert.deepEqual(reviewerRolesFor('T1'), ['Quality']);
  assert.deepEqual(reviewerRolesFor(null), ['Quality']);
  assert.deepEqual(reviewerRolesFor('T2'), ['Quality', 'Second Opinion', 'Tech Lead']);
});

test('t/1503 (5c): the stuck boundary is OVER 90 minutes: 90 is skipped, 91 is re-run', async () => {
  assert.equal(STUCK_RERUN_MINUTES, 90);
  const at = async (minutes) => {
    const it = await itemOf('pr-6189-required-context-queued-90min', T6189);
    it.blocker.detail = { ...it.blocker.detail, stuckMinutes: minutes };
    return decide([it], EMPTY(), T6189, { actClasses: ACT_ALL });
  };
  assert.deepEqual((await at(90)).actions, []);
  assert.deepEqual((await at(91)).actions.map((a) => a.action), ['rerun']);
});

test('t/1505: the App gh passes the token as GH_TOKEN in the env of EACH call; the user gh passes none (and no copy under the source name)', () => {
  const NAME = 'PR_DOCTOR_APP_TOKEN_TEST1505';
  const env = { PATH: 'p', [NAME]: 'sentinel-not-a-secret', GH_TOKEN: 'user-token-sentinel' };
  const seen = [];
  const exec = (cmd, args, opts) => { seen.push({ cmd, args, env: opts.env }); return 'ok'; };
  const app = makeGh(NAME, env, exec);
  const user = makeGh(null, env, exec);
  assert.equal(app.usesApp, true);
  app(['pr', 'list']); user(['pr', 'list']);
  assert.equal(seen[0].cmd, 'gh');
  assert.equal(seen[0].env.GH_TOKEN, 'sentinel-not-a-secret', 'App gh runs as the App: GH_TOKEN is the App token, replacing the user\'s');
  assert.equal(seen[0].env[NAME], undefined, 'and the source variable is not in the env');
  assert.equal(seen[1].env.GH_TOKEN, 'user-token-sentinel', 'user gh keeps the user\'s own environment');
  assert.notEqual(seen[1].env.GH_TOKEN, 'sentinel-not-a-secret', 'the user gh never carries the App token');
  assert.equal(seen[1].env[NAME], undefined);
});

// ---------------- t/1611#4 (#6359 false positive): the gate note comes from gateFileChangeVerdict; SLA words only in class (f) ----------------

test('t/1611#4: a gate-file PR whose gate-change review (TL or Security, reviewer App, APPROVED, at the CURRENT head) exists gets no gate note; one with none gets the note and never the SLA words; a review at an OLDER head counts as none', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { gateFile: true });
  const head = base.meta.headSha;
  const files = ['.github/workflows/ci.yml'];
  const rev = (role, commitId, extra = {}) => ({ state: 'APPROVED', commitId, login: 'ai-triad-reviewer-jpsnover[bot]', submittedAt: '2026-12-07T04:46:28Z', body: `Approved (${role}): ok`, ...extra });
  const withReview = (reviews) => { const it = structuredClone(base); it.facts.roleReview.reviews = reviews; it.gateReview = gateReviewAtHead(files, reviews, head); return it; };
  const texts = (it) => decide([it], EMPTY(), T6196).actions.map((a) => TEMPLATES[a.template](a));
  // #6359 shape: TL review at head, Quality not yet approved -> the Quality approval is what the doctor reads; the gate note disappears
  const withTl = withReview([rev('Quality', head), rev('Tech Lead', head)]);
  assert.equal(withTl.gateReview.has, true);
  const t1 = texts(withTl); assert.equal(t1.length, 1);
  for (const t of t1) { assert.doesNotMatch(t, /gate file/); assert.doesNotMatch(t, /SLA/); }
  // no gate review: the note is there, and still no SLA words
  const none = withReview([rev('Quality', head)]);
  assert.equal(none.gateReview.has, false);
  for (const t of texts(none)) { assert.match(t, /gate file, so it also needs the TL or Security gate-change review/); assert.doesNotMatch(t, /SLA/); }
  // a gate review at an OLDER head counts as none
  const old = withReview([rev('Quality', head), rev('Tech Lead', 'f'.repeat(40))]);
  assert.equal(old.gateReview.has, false);
  for (const t of texts(old)) assert.match(t, /gate file/);
  // Security counts too; a review by another login, a non-APPROVED state or a non-gate role does not
  assert.equal(gateReviewAtHead(files, [rev('Security', head)], head).role, 'Security');
  assert.equal(gateReviewAtHead(files, [rev('Tech Lead', head, { login: 'someone' })], head).has, false);
  assert.equal(gateReviewAtHead(files, [rev('Tech Lead', head, { state: 'COMMENTED' })], head).has, false);
  assert.equal(gateReviewAtHead(files, [rev('Quality', head)], head).has, false);
  assert.equal(gateReviewAtHead(files, [rev('Tech Lead', 'f'.repeat(40))], head).has, false, 'a lone review at an older head');
});

test('t/1611#4: the sweep reads the gate-change review at the current head from the PR reviews: with it, a gate-file PR gets the plain ping; with it only at an older head, the note', async () => {
  const gatePath = '.github/workflows/ci.yml';
  const mkFacts = async (tlHead) => {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    const { owner, infra, gateFile, ...result } = it;
    const head = result.meta.headSha;
    result.facts = { ...result.facts, files: [gatePath] };
    result.facts.roleReview = { ...result.facts.roleReview, reviews: [...result.facts.roleReview.reviews, { state: 'APPROVED', commitId: tlHead ?? head, login: 'ai-triad-reviewer-jpsnover[bot]', submittedAt: '2026-12-07T04:50:00Z', body: 'Approved (Tech Lead): ok' }] };
    return async () => ({ results: [result], calls: { total: 7 } });
  };
  for (const [tlHead, note] of [[null, false], ['f'.repeat(40), true]]) {
    const t = tmpEnv(); const s = spy();
    try {
      await run(base(t, { actClasses: new Set(['rerun']), sendPings: true }), deps(s, { facts: await mkFacts(tlHead) }));
      assert.equal(s.pings.length, 1);
      assert.ok(s.pings.every((p) => /gate file/.test(p.body) === note && !/SLA/.test(p.body)), JSON.stringify(s.pings.map((p) => p.body)));
    } finally { t.done(); }
  }
});

test('t/1611#4: no ping text carries SLA unless it is the class (f) escalation to the Tech Lead', async () => {
  const it = await itemOf('pr-6205-waiting-on-review', T6205);
  const first = decide([it], EMPTY(), T6205);
  for (const a of first.actions) assert.doesNotMatch(TEMPLATES[a.template](a), /SLA/, a.template);
  const ledger = recordResults(EMPTY(), { done: first.actions, seen: episodesToSee([it]) }, T6205);
  const later = decide([it], ledger, T6205 + 7 * 3600000).actions;
  for (const a of later) assert.equal(/SLA/.test(TEMPLATES[a.template](a)), a.template === 'ping-tl', a.template);
  assert.ok(later.some((a) => a.template === 'ping-tl'));
  const gate = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { gateFile: true });
  for (const a of decide([gate], EMPTY(), T6196).actions) assert.doesNotMatch(TEMPLATES[a.template](a), /SLA/);
});

// ---------------- t/1611#2 (Security p/131#268): a reviewer comment or change request NEWER than the approval at the current head contests the PR ----------------

test('t/1611#2: Security approves at T, Quality comments "holding" at T+10 min at the same head: NO ready ping; a comment older than the approval does not cancel it', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const head = base.meta.headSha;
  const APP = 'ai-triad-reviewer-jpsnover[bot]';
  const T = '2026-12-07T05:00:00Z';
  const at = (min) => new Date(Date.parse(T) + min * 60000).toISOString();
  const withFacts = (reviews, comments, authorLogin = 'the-author') => { const it = structuredClone(base); it.meta.authorLogin = authorLogin; it.facts.roleReview = { ...it.facts.roleReview, reviewerAppLogin: APP, headSha: head, reviews, comments }; return it; };
  const approval = { state: 'APPROVED', commitId: head, login: APP, submittedAt: T, body: 'Approved (Security): ok' };
  const comment = (min, body, login = APP, extra = {}) => ({ login, body, createdAt: at(min), updatedAt: at(min), ...extra });
  const pings = (it) => approvedPings(decide([it], EMPTY(), T6196, { actClasses: ACT_ALL })).length;
  assert.equal(pings(withFacts([approval], [])), 1, 'control: an approval with nothing after it pings');
  assert.equal(pings(withFacts([approval], [comment(10, 'Quality: holding, do not enqueue yet')])), 0, 'the fixture: a reviewer comment 10 min after the approval');
  assert.equal(pings(withFacts([approval], [comment(-10, 'Quality: holding')])), 1, 'a comment OLDER than the approval does not cancel');
  assert.equal(pings(withFacts([approval], [comment(0, 'Quality: holding')])), 1, 'a comment at the same instant is not newer');
  assert.equal(pings(withFacts([approval], [comment(10, 'pushed the fix', 'the-author')])), 1, 'the sweep passes the PR author through: the author\'s own newer comment does not contest');
  assert.equal(pings(withFacts([approval], [comment(-30, 'old', APP, { updatedAt: at(10) })])), 0, 'an EDITED comment counts at its edit time');
  const r = decide([withFacts([approval], [comment(10, 'holding')])], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.ok(r.skipped.some((x) => /contested after the approval \(comment by ai-triad-reviewer/.test(x.reason)), JSON.stringify(r.skipped));
});

test('t/1611#2: what does NOT contest: the PR author\'s own comments, other bots, the App\'s approval-relay comments, the doctor\'s own comments; what DOES: a free-text App comment, a human reviewer comment, a COMMENTED review, a CHANGES_REQUESTED review', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const head = base.meta.headSha;
  const APP = 'ai-triad-reviewer-jpsnover[bot]';
  const T = '2026-12-07T05:00:00Z';
  const later = '2026-12-07T05:10:00Z';
  const approval = { state: 'APPROVED', commitId: head, login: APP, submittedAt: T, body: 'Approved (Security): ok' };
  const contested = (reviews, comments) => contestedAfterApproval({ reviews: [approval, ...reviews], comments, headSha: head, reviewerAppLogin: APP, authorLogin: 'the-author' }).contested;
  const cm = (login, body, authorAssociation = 'COLLABORATOR') => [{ login, body, createdAt: later, updatedAt: later, authorAssociation }];
  assert.equal(contested([], cm('the-author', 'pushed the fix, please look')), false, 'the PR author\'s own comment');
  assert.equal(contested([], cm('github-actions[bot]', 'CI summary')), false, 'another bot');
  assert.equal(contested([], cm(APP, 'Approved (Quality): ok')), false, 'the App relaying an approval');
  assert.equal(contested([], cm(APP, '**Approved (Design):** ok')), false, 'a relay with leading bold');
  assert.equal(contested([], cm(APP, `**PR doctor** pinged ${DOCTOR_MARKER}x -->`)), false, 'the doctor\'s own comment');
  assert.equal(contested([], cm(APP, 'Holding: waiting for the staging run')), true, 'a free-text App comment');
  assert.equal(contested([], cm('some-human', 'wait, one question')), true, 'a human reviewer\'s comment');
  const rv = (state, login = APP, body = 'x', commitId = head, submittedAt = later) => ({ state, commitId, login, submittedAt, body, authorAssociation: 'COLLABORATOR' });
  assert.equal(contested([rv('COMMENTED')], []), true, 'a COMMENTED review with text');
  assert.equal(contested([rv('COMMENTED', APP, 'Approved (Quality): ok')], []), false, 'a COMMENTED relay');
  assert.equal(contested([rv('CHANGES_REQUESTED', 'other-reviewer')], []), true, 'a change request by another login');
  assert.equal(contested([rv('DISMISSED', 'other-reviewer')], []), true, 'a dismissal');
  assert.equal(contested([rv('CHANGES_REQUESTED', 'other-reviewer', 'x', 'f'.repeat(40))], []), false, 'a change request at an OLDER head is not about this head');
  assert.equal(contested([rv('CHANGES_REQUESTED', 'other-reviewer', 'x', head, '2026-12-07T04:00:00Z')], []), false, 'a change request older than the approval');
  assert.equal(contestedAfterApproval({ reviews: [], comments: cm(APP, 'holding'), headSha: head, reviewerAppLogin: APP, authorLogin: 'a' }).contested, false, 'no approval at the head: not this rule (the no-approval ping handles it)');
});

// ---------------- t/1673 (TL ruling t/1495#16): the ready ping goes to the resolved OWNER only; the TL on fallback or after 6 h unqueued; every ping says why that owner ----------------

test('t/1673: the owner only, with a why line: a train owner, a ticket assignee; no Tech Lead copy', async () => {
  for (const [owner, why] of [
    [{ to: 'owner-id', why: 'train owner for train/devops-* (t/567)', fallback: false }, 'train owner for train/devops-* (t/567)'],
    [{ to: 'owner-id', why: 'title/branch cites t/1657', fallback: false }, 'title/branch cites t/1657'],
    [{ to: 'owner-id', why: 'owns 3/4 changed files', fallback: false }, 'owns 3/4 changed files'],
  ]) {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner });
    const pings = approvedPings(decide([it], EMPTY(), T6196, { actClasses: ACT_ALL }));
    assert.deepEqual(pings.map((a) => a.to), ['owner-id'], why);
    const text = TEMPLATES['ping-approved'](pings[0]);
    assert.ok(text.endsWith(` Why this owner: ${why}.`), text);
    assert.doesNotMatch(text, /FALLBACK/);
  }
});

test('t/1673: a FALLBACK owner: the Tech Lead gets a copy AT ONCE and both pings say FALLBACK and why; no owner at all is a fallback too', async () => {
  const fb = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: LEAD, why: 'no owner found: the title/branch cites no ticket; no majority owner of the changed files', fallback: true } });
  const pings = approvedPings(decide([fb], EMPTY(), T6196, { actClasses: ACT_ALL }));
  assert.deepEqual(pings.map((a) => a.to), [LEAD, TL]);
  for (const a of pings) assert.match(TEMPLATES['ping-approved'](a), / Why this owner: FALLBACK: no owner found: the title\/branch cites no ticket/);
  const none = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: undefined });
  const p2 = approvedPings(decide([none], EMPTY(), T6196, { actClasses: ACT_ALL }));
  assert.deepEqual(p2.map((a) => a.to), [LEAD, TL]);
  assert.match(TEMPLATES['ping-approved'](p2[0]), /Why this owner: FALLBACK: no owner was resolved/);
  assert.equal(ownerWhyOf({ why: 'x', fallback: false }), 'x');
  assert.equal(ownerWhyOf({ why: 'x', fallback: true }), 'FALLBACK: x');
});

test('t/1673: every owner-directed ping carries the why line (owner, lead, TL escalation); a reviewer ping does not (it is not about an owner)', async () => {
  const owner = { to: 'owner-id', why: 'ticket assignee t/9', fallback: false };
  const conflict = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner });
  conflict.blocker = { ...conflict.blocker, class: 'merge-conflict' }; conflict.facts.isConflicting = true;
  const c = decide([conflict], EMPTY(), T6196).actions.find((a) => a.template === 'ping-owner');
  assert.ok(c, 'a merge-conflict ping is built');
  assert.match(TEMPLATES['ping-owner'](c), / Why this owner: ticket assignee t\/9\.$/);
  assert.match(TEMPLATES['ping-lead']({ pr: 1, sha7: 'abcdef1', class: 'x', need: 'n', ownerWhy: 'why-text' }), / Why this owner: why-text\.$/);
  assert.match(TEMPLATES['ping-tl']({ pr: 1, sha7: 'abcdef1', class: 'x', need: 'n', ownerWhy: 'why-text' }), / Why this owner: why-text\.$/);
  assert.doesNotMatch(TEMPLATES['ping-reviewer']({ pr: 1, sha7: 'abcdef1', need: 'n', ownerWhy: 'why-text' }), /Why this owner/);
  assert.doesNotMatch(TEMPLATES['ping-approved']({ pr: 1, sha7: 'abcdef1', need: '' }), /Why this owner/, 'no why recorded: no line');
});

test('t/2566: the one-hour approved-not-armed follow-up goes to the train conductor, once per head', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: 'conductor-id', why: 'train owner for train/devops-* (t/567)', fallback: false } });
  const first = decide([it], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(first.actions.map((a) => a.to), ['conductor-id'], 'at first sight: owner only');
  const ledger = recordResults(EMPTY(), { done: first.actions, seen: episodesToSee([it]) }, T6196);
  assert.deepEqual(decide([it], ledger, T6196 + 3599000, { actClasses: ACT_ALL }).actions, [], 'before one hour: no follow-up');
  const later = decide([it], ledger, T6196 + 3600000, { actClasses: ACT_ALL });
  assert.deepEqual(later.actions.map((a) => [a.to, a.template]), [['conductor-id', 'ping-conductor']]);
  assert.match(TEMPLATES['ping-conductor'](later.actions[0]), / Why this owner: train owner for train\/devops-\* \(t\/567\)\.$/);
  const l2 = recordResults(ledger, { done: later.actions }, T6196 + 3600000);
  assert.deepEqual(decide([it], l2, T6196 + 7 * 3600000, { actClasses: ACT_ALL }).actions, [], 'never escalates this class to the TL and the conductor follow-up is once');
  const queued = structuredClone(it); queued.blocker = null;
  assert.deepEqual(decide([queued], ledger, T6196 + 3600000, { actClasses: ACT_ALL }).actions, [], 'a queued PR gets no follow-up');
});

test('t/1673: the valve takes a PAIR (the fallback owner + TL copy) whole or not at all, and counts a single ready ping as one action', () => {
  const at = Date.parse('2026-12-07T10:00:00Z');
  const single = (i) => ({ pr: i, action: 'ping' });
  const pair = (i) => [{ pr: i, action: 'ping', group: `${i}@x:ready` }, { pr: i, action: 'ping', group: `${i}@x:ready` }];
  const v = applyValve([single(1), single(2), single(3), single(4), ...pair(5), single(6)], EMPTY(), at);
  assert.deepEqual(v.run.map((a) => a.pr), [1, 2, 3, 4, 6], 'the pair does not fit the 5th slot: neither of it goes; the next single still does');
  assert.deepEqual(v.dropped.map((a) => a.pr), [5, 5]);
  assert.match(v.hit, /per run/);
  const w = applyValve([...pair(1), single(2), single(3), single(4)], EMPTY(), at);
  assert.deepEqual(w.run.map((a) => a.pr), [1, 1, 2, 3, 4], 'a pair that fits goes together');
  const day = applyValve([...pair(1), single(2)], { ...EMPTY(), days: { '2026-12-07': 39 } }, at);
  assert.deepEqual(day.run.map((a) => a.pr), [2], 'one slot left in the day: the pair is dropped whole, and the later single takes the slot');
});

test('t/1673: the runner passes the resolved owner\'s reason and fallback through: a fallback owner pings the owner AND the TL, each with the why line', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    await run(base(t, { actClasses: new Set(['rerun']), sendPings: true }), deps(s, { facts: await facts6196(), ownerOf: async () => ({ to: 'owner-id', why: 'no owner found: test', fallback: true }) }));
    assert.deepEqual(s.pings.map((p) => p.to).sort(), ['owner-id', TL].sort());
    assert.ok(s.pings.every((p) => / Why this owner: FALLBACK: no owner found: test\./.test(p.body)), JSON.stringify(s.pings.map((p) => p.body)));
  } finally { t.done(); }
});

test('t/1673: decideActions tags a fallback pair with one shared group and a lone owner ping with none; a pair that fits EXACTLY goes together', async () => {
  const fb = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: LEAD, why: 'no owner found: test', fallback: true } });
  const pair = approvedPings(decide([fb], EMPTY(), T6196, { actClasses: ACT_ALL }));
  assert.equal(pair.length, 2);
  assert.ok(pair[0].group && pair[0].group === pair[1].group, 'both members share a group id');
  assert.match(pair[0].group, /^6196@[0-9a-f]{9}:ready$/);
  const one = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: 'owner-id', why: 'train owner', fallback: false } });
  const lone = approvedPings(decide([one], EMPTY(), T6196, { actClasses: ACT_ALL }));
  assert.equal(lone.length, 1); assert.equal(lone[0].group, undefined, 'a lone ping is not grouped');
  // through the valve: the same pair, straight from decideActions, is kept whole
  const singles = [1, 2, 3].map((i) => ({ pr: 100 + i, action: 'ping' }));
  const exact = applyValve([...singles, ...pair], EMPTY(), Date.parse('2026-12-07T10:00:00Z'));
  assert.equal(exact.run.length, 5, 'three singles and a pair fill the 5 slots EXACTLY: the pair goes');
  const over = applyValve([...singles, { pr: 104, action: 'ping' }, ...pair], EMPTY(), Date.parse('2026-12-07T10:00:00Z'));
  assert.deepEqual(over.run.map((a) => a.pr), [101, 102, 103, 104], 'one slot short: the pair stays together, so neither goes');
  assert.equal(over.dropped.length, 2);
});

// ---------------- t/1611#8 and t/1673#2: tests-only follow-ups (Quality p/262#53, #57): the survivors of the newer-comment rule and ownerWhyOf ----------------

test('t/1673#2 ownerWhyOf: the default text, the 200-character cap and the whitespace collapse are pinned', () => {
  assert.equal(ownerWhyOf({ fallback: false }), 'no reason recorded', 'no why: the default text');
  assert.equal(ownerWhyOf({ why: undefined, fallback: true }), 'FALLBACK: no reason recorded');
  assert.equal(ownerWhyOf({ why: null }), 'no reason recorded', 'null takes the default too');
  assert.equal(ownerWhyOf({ why: 'a'.repeat(300) }).length, 200, 'cut at 200 characters');
  assert.equal(ownerWhyOf({ why: 'a'.repeat(200) }), 'a'.repeat(200), 'exactly 200 is whole');
  assert.equal(ownerWhyOf({ why: 'a'.repeat(201) }), 'a'.repeat(200));
  assert.equal(ownerWhyOf({ why: 'a'.repeat(300), fallback: true }).length, 'FALLBACK: '.length + 200, 'the cap applies to the reason, before the FALLBACK prefix');
  assert.equal(ownerWhyOf({ why: 'one\ntwo\r\n\tthree   four' }), 'one two three four', 'every run of whitespace, newlines and tabs included, is one space: no line break reaches a ping');
});

const APPR = 'ai-triad-reviewer-jpsnover[bot]';
const HEADX = 'a'.repeat(40);
const CT = '2026-12-07T05:00:00Z';
const tmin = (min) => new Date(Date.parse(CT) + min * 60000).toISOString();
const rvw = (state, login, body, min, commitId = HEADX, authorAssociation = 'COLLABORATOR') => ({ state, commitId, login, submittedAt: tmin(min), body, authorAssociation });
const cmt = (login, body, min, authorAssociation = 'COLLABORATOR') => ({ login, body, createdAt: tmin(min), updatedAt: tmin(min), authorAssociation });
const contestedX = (reviews, comments, over = {}) => contestedAfterApproval({ reviews, comments, headSha: HEADX, reviewerAppLogin: APPR, authorLogin: 'the-author', ...over });

test('t/1611#8 (1): the LATEST approval at the head is the one a comment is measured against: a re-approval after the comment un-contests it (the earliest would not)', () => {
  const a1 = rvw('APPROVED', APPR, 'Approved (Security): ok', 0);
  const a2 = rvw('APPROVED', APPR, 'Approved (Quality): ok', 20);
  assert.equal(contestedX([a1, a2], [cmt('some-human', 'holding', 10)]).contested, false, 'the comment at +10 is older than the re-approval at +20');
  assert.equal(contestedX([a1], [cmt('some-human', 'holding', 10)]).contested, true, 'control: with only the first approval the same comment contests');
  assert.equal(contestedX([a1, a2], [cmt('some-human', 'holding', 30)]).contested, true, 'a comment after the re-approval contests');
});

test('t/1611#8 (2): DISMISSED is a block in every place it is read: a dismissal of a role withdraws that role\'s approval; an empty-body dismissal by the same login withdraws it too; a newer dismissal by anyone contests', () => {
  const head = HEADX;
  const approve = (min) => rvw('APPROVED', APPR, 'Approved (Quality): ok', min);
  assert.equal(approvalsAtHead([approve(0)], head).length, 1, 'control');
  assert.equal(approvalsAtHead([approve(0), rvw('DISMISSED', APPR, 'Approved (Quality): withdrawn', 5)], head).length, 0, 'a later DISMISSED review for the same role replaces the approval');
  assert.equal(approvalsAtHead([approve(0), rvw('DISMISSED', 'other-reviewer', 'Approved (Quality): withdrawn', 5)], head).length, 0, 'a DISMISSED review for the role from ANOTHER login replaces it (the role path, not the login block)');
  assert.equal(approvalsAtHead([approve(0), rvw('DISMISSED', APPR, '', 5)], head).length, 0, 'a later empty-body dismissal by the same App login withdraws it (it names no role)');
  assert.equal(approvalsAtHead([approve(10), rvw('DISMISSED', APPR, '', 5)], head).length, 1, 'a dismissal OLDER than the approval does not withdraw it');
  assert.equal(contestedX([approve(0), rvw('DISMISSED', 'other-reviewer', '', 5)], []).contested, true, 'a newer dismissal by another login contests');
  assert.equal(contestedX([approve(0), rvw('DISMISSED', 'other-reviewer', '', -5)], []).contested, false, 'an older one does not');
});

test('t/1611#8 (3): the relay filter reads the FIRST LINE only: a contesting comment that quotes Approved ( on a later line still contests; one that starts with it does not', () => {
  const a = rvw('APPROVED', APPR, 'Approved (Security): ok', 0);
  assert.equal(contestedX([a], [cmt(APPR, 'Holding: waiting for staging.\nApproved (Security): ok', 10)]).contested, true, 'quoted on a later line');
  assert.equal(contestedX([a], [cmt(APPR, 'Approved (Quality): ok\nHolding: but wait', 10)]).contested, false, 'the first line is a relay (the whole body is the relay of an approval)');
  assert.equal(contestedX([a], [cmt(APPR, '  **Approved (Design):** fine', 10)]).contested, false, 'leading spaces and bold are tolerated');
  assert.equal(contestedX([a], [cmt(APPR, 'approved (design): fine', 10)]).contested, false, 'the relay match is case-insensitive');
  assert.equal(contestedX([a], [cmt(APPR, 'Not Approved (Design): no', 10)]).contested, true, 'a first line that merely CONTAINS it is not a relay');
});

test('t/1611#8 (cosmetic): a review or comment at the SAME instant as the approval does not contest; a login that only contains [bot] is not a bot; the [bot] suffix is case-insensitive', () => {
  const a = rvw('APPROVED', APPR, 'Approved (Security): ok', 0);
  assert.equal(contestedX([a, rvw('CHANGES_REQUESTED', 'x', 'no', 0)], []).contested, false, 'a review at the same instant is not newer');
  assert.equal(contestedX([a, rvw('CHANGES_REQUESTED', 'x', 'no', 1)], []).contested, true, 'one second-scale later is');
  assert.equal(contestedX([a], [cmt('robot[bot]-fan', 'holding', 10)]).contested, true, '"[bot]" inside a login is not the App suffix: a human-looking login counts');
  assert.equal(contestedX([a], [cmt('github-actions[bot]', 'holding', 10)]).contested, false, 'a [bot] login is excluded');
  assert.equal(contestedX([a], [cmt('github-actions[BOT]', 'holding', 10)]).contested, false, 'case-insensitively');
  assert.equal(contestedX([a], [cmt(APPR, 'holding', 10)]).contested, true, 'but the reviewer App itself counts');
});

// ---------------- t/1723 (Security p/131#291): the daily cap is 40, a validated hard stop; no acting class; the valve ping once per UTC day per cause ----------------

test('t/1723 (1): the daily cap is 40 and the per-run cap stays 5; the cap is validated: a whole number from 1 to 100, never 0, negative, NaN, a fraction, Infinity, "unlimited" or nothing', () => {
  assert.equal(MAX_ACTIONS_PER_DAY, 40); assert.equal(MAX_ACTIONS_PER_RUN, 5);
  assert.equal(DAILY_CAP_FLOOR, 1); assert.equal(DAILY_CAP_CEILING, 100);
  for (const ok of [1, 5, 40, 100, '1', '40', '100']) assert.equal(validateDailyCap(ok), Number(ok), String(ok));
  for (const bad of [0, -1, -40, 101, 1000000, 40.5, NaN, Infinity, -Infinity, 'unlimited', 'Unlimited', 'infinity', '', ' ', '0', '-5', '101', '4.5', '1e3', '0x10', ' 40', '40 ', '40abc', '+40', null, undefined, true, [], {}, 'NaN']) {
    assert.throws(() => validateDailyCap(bad), (e) => e.name === 'ActionableError' && /^Goal: .*\nProblem: .*\nLocation: .*\nNext Steps: /.test(e.message), JSON.stringify(bad));
  }
  assert.throws(() => validateDailyCap(0), /not a whole number from 1 to 100/);
});

test('t/1723 (1): applyValve refuses an invalid daily cap or per-run cap (it never runs on a free setting); the sweep option --max-actions-per-day is validated at startup and defaults to 40', () => {
  const at = Date.parse('2026-12-07T10:00:00Z');
  const acts = [{ pr: 1, action: 'ping' }];
  for (const bad of [0, -1, NaN, Infinity, 'unlimited', 101, undefined === 1]) assert.throws(() => applyValve(acts, EMPTY(), at, { perDay: bad }), (e) => e.name === 'ActionableError', String(bad));
  for (const bad of [0, -1, NaN, 1.5]) assert.throws(() => applyValve(acts, EMPTY(), at, { perRun: bad, perDay: 40 }), /per-run cap/, String(bad));
  const three = applyValve(Array.from({ length: 6 }, (_, i) => ({ pr: i, action: 'ping' })), EMPTY(), at, { perDay: 3 });
  assert.equal(three.run.length, 3, 'a daily cap of 3 lowers the per-run cap of 5 to 3');
  assert.doesNotThrow(() => applyValve(acts, EMPTY(), at, { perRun: 5, perDay: 100 }));
  assert.equal(parseArgs([]).o.maxPerDay, 40);
  assert.equal(parseArgs(['--max-actions-per-day=25']).o.maxPerDay, 25);
  for (const bad of ['0', '-3', 'unlimited', '', '1000', '4.5', 'NaN']) {
    const r = parseArgs([`--max-actions-per-day=${bad}`]);
    assert.equal(r.bad.length, 1, bad); assert.match(r.bad[0], /^--max-actions-per-day: Problem: .*not a whole number from 1 to 100/, bad);
    assert.equal(r.o.maxPerDay, 40, 'a refused value never replaces the default silently');
  }
});

test('t/1723 (1): the 41st action in a UTC day is NOT taken: eight runs of five fill 40, the ninth takes none and hits the daily cap; the next UTC day starts again', () => {
  const t0 = Date.parse('2026-12-07T01:00:00Z');
  const act = (i) => ({ pr: i, action: 'ping', key: `k${i}`, to: 'x' });
  let ledger = EMPTY(); let taken = 0;
  for (let run = 0; run < 8; run++) {
    const v = applyValve(Array.from({ length: 5 }, (_, i) => act(run * 5 + i)), ledger, t0 + run * 1800000);
    assert.equal(v.run.length, 5, 'run ' + run); assert.equal(v.hit, null);
    ledger = recordResults(ledger, { done: v.run }, t0 + run * 1800000); taken += v.run.length;
  }
  assert.equal(taken, 40); assert.equal(ledger.days['2026-12-07'], 40);
  const ninth = applyValve([act(100)], ledger, t0 + 9 * 1800000);
  assert.deepEqual(ninth.run, [], 'the 41st action is not taken');
  assert.equal(ninth.dropped.length, 1); assert.equal(ninth.cause, 'daily-cap'); assert.match(ninth.hit, /40 actions per UTC day \(40 used\)/);
  assert.equal(applyValve([act(101)], ledger, Date.parse('2026-12-08T00:00:01Z')).run.length, 1, 'the next UTC day has room again');
  const thirtyNine = applyValve([act(1), act(2)], { ...EMPTY(), days: { '2026-12-07': 39 } }, t0);
  assert.equal(thirtyNine.run.length, 1, 'with 39 used exactly one more fits'); assert.equal(thirtyNine.cause, 'daily-cap');
});

test('t/1723 (2): raising the cap changes no class: ACTING_CLASSES stays exactly [rerun] and frozen, enqueue is not an action kind, and no decision ever carries an enqueue action', async () => {
  assert.deepEqual([...ACTING_CLASSES], ['rerun']);
  assert.ok(Object.isFrozen(ACTING_CLASSES), 'frozen: nothing can push an acting class in at run time');
  assert.throws(() => { 'use strict'; ACTING_CLASSES.push('enqueue'); }, TypeError);
  assert.deepEqual([...ALLOWED_KINDS].sort(), ['comment', 'rerun'], 'the writer allowlist: comment and rerun only');
  assert.ok(!Object.keys(TEMPLATES).some((k) => k === 'enqueue' || k.startsWith('enqueue-')), 'no enqueue action template');
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const r = decide([it], EMPTY(), T6196, { actClasses: new Set(['enqueue', 'rerun']) });
  assert.ok(r.actions.every((a) => a.action === 'ping' || a.action === 'rerun'), 'every action is a ping or a rerun');
  assert.ok(!r.actions.some((a) => a.action === 'enqueue' || a.acting));
});

test('t/1723 (3): the valve ping is recorded per UTC day and cause, kept 8 days, and read back by valveAlreadySent', () => {
  const t = Date.parse('2026-12-07T10:00:00Z');
  assert.equal(valveAlreadySent(EMPTY(), t, 'daily-cap'), false);
  const l1 = recordResults(EMPTY(), { valve: ['per-run-cap'] }, t);
  assert.equal(valveAlreadySent(l1, t, 'per-run-cap'), true, 'recorded');
  assert.equal(valveAlreadySent(l1, t, 'daily-cap'), false, 'a different cause is separate');
  assert.equal(valveAlreadySent(l1, Date.parse('2026-12-08T00:00:01Z'), 'per-run-cap'), false, 'the next UTC day pings again');
  assert.equal(valveAlreadySent(l1, Date.parse('2026-12-07T23:59:59Z'), 'per-run-cap'), true, 'the same UTC day, late');
  const l2 = recordResults(l1, { valve: ['daily-cap'] }, t + 3600000);
  assert.deepEqual(Object.keys(l2.valve).sort(), ['2026-12-07:daily-cap', '2026-12-07:per-run-cap']);
  const old = recordResults({ ...EMPTY(), valve: { '2026-11-20:daily-cap': '2026-11-20T10:00:00.000Z', '2026-12-05:daily-cap': '2026-12-05T10:00:00.000Z' } }, { valve: [] }, t);
  assert.deepEqual(Object.keys(old.valve), ['2026-12-05:daily-cap'], 'entries older than 8 days are dropped');
  assert.equal(ledgerProblem(l2), null, 'a ledger with a valve map is trusted');
  for (const bad of [{ ...EMPTY(), valve: [] }, { ...EMPTY(), valve: null }, { ...EMPTY(), valve: { 'x': '2026-12-07T00:00:00Z' } }, { ...EMPTY(), valve: { '2026-12-07:other': '2026-12-07T00:00:00Z' } }, { ...EMPTY(), valve: { '2026-12-07:daily-cap': 'nope' } }]) {
    assert.ok(ledgerProblem(bad), JSON.stringify(bad));
  }
});

test('t/1723 (3): the sweep sends the valve ping ONCE per UTC day per cause: a second run the same day says so and sends none; a different cause or the next day pings again; an unconfirmed send is retried', async () => {
  const many = async (n, off = 0) => {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    const { owner, infra, gateFile, ...result } = it;
    return async () => ({ results: Array.from({ length: n }, (_, i) => { const c = structuredClone(result); c.number = 7000 + off + i; c.meta.headSha = String(off + i + 1).padStart(40, 'a'); c.facts.roleReview.headSha = c.meta.headSha; c.facts.roleReview.reviews = c.facts.roleReview.reviews.map((r) => ({ ...r, commitId: c.meta.headSha })); return c; }), calls: { total: 7 } });
  };
  const valvePings = (s) => s.pings.filter((p) => /the valve was hit/.test(p.body));
  const t = tmpEnv();
  try {
    let s = spy();
    await run(base(t, { sendPings: true, initLedger: true }), deps(s, { facts: await many(7) }));
    assert.equal(valvePings(s).length, 2, 'first hit: the Lead and Security'); assert.match(valvePings(s)[0].body, /5 actions per run/);
    s = spy();
    await run(base(t, { sendPings: true, initLedger: false }), deps(s, { facts: await many(7, 100) }));
    assert.equal(valvePings(s).length, 0, 'the same day, the same cause: not again');
    assert.ok(s.lines.some((l) => /valve: already pinged today for per-run-cap; not again/.test(l)), s.lines.join('\n'));
    // a different cause the same day: the daily cap
    const ledger = JSON.parse(fs.readFileSync(t.ledger, 'utf8')); ledger.days = { [new Date(T6196).toISOString().slice(0, 10)]: 40 }; fs.writeFileSync(t.ledger, JSON.stringify(ledger));
    s = spy();
    await run(base(t, { sendPings: true, initLedger: false }), deps(s, { facts: await many(2, 200) }));
    assert.equal(valvePings(s).length, 2, 'another cause (daily-cap) pings once'); assert.match(valvePings(s)[0].body, /40 actions per UTC day \(40 used\)/);
    // the next UTC day: the per-run cause may ping again
    s = spy();
    await run(base(t, { sendPings: true, initLedger: false }), deps(s, { now: () => T6196 + 24 * 3600000, facts: await many(7, 300) }));
    assert.equal(valvePings(s).length, 2, 'next UTC day: again');
  } finally { t.done(); }
  const t2 = tmpEnv();
  try {
    let s = spy(); let first = true;
    s.appRun = async (app, cmd, args) => { if (/the valve was hit/.test(args.body) && first) { first = false; throw new Error('chat down'); } s.pings.push({ app, cmd, to: args.to, body: args.body }); return { ping: 'p/1#1' }; };
    await run(base(t2, { sendPings: true, initLedger: true }), deps(s, { facts: await many(7) }));
    s = spy();
    await run(base(t2, { sendPings: true, initLedger: false }), deps(s, { facts: await many(7, 100) }));
    assert.equal(valvePings(s).length, 2, 'an unconfirmed valve ping was not recorded, so the next run sends it');
  } finally { t2.done(); }
});

// t/2145 (Security p/131#416 (2), TL p/9#1810 (b)): PR pings at the daily cap AND a red-monitor ping at the hard ceiling in one sweep = TWO causes; one valve ping names both, each cause is marked.
const RED_MONITOR = async () => ({ ok: true, run: { id: 500, url: 'https://github.com/o/r/actions/runs/500', at: '2026-12-07T05:00:00Z' }, jobs: [{ name: 'some-job', conclusion: 'failure', step: 'S' }], since: { 'some-job': { id: 480, url: 'https://github.com/o/r/actions/runs/480', at: '2026-12-04T05:00:00Z', atLeast: false } } });
async function bothCauses(t, s, ledgerExtra = {}) {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const { owner, infra, gateFile, ...result } = it;
  const facts = async () => ({ results: Array.from({ length: 3 }, (_, i) => { const c = structuredClone(result); c.number = 8100 + i; c.meta.headSha = String(i + 1).padStart(40, 'd'); c.facts.roleReview.headSha = c.meta.headSha; c.facts.roleReview.reviews = c.facts.roleReview.reviews.map((r) => ({ ...r, commitId: c.meta.headSha })); return c; }), calls: { total: 3 } });
  fs.writeFileSync(t.ledger, JSON.stringify({ ...EMPTY(), days: { '2026-12-07': 12 }, ...ledgerExtra }));   // cap 2: 12 = the cap plus the 10 monitor allowance
  await run(base(t, { sendPings: true, initLedger: false, maxPerDay: 2 }), deps(s, { facts, monitorRun: RED_MONITOR }));
}

test('t/2145: PR pings at the cap and a monitor ping at the ceiling in ONE sweep: ONE valve ping to the Lead and Security names BOTH causes, and both are marked in the ledger', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    await bothCauses(t, s);
    const valve = s.pings.filter((p) => /the valve was hit/.test(p.body));
    assert.equal(valve.length, 2, 'the Lead and Security, once');
    assert.ok(valve.every((p) => /daily-cap: 2 actions per UTC day \(12 used\); and monitor-ceiling: 12 actions per UTC day counting red-monitor pings, the hard ceiling of 2 \+ 10 \(12 used\)/.test(p.body)), valve[0].body);
    assert.ok(s.lines.some((l) => /^valve HIT: daily-cap: .*; and monitor-ceiling: /.test(l)), s.lines.join('\n'));
    const saved = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
    assert.ok(saved.valve['2026-12-07:daily-cap'] && saved.valve['2026-12-07:monitor-ceiling'], 'both causes marked');
    const s2 = spy();
    await run(base(t, { sendPings: true, initLedger: false, maxPerDay: 2 }), deps(s2, { facts: async () => ({ results: [], calls: { total: 1 } }), monitorRun: RED_MONITOR }));
    assert.equal(s2.pings.filter((p) => /the valve was hit/.test(p.body)).length, 0, 'the same day, same causes: no second valve ping');
  } finally { t.done(); }
});

test('t/2145: a cause already pinged today does not silence the OTHER: with daily-cap marked, a sweep that also hits monitor-ceiling still pings (and marks it)', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    await bothCauses(t, s, { valve: { '2026-12-07:daily-cap': '2026-12-07T05:00:00.000Z' } });
    assert.equal(s.pings.filter((p) => /the valve was hit/.test(p.body)).length, 2, 'monitor-ceiling was not pinged yet');
    const saved = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
    assert.ok(saved.valve['2026-12-07:monitor-ceiling']);
  } finally { t.done(); }
});

test('t/1723 (4): a fallback owner + Tech Lead pair (#6411) counts as TWO messages against the daily cap, the stricter reading; it is taken whole or not at all', () => {
  const t = Date.parse('2026-12-07T10:00:00Z');
  const pair = [{ pr: 9, action: 'ping', key: 'a', to: 'o', group: '9@x:ready' }, { pr: 9, action: 'ping', key: 'b', to: 'tl', group: '9@x:ready' }];
  const fits = applyValve(pair, { ...EMPTY(), days: { '2026-12-07': 38 } }, t);
  assert.equal(fits.run.length, 2, 'with 38 used the pair of two fits exactly');
  const ledger = recordResults({ ...EMPTY(), days: { '2026-12-07': 38 } }, { done: fits.run }, t);
  assert.equal(ledger.days['2026-12-07'], 40, 'two messages were counted');
  const whole = applyValve(pair, { ...EMPTY(), days: { '2026-12-07': 39 } }, t);
  assert.deepEqual(whole.run, [], 'with 39 used a pair of two does not fit, so neither goes');
  assert.equal(whole.dropped.length, 2); assert.equal(whole.cause, 'daily-cap');
});

test('t/1723 (1): the sweep passes --max-actions-per-day to the valve: with a cap of 2 only two of four wanted pings are taken, the rest are dropped and the Lead and Security are told', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const { owner, infra, gateFile, ...result } = it;
  const facts = async () => ({ results: Array.from({ length: 4 }, (_, i) => { const c = structuredClone(result); c.number = 8000 + i; c.meta.headSha = String(i + 1).padStart(40, 'b'); c.facts.roleReview.headSha = c.meta.headSha; c.facts.roleReview.reviews = c.facts.roleReview.reviews.map((r) => ({ ...r, commitId: c.meta.headSha })); return c; }), calls: { total: 7 } });
  const t = tmpEnv(); const s = spy();
  try {
    await run(base(t, { sendPings: true, initLedger: true, maxPerDay: 2 }), deps(s, { facts }));
    const ready = s.pings.filter((p) => /is approved, green, not queued/.test(p.body));
    assert.equal(ready.length, 2, 'two taken');
    assert.equal(s.pings.filter((p) => /the valve was hit/.test(p.body)).length, 2, 'the Lead and Security told');
    assert.ok(s.lines.some((l) => /valve HIT: 2 actions per run \(4 wanted\)/.test(l)), s.lines.join('\n'));
  } finally { t.done(); }
});

// ---- t/1723 follow-ups from the reviews (Quality p/119#263, Security p/131#291): a half-sent valve ping is NOT recorded; the wrapper passes no cap ----
for (const [name, failTo] of [['the Lead\'s send is confirmed and Security\'s fails', 'Security'], ['the Lead\'s send fails and Security\'s is confirmed', 'DevOps Lead']]) {
  test(`t/1723 (3): the valve ping is recorded only when BOTH sends are confirmed: ${name}, so the cause is NOT recorded and the next run retries`, async () => {
    const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
    const { owner, infra, gateFile, ...result } = it;
    const many = async (off) => async () => ({ results: Array.from({ length: 7 }, (_, i) => { const c = structuredClone(result); c.number = 9000 + off + i; c.meta.headSha = String(off + i + 1).padStart(40, 'c'); c.facts.roleReview.headSha = c.meta.headSha; c.facts.roleReview.reviews = c.facts.roleReview.reviews.map((r) => ({ ...r, commitId: c.meta.headSha })); return c; }), calls: { total: 7 } });
    const isValve = (body) => /the valve was hit/.test(body);
    const t = tmpEnv();
    try {
      let s = spy();
      s.appRun = async (app, cmd, args) => { if (isValve(args.body) && args.to === COLLABORATORS[failTo]) throw new Error('chat down'); s.pings.push({ app, cmd, to: args.to, body: args.body }); return { ping: 'p/1#1' }; };
      await run(base(t, { sendPings: true, initLedger: true }), deps(s, { facts: await many(0) }));
      assert.equal(s.pings.filter((p) => isValve(p.body)).length, 1, 'exactly one of the two valve pings got through');
      const l1 = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
      assert.equal(l1.valve, undefined, 'the cause is NOT recorded: one confirmed send is not enough');
      assert.ok(s.lines.some((l) => /valve HIT: 5 actions per run/.test(l)));
      s = spy();   // the next run: both work now, and the valve ping is retried (to both)
      await run(base(t, { sendPings: true, initLedger: false }), deps(s, { facts: await many(100) }));
      assert.equal(s.pings.filter((p) => isValve(p.body)).length, 2, 'retried: the Lead and Security');
      assert.equal(Object.keys(JSON.parse(fs.readFileSync(t.ledger, 'utf8')).valve ?? {}).length, 1, 'now recorded');
    } finally { t.done(); }
  });
}

test('t/1723 (1), t/1927 rule 3 (Security t/1927#2 (1)): the wrapper passes a cap ONLY through the validated -DailyCap argument (empty by default, never a literal in code), so the validated default 40 applies on the clock until the Lead sets one', () => {
  const ps = fs.readFileSync(path.join(here, 'scheduled', 'pr-doctor.ps1'), 'utf8').replace(/\r\n/g, '\n');
  const code = ps.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(code, /\[string\]\$DailyCap = ''/, 'the parameter defaults to empty: no cap is passed unless the task command line gives one');
  assert.match(code, /\$script:DailyCapValue = Get-ValidDailyCap \$DailyCap/, 'it is validated before anything runs');
  const capLines = code.split('\n').filter((l) => /max-actions|MaxActions|maxPerDay|per-day|PerDay/i.test(l));
  assert.deepEqual(capLines.map((l) => l.trim()), ['if ($null -ne $script:DailyCapValue) { $nodeArgs += "--max-actions-per-day=$($script:DailyCapValue)" }'], 'the cap flag appears once, only from the validated value');
  assert.doesNotMatch(code, /--max-actions-per-day=\d/, 'no literal cap in the wrapper code');
  assert.doesNotMatch(code, /per-run|PerRun|max-actions-per-run/i, 'and no per-run option');
  const args = code.split('\n').filter((l) => /\$nodeArgs = /.test(l)).join('\n');
  assert.match(args, /--ledger=/); assert.match(args, /--log=/);
  assert.doesNotMatch(args, /--max/, 'the base argument list carries no cap flag');
  assert.equal(MAX_ACTIONS_PER_DAY, 40, 'and the default it falls back to is 40');
});

test('t/1495 (Quality p/262#78): the sweep log keeps up to 400 characters of a facts-failed reason (not 160), and cuts at 400', async () => {
  for (const [len, kept] of [[380, 380], [500, 400]]) {
    const t = tmpEnv(); const s = spy();
    try {
      const reason = 'runs: ' + 'x'.repeat(len - 6);
      const f = async () => ({ results: [{ ok: false, number: 6300, status: 'facts-failed', reason, calls: 2 }], calls: { total: 3 } });
      await run(base(t), deps(s, { facts: f }));
      const line = s.lines.find((l) => /WARN: #6300 facts-failed/.test(l));
      assert.ok(line, 'the WARN line');
      const inner = line.slice(line.indexOf('(') + 1, line.lastIndexOf(')'));
      assert.equal(inner.length, kept, 'the reason is kept to ' + kept + ' characters');
    } finally { t.done(); }
  }
});

// ---------------- t/1725: an unusable timestamp never suppresses or fails open silently; only OWNER / MEMBER / COLLABORATOR (or the reviewer App) can contest ----------------

test('t/1725 (2): CONTEST_ASSOCIATIONS is OWNER, MEMBER, COLLABORATOR, frozen, and equal to the merge-approval verdict\'s blocking set', async () => {
  const { BLOCKING_REVIEW_ASSOCIATIONS } = await import('./merge-approval-verdict.mjs');
  assert.deepEqual([...CONTEST_ASSOCIATIONS], ['OWNER', 'MEMBER', 'COLLABORATOR']);
  assert.deepEqual([...CONTEST_ASSOCIATIONS], [...BLOCKING_REVIEW_ASSOCIATIONS]);
  assert.ok(Object.isFrozen(CONTEST_ASSOCIATIONS));
});

test('t/1725 (2): a comment or review from a stranger (NONE, CONTRIBUTOR, FIRST_TIMER, FIRST_TIME_CONTRIBUTOR, MANNEQUIN, or no association at all) does NOT contest; OWNER, MEMBER and COLLABORATOR do', () => {
  const a = rvw('APPROVED', APPR, 'Approved (Security): ok', 0);
  // 'MISSING' is replaced by an item with NO authorAssociation key at all (a default parameter would turn undefined into COLLABORATOR)
  const noKey = (o) => { const { authorAssociation, ...rest } = o; return rest; };
  for (const assoc of ['NONE', 'CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', null, '', 'collaborator', 'MISSING']) {
    const fix = (o) => (assoc === 'MISSING' ? noKey(o) : o);
    assert.equal(contestedX([a], [fix(cmt('stranger', 'holding', 10, assoc))]).contested, false, 'comment, association ' + String(assoc));
    assert.equal(contestedX([a, fix(rvw('CHANGES_REQUESTED', 'stranger', 'no', 10, HEADX, assoc))], []).contested, false, 'change request, association ' + String(assoc));
    assert.equal(contestedX([a, fix(rvw('COMMENTED', 'stranger', 'hm', 10, HEADX, assoc))], []).contested, false, 'COMMENTED review, association ' + String(assoc));
  }
  for (const assoc of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.equal(contestedX([a], [cmt('teammate', 'holding', 10, assoc)]).contested, true, 'comment, ' + assoc);
    assert.equal(contestedX([a, rvw('CHANGES_REQUESTED', 'teammate', 'no', 10, HEADX, assoc)], []).contested, true, 'change request, ' + assoc);
    assert.equal(contestedX([a, rvw('DISMISSED', 'teammate', '', 10, HEADX, assoc)], []).contested, true, 'dismissal, ' + assoc);
  }
  // the reviewer App contests by its login, whatever association GitHub reports for it
  assert.equal(contestedX([a], [cmt(APPR, 'Holding: staging', 10, 'NONE')]).contested, true);
  assert.equal(contestedX([a, noKey(rvw('COMMENTED', APPR, 'Holding: staging', 10))], []).contested, true);
});

test('t/1725 (2): pr-facts carries author_association into roleReview comments and reviews (as authorAssociation)', async () => {
  const { fetchPrFacts } = await import('./pr-facts.mjs');
  const fx = load('pr-6196-approved-green-dropped-from-queue');
  const real = stubGh([fx]).gh;
  const gh = (args) => {
    const line = args.join(' ');
    if (/issues\/\d+\/comments/.test(line)) return JSON.stringify(JSON.parse(real(args)).map((c) => ({ ...c, author_association: 'MEMBER' })));
    if (/pulls\/\d+\/reviews/.test(line)) return JSON.stringify(JSON.parse(real(args)).map((r) => ({ ...r, author_association: 'COLLABORATOR' })));
    return real(args);
  };
  const r = await fetchPrFacts(REPO, fx.meta.pr, { gh, sleep: async () => {} });
  assert.equal(r.ok, true);
  assert.ok(r.facts.roleReview.comments.length > 0 && r.facts.roleReview.comments.every((c) => c.authorAssociation === 'MEMBER'));
  assert.ok(r.facts.roleReview.reviews.length > 0 && r.facts.roleReview.reviews.every((x) => x.authorAssociation === 'COLLABORATOR'));
});

test('t/1725 (1): an approval with a missing or unparsable submittedAt contests NOTHING (no quiet suppression) and says so; before, it read as the year 2000 or NaN', () => {
  for (const bad of [undefined, null, '', 'not a date', '2026-13-45T99:99:99Z', 0, {}]) {
    const a = { ...rvw('APPROVED', APPR, 'Approved (Security): ok', 0), submittedAt: bad };
    const r = contestedX([a], [cmt('teammate', 'holding', 10)]);
    assert.equal(r.contested, false, 'bad approval time ' + JSON.stringify(bad));
    assert.match(r.unparsable.join(' '), /approval at the head has no usable submittedAt/);
  }
  const ok = rvw('APPROVED', APPR, 'Approved (Security): ok', 0);
  const bad = { ...rvw('APPROVED', APPR, 'Approved (Quality): ok', 0), submittedAt: 'nope' };
  assert.equal(contestedX([ok, bad], [cmt('teammate', 'holding', 10)]).contested, false, 'one unusable approval time among two: still no suppression');
});

test('t/1725 (1): a comment or review with no usable time cannot be placed after the approval: it does not contest and is NAMED (never a silent pass, never year 2000)', () => {
  const a = rvw('APPROVED', APPR, 'Approved (Security): ok', 0);
  for (const bad of [undefined, null, '', 'garbage']) {
    const r = contestedX([a], [{ login: 'teammate', body: 'holding', createdAt: bad, updatedAt: bad, authorAssociation: 'MEMBER' }]);
    assert.equal(r.contested, false, 'comment time ' + JSON.stringify(bad));
    assert.match(r.unparsable.join(' '), /a comment by teammate has no usable time/);
    const rr = contestedX([a, { ...rvw('CHANGES_REQUESTED', 'teammate', 'no', 10), submittedAt: bad }], []);
    assert.equal(rr.contested, false, 'review time ' + JSON.stringify(bad));
    assert.match(rr.unparsable.join(' '), /a review by teammate has no usable submittedAt/);
  }
  // an edited comment's updatedAt wins; a missing updatedAt falls back to createdAt (not to a note)
  const fall = contestedX([a], [{ login: 'teammate', body: 'holding', createdAt: tmin(10), updatedAt: undefined, authorAssociation: 'MEMBER' }]);
  assert.equal(fall.contested, true);
  assert.deepEqual(fall.unparsable, []);
  // a review at an older head with a bad time is not about this head: no note
  assert.deepEqual(contestedX([a, { ...rvw('CHANGES_REQUESTED', 'teammate', 'no', 10, 'f'.repeat(40)), submittedAt: 'x' }], []).unparsable, []);
});

test('t/1725 (1): decideActions returns the unparsable notes, the ready ping still goes out (no suppression), and run() logs each as a WARN', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const { owner, infra, gateFile, ...result } = it;
  const head = result.meta.headSha;
  const mk = () => {
    const c = structuredClone(result);
    c.facts.roleReview.reviews = c.facts.roleReview.reviews.map((r) => (r.state === 'APPROVED' ? { ...r, submittedAt: 'garbage' } : r));
    c.facts.roleReview.comments = [{ login: 'teammate', body: 'wait', createdAt: new Date(T6196).toISOString(), updatedAt: new Date(T6196).toISOString(), authorAssociation: 'MEMBER' }];
    return { ...c, owner, infra, gateFile };
  };
  const d = decideActions([mk()], EMPTY(), T6196, { actClasses: new Set(), dryRun: false });
  assert.ok(Array.isArray(d.notes));
  assert.ok(d.notes.some((n) => n.pr === result.number && /approval at the head has no usable submittedAt/.test(n.note)), JSON.stringify(d.notes));
  const t = tmpEnv(); const s = spy();
  try {
    const f = async () => ({ results: [mk()], calls: { total: 1 } });
    await run(base(t, { sendPings: false }), deps(s, { facts: f }));
    assert.ok(s.lines.some((l) => /^WARN: #\d+ contested-after-approval: an approval at the head has no usable submittedAt/.test(l)), s.lines.join('\n'));
  } finally { t.done(); }
});

// ---------------- t/1785: a change request that names a role is bound to that role, not to every role of the shared App login (the #6548 false ping) ----------------

test('t/1785: roleOfBlock reads the role a change request or dismissal names (first line only, fixed vocabulary), else null', () => {
  const b = (body) => ({ body });
  assert.equal(roleOfBlock(b('Changes requested (Tech Lead): fix the lock')), 'Tech Lead');
  assert.equal(roleOfBlock(b('Changes requested (TL): x')), 'Tech Lead');
  assert.equal(roleOfBlock(b('changes requested (Security): x')), 'Security', 'the phrase is case-insensitive');
  assert.equal(roleOfBlock(b('Request changes (Quality): x')), 'Quality');
  assert.equal(roleOfBlock(b('Requested changes (SO): x')), 'Second Opinion');
  assert.equal(roleOfBlock(b('Dismissed (Design): stale')), 'Design');
  assert.equal(roleOfBlock(b('Changes requested (The Intern): x')), null, 'a role outside the vocabulary is not a role');
  assert.equal(roleOfBlock(b('Approved (Quality): ok')), null, 'an approval is not a block');
  assert.equal(roleOfBlock(b('Please fix this.\nChanges requested (Tech Lead): later line')), null, 'first line only');
  assert.equal(roleOfBlock(b('')), null);
  // roleOfReview shares the same vocabulary (the refactor must not change what an approval names)
  assert.equal(roleOfReview(b('Approved (TL): ok')), 'Tech Lead');
  assert.equal(roleOfReview(b('Approved (Tech-Lead): ok')), 'Tech Lead');
  assert.equal(roleOfReview(b('Approved (SO): ok')), 'Second Opinion');
  assert.equal(roleOfReview(b('Approved (Quality): ok')), 'Quality');
  assert.equal(roleOfReview(b('Approved (The Intern): ok')), null, 'a role outside the vocabulary names no role');
  assert.equal(roleOfReview(b('Changes requested (Quality): x')), null);
  assert.equal(roleOfBlock(null), null);
  assert.equal(roleOfBlock({}), null);
});

test('t/1785: approvalsAtHead: a change request that NAMES a role withdraws only that role; one that names none still withdraws every approval by the login (the fail-safe)', () => {
  const head = HEADX;
  const q = rvw('APPROVED', APPR, 'Approved (Quality): ok', 0);
  const sec = rvw('APPROVED', APPR, 'Approved (Security): ok', 1);
  const roles = (reviews) => approvalsAtHead(reviews, head).map(roleOfReview).sort();
  assert.deepEqual(roles([q, rvw('CHANGES_REQUESTED', APPR, 'Changes requested (Tech Lead): no', 3)]), ['Quality'], 'the #6548 case: TL asks for changes AFTER Quality approved: Quality stands');
  assert.deepEqual(roles([q, sec, rvw('CHANGES_REQUESTED', APPR, 'Changes requested (Tech Lead): no', 3)]), ['Quality', 'Security']);
  assert.deepEqual(roles([q, sec, rvw('CHANGES_REQUESTED', APPR, 'Changes requested (Quality): no', 3)]), ['Security'], 'a change request by Quality withdraws Quality\'s own approval only');
  assert.deepEqual(roles([q, sec, rvw('CHANGES_REQUESTED', APPR, 'Changes requested (Security): no', 3)]), ['Quality']);
  assert.deepEqual(roles([q, sec, rvw('CHANGES_REQUESTED', APPR, 'please fix the lock', 3)]), [], 'a change request naming no role keeps the fail-safe: it withdraws every approval');
  assert.deepEqual(roles([q, sec, rvw('DISMISSED', APPR, '', 3)]), [], 'an empty-body dismissal names no role: it withdraws every approval');
  assert.deepEqual(roles([q, rvw('DISMISSED', APPR, 'Dismissed (Tech Lead): stale', 3)]), ['Quality'], 'a named dismissal withdraws only its role');
  assert.deepEqual(roles([q, sec, rvw('DISMISSED', APPR, 'Approved (Quality): withdrawn', 3)]), ['Security'], 'a dismissal that names its role through an Approved (Role) body withdraws only that role too');
  assert.deepEqual(roles([q, rvw('CHANGES_REQUESTED', APPR, 'Changes requested (The Intern): no', 3)]), [], 'a role outside the vocabulary names no role: fail-safe');
  assert.deepEqual(roles([rvw('CHANGES_REQUESTED', APPR, 'Changes requested (Tech Lead): no', 0), q]), ['Quality'], 'an OLDER change request never withdrew a later approval');
  // the Tech Lead then approves: both stand
  assert.deepEqual(roles([q, rvw('CHANGES_REQUESTED', APPR, 'Changes requested (Tech Lead): no', 3), rvw('APPROVED', APPR, 'Approved (Tech Lead): fixed', 6)]), ['Quality', 'Tech Lead']);
  // a change request at ANOTHER head never counts here
  assert.deepEqual(roles([q, { ...rvw('CHANGES_REQUESTED', APPR, 'please fix', 3), commitId: 'f'.repeat(40) }]), ['Quality']);
});

test('t/1785: the #6548 case end to end: Quality approved, then the Tech Lead asked for changes at the same head: NO reviewer is pinged, NO ready ping, and the skip reason names the contest', async () => {
  const base = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196);
  const head = base.meta.headSha;
  const APP = 'ai-triad-reviewer-jpsnover[bot]';
  const T = '2026-12-07T05:00:00Z';
  const at = (min) => new Date(Date.parse(T) + min * 60000).toISOString();
  const withReviews = (reviews) => { const it = structuredClone(base); it.facts.roleReview = { ...it.facts.roleReview, reviewerAppLogin: APP, headSha: head, reviews, comments: [] }; return it; };
  const review = (state, body, min) => ({ state, commitId: head, login: APP, submittedAt: at(min), body, authorAssociation: 'COLLABORATOR' });
  const quality = review('APPROVED', 'Approved (Quality): ok', 0);
  const security = review('APPROVED', 'Approved (Security): ok', 1);
  const tlRequest = review('CHANGES_REQUESTED', 'Changes requested (Tech Lead): the lock', 3);
  const reviewerPings = (r) => r.actions.filter((a) => a.template === 'ping-reviewer');
  const both = decide([withReviews([quality, security, tlRequest])], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.equal(reviewerPings(both).length, 0, 'no reviewer is told "waiting for your review": ' + JSON.stringify(reviewerPings(both)));
  assert.equal(approvedPings(both).length, 0, 'no ready ping: the request is newer than the approvals');
  assert.ok(both.skipped.some((x) => /contested after the approval \(CHANGES_REQUESTED review by ai-triad-reviewer/.test(x.reason)), JSON.stringify(both.skipped));
  // control: the same reviews without the change request ping the owner as ready (the approvals are real)
  assert.equal(approvedPings(decide([withReviews([quality, security])], EMPTY(), T6196, { actClasses: ACT_ALL })).length, 1);
  // the fail-safe stays: a change request that names no role withdraws every approval, so a reviewer is asked again
  const anon = decide([withReviews([quality, security, review('CHANGES_REQUESTED', 'please fix the lock', 3)])], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.equal(approvedPings(anon).length, 0);
  assert.ok(reviewerPings(anon).length >= 1, 'with no approval left, a reviewer is pinged as before');
  // the Tech Lead approves later: the request is cleared and the owner gets the ready ping
  assert.equal(approvedPings(decide([withReviews([quality, security, tlRequest, review('APPROVED', 'Approved (Tech Lead): fixed', 6)])], EMPTY(), T6196, { actClasses: ACT_ALL })).length, 1);
});

// ---------------- t/1831: the REFUSED line of a failed open-PR list names the stage and the cause (12-10 13:40Z) ----------------

test('t/1831: run() with the open-PR list failing: exit 3, nothing acted on, and the REFUSED line says "list open PRs:", the stderr line and the exit code (up to 500 characters)', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    const failing = () => { throw Object.assign(new Error('Command failed: gh api --paginate --slurp repos/o/r/pulls?state=open&per_page=100'), { stderr: 'gh: HTTP 401: Bad credentials\n', status: 1 }); };
    const code = await run(base(t, { sendPings: true }), deps(s, { ghRead: failing, budget: async () => {}, now: () => T6196 }));
    assert.equal(code, 3);
    assert.deepEqual(s.writes, []);
    const line = s.lines.find((l) => / REFUSED: /.test(l));
    assert.ok(line, 'a REFUSED line: ' + s.lines.join(' | '));
    assert.match(line, / REFUSED: list open PRs: Command failed: gh api --paginate --slurp repos\/o\/r\/pulls\?state=open&per_page=100 \| stderr: gh: HTTP 401: Bad credentials \| exit 1$/);
    assert.match(line, /calls=0/);
  } finally { t.done(); }
});

test('t/1831: the REFUSED reason is cut at 500 characters, not 200', async () => {
  const t = tmpEnv(); const s = spy();
  try {
    // not the list call (whyOf already caps its own text at 400): any other failure of the facts step, as one long line
    const failing = async () => { throw new Error('the facts step failed: ' + 'x'.repeat(900)); };
    await run(base(t, { sendPings: true }), deps(s, { facts: failing, now: () => T6196 }));
    const line = s.lines.find((l) => / REFUSED: /.test(l));
    const reason = line.slice(line.indexOf(' REFUSED: ') + ' REFUSED: '.length);
    assert.ok(reason.length > 200, 'longer than the old cut: ' + reason.length);
    assert.equal(reason.length, 500, 'cut at exactly 500');
  } finally { t.done(); }
});

test('t/2815: prFilesOf reads every page of names, and throws on a failed read or at the 3000-file cap (never a silent empty list)', () => {
  assert.deepEqual(prFilesOf('o/r', 7, (args) => { assert.ok(args.includes('--paginate')); return 'a.ts\r\nb.ts\n\n'; }), ['a.ts', 'b.ts']);
  assert.throws(() => prFilesOf('o/r', 7, () => { throw new Error('gh: HTTP 502'); }), /502/);
  assert.throws(() => prFilesOf('o/r', 7, () => Array.from({ length: 3000 }, (_, i) => `f${i}.ts`).join('\n')), /3000-file cap/);
});

// t/3343: enqueue-pr refuses a one-ticket small train for up to 2 hours, so "approved and not queued" is not late during that wait.
test('t/3343: no ready ping and no follow-up while the small-change wait holds the train; the hour then runs from the first ping', async () => {
  const it = await itemOf('pr-6196-approved-green-dropped-from-queue', T6196, { owner: { to: 'conductor-id', why: 't', fallback: false } });
  const held = { ...it, smallTrainHold: '12/07, 03:30 EST' };
  const during = decide([held], EMPTY(), T6196, { actClasses: ACT_ALL });
  assert.deepEqual(during.actions, []);
  assert.match(during.skipped.map((x) => x.reason).join(' | '), /small-change wait until 12\/07, 03:30 EST/);
  // the episode starts while held; the wait ends 90 minutes later and the owner hears once, with no follow-up in the next tick
  const seen = recordResults(EMPTY(), { done: [], seen: episodesToSee([held]) }, T6196);
  const after = T6196 + 90 * 60000;
  const first = decide([it], seen, after, { actClasses: ACT_ALL });
  assert.deepEqual(first.actions.map((a) => a.template), ['ping-approved']);
  const told = recordResults(seen, { done: first.actions, seen: episodesToSee([it]) }, after);
  assert.deepEqual(decide([it], told, after + 3599000, { actClasses: ACT_ALL }).actions, [], 'an hour from the ping, not from the episode');
  assert.deepEqual(decide([it], told, after + 3600000, { actClasses: ACT_ALL }).actions.map((a) => a.template), ['ping-conductor']);
});

test('t/3343: smallTrainHeld reads the PR and applies the enqueue check', () => {
  const NOW = Date.parse('2026-12-25T11:00:00Z');
  const ghRead = ({ branch = 'train/devops-20261225z', title = 'train/devops-20261225z: one thing', body = 't/1 only' } = {}) => (args) => {
    const what = args.join(' ');
    if (what.includes('/files?')) return JSON.stringify(['a.mjs', 3, 1]);
    if (what.includes('graphql')) return JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { nodes: [] } } } } });
    if (what.includes('.changed_files')) return '1';
    return JSON.stringify({ head: { ref: branch }, title, body, user: { login: 'someone' }, created_at: '2026-12-25T10:00:00Z' });
  };
  assert.equal(smallTrainHeld(REPO, 1, NOW, ghRead({ body: '| Ticket | Change |\n|---|---|\n| t/1 | x |' })).hold, true);
  assert.equal(smallTrainHeld(REPO, 1, NOW, ghRead({ body: '| Ticket | Change |\n|---|---|\n| t/1 | x |\n| t/2 | y |' })).hold, false, 'two tickets are not held');
  assert.equal(smallTrainHeld(REPO, 1, NOW + 3600000, ghRead({ body: '| Ticket | Change |\n|---|---|\n| t/1 | x |' })).hold, false, 'the wait is over at 2 h');
});

test('t/3343 runner: a held train is not pinged; an unreadable wait is pinged as before, with a WARN', async () => {
  for (const [smallTrainOf, pinged, line] of [
    [async () => ({ hold: true, untilText: '12/07, 03:30 EST', warns: [] }), 0, /small-change wait until/],
    [async () => { throw new Error('boom'); }, 1, /WARN: #6196 could not read whether the small-change wait holds it \(boom\)/],
  ]) {
    const t = tmpEnv(); const s = spy();
    try {
      assert.equal(await run(base(t, { dryRun: true, sendPings: true }), deps(s, { facts: await facts6196(), smallTrainOf })), 0);
      assert.equal(s.lines.filter((l) => /WOULD ping owner-id \(ping-approved\): #6196/.test(l)).length, pinged, s.lines.join('\n'));
      assert.match(s.lines.join('\n') + fs.readFileSync(t.log, 'utf8'), line);
    } finally { t.done(); }
  }
});
