// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2136: a red job of a monitored workflow (health-monitor.yml) pings its owner once per streak and once more after 24 h; a green job clears; an unreadable read is a WARN, never green.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  planMonitor, applyMonitorPings, monitorRunOf, monitorsProblem, monitorOwnerOf, MONITOR_OWNER_IDS, MONITOR_WALK_CAP, MONITORED_WORKFLOWS, MONITOR_REPING_HOURS,
} from './pr-doctor-monitor.mjs';
import { TEMPLATES, ledgerProblem, recordResults, applyValve } from './pr-doctor-decide.mjs';
import { run } from './pr-doctor-sweep.mjs';

const NOW = Date.parse('2026-12-12T22:00:00Z');
const H = 3600000;
const FILE = 'health-monitor.yml';
const RUNOF = (id, at = '2026-12-12T21:01:38Z') => ({ id, url: `https://github.com/o/r/actions/runs/${id}`, at });
const J = (name, conclusion, step = null) => ({ name, conclusion, step });
const OBS = (jobs, over = {}) => ({ ok: true, run: RUNOF(500), jobs, since: {}, ...over });
const SINCE = (id, at, atLeast = false) => ({ ...RUNOF(id, at), atLeast });
const RED = (name, over = {}) => ({ since: SINCE(480, '2026-12-04T06:19:00Z'), step: 'Test the drift predicate', pings: [], runUrl: RUNOF(500).url, runId: 500, ...over });
const iso = (ms) => new Date(ms).toISOString();

test('a red job with no state: ONE first ping to its owner (staging-role-drift is DeployAzure) naming the job, the step, when it went red, the first red run and the newest run; a green job is not in the state', () => {
  const o = OBS([J('staging-role-drift', 'failure', 'Test the drift predicate'), J('ci-gate-like', 'success')], { since: { 'staging-role-drift': SINCE(480, '2026-12-04T06:19:00Z') } });
  const { state, actions } = planMonitor(FILE, o, {}, NOW);
  assert.equal(actions.length, 1);
  const a = actions[0];
  assert.equal(a.to, MONITOR_OWNER_IDS.DeployAzure);
  assert.equal(a.template, 'ping-monitor-red'); assert.equal(a.class, 'monitor-red'); assert.equal(a.action, 'ping'); assert.equal(a.pr, null);
  assert.match(a.need, /^health-monitor\.yml on main is RED: staging-role-drift \(step Test the drift predicate\), red since 2026-12-04, first red run https:\/\/github\.com\/o\/r\/actions\/runs\/480, newest https:\/\/github\.com\/o\/r\/actions\/runs\/500\./);
  assert.match(a.need, /one more ping; a green run of the job clears it/);
  assert.ok(TEMPLATES['ping-monitor-red'](a).startsWith('PR doctor (automated, t/2136): health-monitor.yml on main is RED'));
  assert.deepEqual(Object.keys(state), ['staging-role-drift']);
  assert.deepEqual(state['staging-role-drift'].pings, []);
});

test('owners: an unlisted (and every new) job goes to the DevOps Lead; two jobs of one owner are ONE ping; two owners are two pings; an unwalked start says AT LEAST', () => {
  assert.equal(monitorOwnerOf('staging-role-drift'), 'DeployAzure');
  assert.equal(monitorOwnerOf('some-new-job'), 'DevOps Lead');
  const o = OBS([J('b-job', 'failure', 'S1'), J('a-job', 'failure', 'S2'), J('staging-role-drift', 'failure', 'S3')]);
  const { actions } = planMonitor(FILE, o, {}, NOW);
  assert.equal(actions.length, 2, 'one ping per owner');
  const lead = actions.find((a) => a.to === MONITOR_OWNER_IDS['DevOps Lead']);
  const deploy = actions.find((a) => a.to === MONITOR_OWNER_IDS.DeployAzure);
  assert.deepEqual(lead.jobs, ['a-job', 'b-job'], 'sorted, both in one ping');
  assert.deepEqual(deploy.jobs, ['staging-role-drift']);
  assert.match(lead.need, /a-job \(step S2\), red since AT LEAST 2026-12-12, first red run .*\/500; b-job \(step S1\)/, 'no walk-back result: the newest run is the start and it says AT LEAST');
});

test('once per streak: a still-red sweep before 24 h repeats nothing; at 24 h exactly ONE more (STILL RED, the last of the streak); never a third', () => {
  const red = (pings) => ({ 'staging-role-drift': RED('x', { pings }) });
  const o = OBS([J('staging-role-drift', 'failure', 'Test the drift predicate')]);
  assert.deepEqual(planMonitor(FILE, o, red([iso(NOW - 10 * H)]), NOW).actions, []);
  assert.deepEqual(planMonitor(FILE, o, red([iso(NOW - (MONITOR_REPING_HOURS * H - 1000))]), NOW).actions, [], 'a second short of 24 h');
  const again = planMonitor(FILE, o, red([iso(NOW - MONITOR_REPING_HOURS * H)]), NOW).actions;
  assert.equal(again.length, 1);
  assert.match(again[0].need, /STILL RED after 24 h \(this is the last ping of this streak\): staging-role-drift/);
  assert.equal(again[0].kind, 'again');
  assert.deepEqual(planMonitor(FILE, o, red([iso(NOW - 100 * H), iso(NOW - 76 * H)]), NOW).actions, [], 'two pings is the limit of a streak');
});

test('green clears: a success of the job removes its streak, a LATER red is a new streak with a new first ping; skipped and absent say nothing', () => {
  const prev = { 'staging-role-drift': RED('x', { pings: [iso(NOW - 2 * H)] }) };
  const green = planMonitor(FILE, OBS([J('staging-role-drift', 'success')]), prev, NOW);
  assert.deepEqual(green.state, {}); assert.deepEqual(green.actions, []);
  const later = planMonitor(FILE, OBS([J('staging-role-drift', 'failure', 'S')], { since: { 'staging-role-drift': SINCE(520, '2026-12-13T05:00:00Z') } }), green.state, NOW + 8 * H);
  assert.equal(later.actions.length, 1); assert.equal(later.actions[0].kind, 'first');
  assert.match(later.actions[0].need, /red since 2026-12-13/);
  // skipped: the streak and its ping count are kept, nothing is sent; absent from the run: kept too
  const skipped = planMonitor(FILE, OBS([J('staging-role-drift', 'skipped')]), prev, NOW);
  assert.deepEqual(Object.keys(skipped.state), ['staging-role-drift']); assert.deepEqual(skipped.actions, []);
  const absent = planMonitor(FILE, OBS([J('other', 'success')]), prev, NOW);
  assert.deepEqual(Object.keys(absent.state), ['staging-role-drift']);
  // a red job whose first ping was never sent (the send failed) is retried even if the newest run skipped it
  const retry = planMonitor(FILE, OBS([J('staging-role-drift', 'skipped')]), { 'staging-role-drift': RED('x', { pings: [] }) }, NOW);
  assert.equal(retry.actions.length, 1);
});

// Quality p/119#383: the pins that were missing.
test('a skipped, cancelled or null job with NO state starts NO streak and pings nobody (only a failure starts one)', () => {
  for (const conclusion of ['skipped', 'cancelled', null, 'neutral', 'timed_out', 'startup_failure']) {
    const r = planMonitor(FILE, OBS([J('x', conclusion)]), {}, NOW);
    assert.deepEqual(r.state, {}, String(conclusion));
    assert.deepEqual(r.actions, [], String(conclusion));
  }
  const red = planMonitor(FILE, OBS([J('x', 'failure', 'S')]), {}, NOW);
  assert.equal(red.actions.length, 1);
  assert.equal(red.actions[0].acting, false, 'a ping, never an acting action');
  assert.equal(red.actions[0].mode, 'ping');
});

test('two jobs of the SAME owner, one due for a first ping and one for the 24 h one, in ONE sweep: two actions, one of each kind, each with its own text', () => {
  const prev = { 'b-job': RED('x', { pings: [iso(NOW - 25 * H)] }) };   // b-job was pinged 25 h ago; a-job is new
  const { actions } = planMonitor(FILE, OBS([J('a-job', 'failure', 'SA'), J('b-job', 'failure', 'SB')]), prev, NOW);
  assert.equal(actions.length, 2);
  const first = actions.find((a) => a.kind === 'first');
  const again = actions.find((a) => a.kind === 'again');
  assert.ok(first && again, 'one of each kind');
  assert.equal(first.to, again.to, 'the same owner (the DevOps Lead)');
  assert.deepEqual(first.jobs, ['a-job']); assert.deepEqual(again.jobs, ['b-job']);
  assert.match(first.need, /is RED: a-job/); assert.ok(!first.need.includes('b-job'));
  assert.match(again.need, /STILL RED after 24 h .*b-job/); assert.ok(!again.need.includes('a-job'));
  assert.notEqual(first.key, again.key);
});

test('the streak start kept in the state WINS over a fresh walk-back result (the start never moves while the job stays red)', () => {
  const prev = { 'staging-role-drift': RED('x', { since: SINCE(480, '2026-12-04T06:19:00Z'), pings: [iso(NOW - H)] }) };
  const o = OBS([J('staging-role-drift', 'failure', 'S')], { since: { 'staging-role-drift': SINCE(999, '2026-12-12T01:00:00Z') } });
  const { state } = planMonitor(FILE, o, prev, NOW);
  assert.equal(state['staging-role-drift'].since.id, 480);
  assert.equal(state['staging-role-drift'].since.at, '2026-12-04T06:19:00Z');
});

test('runner, TWO monitored files with the same job name: a ping sent for one file never stamps the other file\'s job', async () => {
  const t = tmpEnv();
  try {
    const s = spy();
    s.appRun = async (app, cmd, args) => { if (/other\.yml/.test(args.body)) throw new Error('daemon down'); s.pings.push({ to: args.to, body: args.body }); return { ping: 'p/1#1' }; };
    const monitorRun = async (file) => OBS([J('shared-job', 'failure', 'S')], { run: RUNOF(file === FILE ? 500 : 600) });
    const d = rdeps(s, NOW, monitorRun);
    await run(baseOpts(t, { monitors: [FILE, 'other.yml'] }), d);
    assert.equal(s.pings.length, 1, 'the ping for health-monitor.yml went, the one for other.yml failed');
    assert.match(s.pings[0].body, /health-monitor\.yml on main is RED/);
    const saved = JSON.parse(fs.readFileSync(t.ledger, 'utf8')).monitors;
    assert.deepEqual(saved[FILE]['shared-job'].pings, [iso(NOW)], 'stamped: its ping was sent');
    assert.deepEqual(saved['other.yml']['shared-job'].pings, [], 'NOT stamped: its ping was never sent, so the next sweep retries');
  } finally { t.done(); }
});

test('names in the ping are sanitised and a run URL that is not a github.com run URL is shown as "run <id>"; the template carries no free text', () => {
  const o = OBS([J('@everyone <b>x</b>', 'failure', 'step `rm` | $(x)')], { run: { id: 7, url: 'http://evil.example/x', at: '2026-12-12T21:01:38Z' } });
  const { actions } = planMonitor(FILE, o, {}, NOW);
  assert.ok(!/[<>@`|$]/.test(actions[0].need), actions[0].need);
  assert.match(actions[0].need, /newest run 7/);
  assert.ok(!actions[0].need.includes('evil.example'));
});

test('applyMonitorPings stamps ONLY the jobs whose ping was sent', () => {
  const state = { a: RED('a'), b: RED('b') };
  const next = applyMonitorPings(state, ['a'], NOW);
  assert.deepEqual(next.a.pings, [iso(NOW)]); assert.deepEqual(next.b.pings, []);
  assert.deepEqual(state.a.pings, [], 'the input is not mutated');
});

test('monitorsProblem and ledgerProblem: the monitors field is optional, and a malformed one makes the ledger untrusted', () => {
  assert.equal(monitorsProblem(undefined), null);
  assert.equal(monitorsProblem({ [FILE]: { job: RED('x', { pings: [iso(NOW)] }) } }), null);
  for (const bad of [[], 'x', { 'not a workflow': {} }, { [FILE]: [] }, { [FILE]: { job: { pings: [] } } }, { [FILE]: { job: RED('x', { pings: ['nope'] }) } }, { [FILE]: { job: RED('x', { pings: [iso(NOW), iso(NOW), iso(NOW)] }) } }, { [FILE]: { job: { ...RED('x'), since: { at: 'nope' } } } }]) {
    assert.ok(monitorsProblem(bad), JSON.stringify(bad).slice(0, 80));
  }
  const base = { version: 1, keys: {}, episodes: {}, days: {} };
  assert.equal(ledgerProblem(base), null, 'an old ledger without monitors is fine');
  assert.equal(ledgerProblem({ ...base, monitors: { [FILE]: { job: RED('x') } } }), null);
  assert.ok(ledgerProblem({ ...base, monitors: 'x' }));
});

test('recordResults: monitor state is kept (other workflows too), a sent monitor ping counts in the DAILY valve but writes no key, and the result is a trusted ledger', () => {
  const ledger = { version: 1, keys: {}, episodes: {}, days: {}, monitors: { 'other.yml': { j: RED('x') } } };
  const done = [{ monitor: true, file: FILE, jobs: ['staging-role-drift'], key: 'monitor-red@health-monitor:DeployAzure:first', action: 'ping', pr: null }];
  const next = recordResults(ledger, { done, monitors: { [FILE]: { 'staging-role-drift': RED('x', { pings: [iso(NOW)] }) } } }, NOW);
  assert.deepEqual(Object.keys(next.monitors).sort(), ['health-monitor.yml', 'other.yml']);
  assert.deepEqual(next.keys, {}, 'no ledger key of a new shape');
  assert.equal(next.days['2026-12-12'], 1);
  assert.equal(ledgerProblem(next), null);
  const v = applyValve([{ monitor: true, key: 'k', action: 'ping', pr: null }], next, NOW, { perDay: 1 });
  assert.equal(v.run.length, 0, 'the one daily action is used up by the monitor ping: it shares the doctor valve');
});

// ---- the reader, with a fake gh ----
function fakeGh(runs, jobsByRun) {
  const calls = [];
  const gh = (args) => {
    const u = args.join(' '); calls.push(u);
    if (u.includes('/workflows/')) return JSON.stringify(runs);
    const id = Number(/runs\/(\d+)\/jobs/.exec(u)[1]);
    if (!(id in jobsByRun)) throw new Error(`gh: HTTP 404 for run ${id}`);
    return JSON.stringify(jobsByRun[id]);
  };
  gh.calls = calls;
  return gh;
}
const RUNS = (ids) => ids.map((id) => RUNOF(id, `2026-12-${String(12 - (500 - id)).padStart(2, '0')}T01:00:00Z`));

test('monitorRunOf: a NEW red job walks back to the real start of its streak: failure moves it back, skipped and absent runs are passed over, success ends it', () => {
  const gh = fakeGh(RUNS([500, 499, 498, 497, 496]), {
    500: [J('d', 'failure', 'Test'), J('e', 'success')],
    499: [J('d', 'failure', 'Test')],
    498: [J('d', 'skipped')],
    497: [J('e', 'success')],   // d absent
    496: [J('d', 'success')],
  });
  const r = monitorRunOf('o/r', gh, FILE, {});
  assert.equal(r.ok, true); assert.equal(r.run.id, 500);
  assert.deepEqual(r.jobs.map((j) => [j.name, j.conclusion, j.step]), [['d', 'failure', 'Test'], ['e', 'success', null]]);
  assert.equal(r.since.d.id, 499, 'the oldest consecutive failure; 498 skipped and 497 absent are passed over; 496 is the success that ends it');
  assert.equal(r.since.d.atLeast, false);
  assert.equal(r.since.e, undefined);
});

test('monitorRunOf: a SKIPPED run in the middle of a streak does not end it (the job runs on one cron only): the start is the older failure behind it', () => {
  const gh = fakeGh(RUNS([500, 499, 498, 497, 496]), {
    500: [J('d', 'failure', 'T')],
    499: [J('d', 'skipped')],
    498: [J('d', 'skipped')],
    497: [J('d', 'failure', 'T')],
    496: [J('d', 'success')],
  });
  const r = monitorRunOf('o/r', gh, FILE, {});
  assert.equal(r.since.d.id, 497);
  assert.equal(r.since.d.atLeast, false);
});

test('monitorRunOf: a job that already has state is NOT walked again (two calls only); a streak that reaches the cap or the end of the list is AT LEAST; no run = no streak', () => {
  const ids = Array.from({ length: 60 }, (_, i) => 500 - i);
  const allRed = Object.fromEntries(ids.map((id) => [id, [J('d', 'failure', 'T')]]));
  const known = fakeGh(RUNS(ids), allRed);
  const r1 = monitorRunOf('o/r', known, FILE, { d: RED('x') });
  assert.equal(known.calls.length, 2, 'the run list and the newest run\'s jobs');
  assert.deepEqual(r1.since, {});
  const fresh = fakeGh(RUNS(ids), allRed);
  const r2 = monitorRunOf('o/r', fresh, FILE, {});
  assert.equal(r2.since.d.atLeast, true);
  assert.equal(r2.since.d.id, 500 - MONITOR_WALK_CAP, 'the walk stops at the cap');
  assert.equal(fresh.calls.length, 2 + MONITOR_WALK_CAP);
  const short = fakeGh(RUNS([500, 499]), { 500: [J('d', 'failure')], 499: [J('d', 'failure')] });
  assert.equal(monitorRunOf('o/r', short, FILE, {}).since.d.atLeast, true, 'the list ended without a success');
  assert.deepEqual(monitorRunOf('o/r', fakeGh([], {}), FILE, {}), { ok: true, run: null, jobs: [], since: {} });
});

test('monitorRunOf: any failed or malformed read is { ok: false }, never green', () => {
  const boom = monitorRunOf('o/r', () => { throw new Error('gh: HTTP 502\nsecond line'); }, FILE, {});
  assert.equal(boom.ok, false); assert.equal(boom.reason, 'gh: HTTP 502');
  assert.equal(monitorRunOf('o/r', () => '{"x":1}', FILE, {}).ok, false, 'a run list that is not a list');
  const noJobs = fakeGh(RUNS([500]), {});
  assert.equal(monitorRunOf('o/r', noJobs, FILE, {}).ok, false, 'the newest run\'s jobs could not be read');
  const notList = (args) => (args.join(' ').includes('/workflows/') ? JSON.stringify(RUNS([500])) : '{"jobs":1}');
  assert.equal(monitorRunOf('o/r', notList, FILE, {}).ok, false, 'a jobs reply that is not a list');
});

// ---- the runner ----
function tmpEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2136-'));
  return { dir, ledger: path.join(dir, 'pr-doctor.json'), log: path.join(dir, 'pr-doctor.log'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const baseOpts = (t, extra = {}) => ({ repo: 'o/r', ledger: t.ledger, log: t.log, dryRun: false, sendPings: true, actClasses: new Set(), initLedger: true, appTokenEnv: 'X', daemon: 'http://127.0.0.1:1', maxPerDay: 40, ...extra });
function spy() {
  const s = { pings: [], lines: [] };
  s.writer = { tokens: { reads: 'app', comment: 'app', rerun: 'user' }, write: () => ({ ok: true }) };
  s.appRun = async (app, cmd, args) => { s.pings.push({ to: args.to, body: args.body }); return { ping: 'p/1#1' }; };
  s.out = (l) => s.lines.push(l);
  return s;
}
const rdeps = (s, now, monitorRun) => ({
  writer: s.writer, appRun: s.appRun, out: s.out, now: () => now, budget: async () => {}, ghApp: Object.assign(() => '', { usesApp: true }), ghUser: () => '',
  ownerOf: async () => ({ to: 'x', why: 't' }), infraOf: () => false, facts: async () => ({ results: [], calls: { total: 1, list: 1, perPr: {} } }), monitorRun,
});
const RED_OBS = () => OBS([J('staging-role-drift', 'failure', 'Test the drift predicate')], { since: { 'staging-role-drift': SINCE(480, '2026-12-04T06:19:00Z') } });

test('runner: with NO open PR the red monitor job is still read and its owner pinged ONCE; the next sweeps repeat nothing before 24 h; at 24 h one more; then never; the log says what was seen', async () => {
  const t = tmpEnv();
  try {
    let s = spy();
    assert.equal(await run(baseOpts(t), rdeps(s, NOW, async () => RED_OBS())), 0);
    assert.deepEqual(s.pings.map((p) => p.to), [MONITOR_OWNER_IDS.DeployAzure]);
    assert.match(s.pings[0].body, /^PR doctor \(automated, t\/2136\): health-monitor\.yml on main is RED: staging-role-drift /);
    assert.ok(s.lines.some((l) => l === 'monitor health-monitor.yml: newest run 500, RED jobs: staging-role-drift, 1 ping(s) due'), s.lines.join('\n'));
    const saved = JSON.parse(fs.readFileSync(t.ledger, 'utf8'));
    assert.deepEqual(saved.monitors[FILE]['staging-role-drift'].pings, [iso(NOW)]);
    assert.equal(saved.days['2026-12-12'], 1, 'it used one action of the doctor\'s daily valve');
    assert.equal(ledgerProblem(saved), null);
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 8 * H, async () => RED_OBS()));
    assert.deepEqual(s.pings, [], 'same streak, 8 h later: nothing');
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 25 * H, async () => RED_OBS()));
    assert.equal(s.pings.length, 1); assert.match(s.pings[0].body, /STILL RED after 24 h/);
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 80 * H, async () => RED_OBS()));
    assert.deepEqual(s.pings, [], 'never a third');
  } finally { t.done(); }
});

test('runner: a green job clears the streak in the ledger; the next red is a fresh streak and pings again', async () => {
  const t = tmpEnv();
  try {
    let s = spy(); await run(baseOpts(t), rdeps(s, NOW, async () => RED_OBS()));
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 2 * H, async () => OBS([J('staging-role-drift', 'success')])));
    assert.deepEqual(s.pings, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(t.ledger, 'utf8')).monitors[FILE], {}, 'cleared');
    assert.ok(s.lines.some((l) => l === 'monitor health-monitor.yml: newest run 500, no red job'), s.lines.join('\n'));
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 4 * H, async () => RED_OBS()));
    assert.equal(s.pings.length, 1, 'a new streak');
  } finally { t.done(); }
});

test('runner: an unreadable run list is a WARN, no ping, and the ledger state is untouched (never read as green)', async () => {
  const t = tmpEnv();
  try {
    let s = spy(); await run(baseOpts(t), rdeps(s, NOW, async () => RED_OBS()));
    const before = JSON.parse(fs.readFileSync(t.ledger, 'utf8')).monitors;
    s = spy();
    assert.equal(await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 30 * H, async () => ({ ok: false, reason: 'HTTP 502' }))), 0);
    assert.deepEqual(s.pings, []);
    assert.ok(s.lines.some((l) => /^WARN: could not read health-monitor\.yml's runs \(HTTP 502\); no monitor ping this run, its state is left as it was/.test(l)), s.lines.join('\n'));
    assert.deepEqual(JSON.parse(fs.readFileSync(t.ledger, 'utf8')).monitors, before);
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + 30 * H, async () => { throw new Error('boom\nsecond'); }));
    assert.deepEqual(s.pings, []); assert.ok(s.lines.some((l) => /WARN: could not read health-monitor\.yml's runs \(boom\)/.test(l)));
  } finally { t.done(); }
});

test('runner: a failed send is not recorded (the next sweep retries); a dry run sends and writes nothing; --no pings mode only says WOULD', async () => {
  const t = tmpEnv();
  try {
    let s = spy(); s.appRun = async () => { throw new Error('daemon down'); };
    assert.equal(await run(baseOpts(t), rdeps(s, NOW, async () => RED_OBS())), 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(t.ledger, 'utf8')).monitors[FILE]['staging-role-drift'].pings, [], 'unsent: still unpinged');
    s = spy(); await run(baseOpts(t, { initLedger: false }), rdeps(s, NOW + H, async () => RED_OBS()));
    assert.equal(s.pings.length, 1, 'retried');
    const t2 = tmpEnv();
    s = spy(); await run(baseOpts(t2, { dryRun: true }), rdeps(s, NOW, async () => RED_OBS()));
    assert.deepEqual(s.pings, []); assert.ok(s.lines.some((l) => /^WOULD ping /.test(l)));
    assert.equal(fs.existsSync(t2.ledger), false, 'a dry run writes no ledger');
    t2.done();
    const t3 = tmpEnv();
    s = spy(); await run(baseOpts(t3, { sendPings: false }), rdeps(s, NOW, async () => RED_OBS()));
    assert.deepEqual(s.pings, []);
    t3.done();
  } finally { t.done(); }
});

test('the monitored workflow list is exactly health-monitor.yml, and the owner ids are the DevOps Lead and DeployAzure', () => {
  assert.deepEqual([...MONITORED_WORKFLOWS], ['health-monitor.yml']);
  assert.deepEqual(MONITOR_OWNER_IDS, { 'DevOps Lead': 'cad2074a-520d-414b-a665-d505a9d24de5', DeployAzure: 'd5e8998c-084e-4e10-85d5-04e7fa7ee3af' });
});
