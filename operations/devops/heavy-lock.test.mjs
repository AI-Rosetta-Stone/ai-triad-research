// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1896: the heavy-run lock. Real directories under a temp folder; the process table and the clock are injected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  acquire, release, status, classify, clearStale, withHeavyLock, backoffMs, defaultProcInfo, parseCli, cli, readOwner, cleanCommandText, defaultCommandText, COMMAND_TEXT_MAX, DEFAULT_WAIT_MS,
  HeavyLockError, OWNERLESS_GRACE_MS, DEFAULT_LOCK_DIR, resolveCommand, waitForMemory, memorySettings, MEM_POLL_MS, DEFAULT_MEM_WAIT_MS,
} from './heavy-lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
function tmp() { const base = fs.mkdtempSync(path.join(os.tmpdir(), 'heavylock-')); return { base, dir: path.join(base, 'locks', 'heavy-run') }; }
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
// a fake process table: pid -> start time ('gone' = not alive)
const table = (m) => (pid) => (m[pid] === undefined || m[pid] === 'gone' ? { alive: false, startTime: null } : { alive: true, startTime: m[pid] });
const noSleep = { sleep: async () => {} };
function clock(start = 1_000_000) { let t = start; return { now: () => t, advance: (ms) => { t += ms; }, sleep: async (ms) => { t += ms; } }; }

test('the default lock directory is the one in the TL rule', () => {
  assert.equal(DEFAULT_LOCK_DIR, 'C:/tmp/c/locks/heavy-run');
});

test('acquire is atomic: of two takers on a free lock exactly one holds it, the other waits and then fails loudly NAMING the owner', async () => {
  const { base, dir } = tmp();
  try {
    const procInfo = table({ 111: 'T1', 222: 'T2' });
    const c = clock();
    const a = await acquire({ dir, agent: 'worker', command: 'mut.mjs', pid: 111, waitMs: 5000 }, { procInfo, ...c });
    assert.match(a.token, /^[0-9a-f]{32}$/);
    const owner = JSON.parse(fs.readFileSync(path.join(dir, 'owner.txt'), 'utf8'));
    assert.equal(owner.pid, 111); assert.equal(owner.startTime, 'T1'); assert.equal(owner.agent, 'worker'); assert.equal(owner.command, 'mut.mjs'); assert.match(owner.utc, /^\d{4}-\d\d-\d\dT/);
    await assert.rejects(() => acquire({ dir, agent: 'quality', pid: 222, waitMs: 5000 }, { procInfo, ...c }), (e) => {
      assert.ok(e instanceof HeavyLockError); assert.equal(e.code, 'busy');
      assert.match(e.message, /held by worker \(pid 111, started T1\), running "mut\.mjs"/);
      assert.match(e.message, /waited 5 s of 5 s/);
      return true;
    });
    assert.ok(fs.existsSync(path.join(dir, 'owner.txt')), 'the owner still holds it');
  } finally { rm(base); }
});

test('a second taker that arrives while the first is still between mkdir and its owner.txt write waits (no clearing inside the grace), and clears an OWNERLESS lock only after it', async () => {
  const { base, dir } = tmp();
  try {
    fs.mkdirSync(dir, { recursive: true });   // the lock directory exists, owner.txt does not (yet)
    const c = clock(fs.statSync(dir).mtimeMs + 1000);
    const early = classify(dir, { procInfo: table({}), now: c.now });
    assert.equal(early.stale, false); assert.match(early.why, /has not written owner\.txt yet/);
    c.advance(OWNERLESS_GRACE_MS + 1000);
    const late = classify(dir, { procInfo: table({}), now: c.now });
    assert.equal(late.stale, true); assert.match(late.why, /ownerless/);
    const got = await acquire({ dir, pid: 5, waitMs: 60000 }, { procInfo: table({ 5: 'S' }), ...c });
    assert.ok(got.token, 'an ownerless lock is cleared and taken');
  } finally { rm(base); }
});

test('STALE: an owner whose pid is gone is cleared and the waiter takes the lock; the clearing is logged', async () => {
  const { base, dir } = tmp();
  try {
    const procInfo = table({ 111: 'T1', 222: 'T2' });
    await acquire({ dir, agent: 'dead-agent', pid: 111 }, { procInfo, ...noSleep });
    procInfo.dead = true;
    const logs = [];
    const got = await acquire({ dir, agent: 'new-agent', pid: 222, waitMs: 5000 }, { procInfo: table({ 222: 'T2' }), log: (m) => logs.push(m), ...noSleep });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'owner.txt'), 'utf8')).agent, 'new-agent');
    assert.ok(got.token);
    assert.match(logs.join('\n'), /cleared a stale lock \(its owner pid 111 is gone\); was held by dead-agent/);
    assert.deepEqual(fs.readdirSync(path.dirname(dir)).filter((n) => n.includes('.stale-')), [], 'no stale directory is left behind');
  } finally { rm(base); }
});

test('PID REUSE: a live pid whose start time differs from the recorded one is stale; the same pid with the same start time is BUSY and is never cleared', async () => {
  const { base, dir } = tmp();
  try {
    await acquire({ dir, agent: 'a', pid: 111 }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    const reused = classify(dir, { procInfo: table({ 111: 'OTHER-START' }) });
    assert.equal(reused.stale, true); assert.match(reused.why, /pid 111 is alive but started OTHER-START, not T1: the pid was reused/);
    const same = classify(dir, { procInfo: table({ 111: 'T1' }) });
    assert.equal(same.stale, false); assert.match(same.why, /owner is alive/);
    const c = clock();
    await assert.rejects(() => acquire({ dir, agent: 'b', pid: 222, waitMs: 3000 }, { procInfo: table({ 111: 'T1', 222: 'X' }), ...c }), /held by a \(pid 111/);
    const taken = await acquire({ dir, agent: 'b', pid: 222, waitMs: 3000 }, { procInfo: table({ 111: 'REUSED', 222: 'X' }), ...noSleep });
    assert.ok(taken.token, 'a reused-pid lock was cleared');
  } finally { rm(base); }
});

test('a start time that cannot be READ never makes a lock stale (fail safe: only proof clears)', async () => {
  const { base, dir } = tmp();
  try {
    await acquire({ dir, agent: 'a', pid: 111 }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    const unreadable = classify(dir, { procInfo: (pid) => ({ alive: true, startTime: null }) });
    assert.equal(unreadable.stale, false);
    const noRecorded = JSON.parse(fs.readFileSync(path.join(dir, 'owner.txt'), 'utf8')); noRecorded.startTime = null;
    fs.writeFileSync(path.join(dir, 'owner.txt'), JSON.stringify(noRecorded));
    assert.equal(classify(dir, { procInfo: table({ 111: 'ANY' }) }).stale, false, 'no recorded start time: alive pid = busy');
  } finally { rm(base); }
});

test('a lock whose owner.txt is unreadable or not an owner record is NOT cleared automatically', async () => {
  const { base, dir } = tmp();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'owner.txt'), '{not json');
    const a = classify(dir, { procInfo: table({}) });
    assert.equal(a.stale, false); assert.match(a.why, /unreadable|not JSON/);
    fs.writeFileSync(path.join(dir, 'owner.txt'), JSON.stringify({ pid: 'x' }));
    assert.equal(classify(dir, { procInfo: table({}) }).stale, false);
    await assert.rejects(() => acquire({ dir, pid: 9, waitMs: 1500 }, { procInfo: table({ 9: 'S' }), ...clock() }), /held by a hand-written owner.txt: "\{"pid":"x"\}"/);
    // a HAND-WRITTEN owner.txt (the by-hand convention before this tool): the waiter is told what it says, and it is never cleared, even when the pid in it is not alive here
    fs.writeFileSync(path.join(dir, 'owner.txt'), '996e8755 pid 525567 t/1873 mutation briefExportHelpers\n');
    const s = status({ dir }, { procInfo: table({}) });
    assert.equal(s.stale, false); assert.equal(s.owner, null); assert.equal(s.raw, '996e8755 pid 525567 t/1873 mutation briefExportHelpers');
    await assert.rejects(() => acquire({ dir, pid: 9, waitMs: 1500 }, { procInfo: table({ 9: 'S' }), ...clock() }), /held by a hand-written owner\.txt: "996e8755 pid 525567 t\/1873 mutation briefExportHelpers"/);
    assert.ok(fs.existsSync(dir) && fs.existsSync(path.join(dir, 'owner.txt')), 'still there');
  } finally { rm(base); }
});

test('clearing deletes ONLY owner.txt and the empty directory: a stale lock with another file in it is left in place and reported (nothing is deleted recursively)', async () => {
  const { base, dir } = tmp();
  try {
    await acquire({ dir, agent: 'a', pid: 111 }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    fs.writeFileSync(path.join(dir, 'precious.txt'), 'keep me');
    const c = classify(dir, { procInfo: table({}) });
    assert.equal(c.stale, true);
    const r = clearStale(dir, c);
    assert.equal(r.cleared, false); assert.match(r.why, /holds other files \(precious\.txt\); not deleted, a person decides/);
    const aside = fs.readdirSync(path.dirname(dir)).find((n) => n.includes('.stale-'));
    assert.ok(aside, 'the directory was moved aside, not destroyed');
    assert.equal(fs.readFileSync(path.join(path.dirname(dir), aside, 'precious.txt'), 'utf8'), 'keep me');
    assert.equal(fs.existsSync(dir), false, 'the lock name is free again');
  } finally { rm(base); }
});

test('clearing puts the directory BACK when a new owner took it between the stale read and the rename (it is never deleted)', async () => {
  const { base, dir } = tmp();
  try {
    await acquire({ dir, agent: 'old', pid: 111 }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    const staleRead = classify(dir, { procInfo: table({}) });   // 'old' looks stale
    // ... then 'old' is replaced by a live owner before the clearer renames
    fs.rmSync(dir, { recursive: true, force: true });
    const fresh = await acquire({ dir, agent: 'fresh', pid: 222 }, { procInfo: table({ 222: 'T2' }), ...noSleep });
    const r = clearStale(dir, staleRead);
    assert.equal(r.cleared, false); assert.match(r.why, /changed owner while it was being cleared/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'owner.txt'), 'utf8')).token, fresh.token, 'the live owner still holds it, intact');
  } finally { rm(base); }
});

test('release: only the owner (token or recorded pid) releases; a non-owner is refused with the owner named; --force clears a STALE lock but never a live one', async () => {
  const { base, dir } = tmp();
  try {
    const procInfo = table({ 111: 'T1', 222: 'T2' });
    const a = await acquire({ dir, agent: 'a', pid: 111, command: 'x' }, { procInfo, ...noSleep });
    assert.throws(() => release({ dir, token: 'f'.repeat(32) }, { procInfo }), (e) => e.code === 'not_owner' && /held by a \(pid 111/.test(e.message) && /not stale, so --force would not clear it/.test(e.message));
    assert.throws(() => release({ dir, pid: 222 }, { procInfo }), /not the owner/);
    assert.throws(() => release({ dir, pid: 222, force: true }, { procInfo }), /not the owner/, '--force does not clear a LIVE lock');
    assert.ok(fs.existsSync(dir));
    assert.deepEqual(release({ dir, token: a.token }, { procInfo }), { released: true });
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(release({ dir, token: a.token }, { procInfo }), { released: false, note: 'no lock was held' });
    const b = await acquire({ dir, agent: 'b', pid: 111 }, { procInfo, ...noSleep });
    assert.deepEqual(release({ dir, pid: 111 }, { procInfo }), { released: true }, 'the holder pid may release');
    await acquire({ dir, agent: 'c', pid: 111 }, { procInfo, ...noSleep });
    assert.deepEqual(release({ dir, pid: 999, force: true }, { procInfo: table({}) }), { released: true, forced: 'stale' });
    void b;
  } finally { rm(base); }
});

test('status: free, held and alive, held and stale', async () => {
  const { base, dir } = tmp();
  try {
    assert.deepEqual(status({ dir }, { procInfo: table({}) }), { held: false });
    await acquire({ dir, agent: 'a', pid: 111, command: 'verify' }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    const live = status({ dir }, { procInfo: table({ 111: 'T1' }) });
    assert.equal(live.held, true); assert.equal(live.stale, false); assert.equal(live.owner.agent, 'a'); assert.equal(live.owner.pid, 111);
    assert.equal(Object.hasOwn(live.owner, 'token'), false, 'status never prints the release token');
    assert.equal(status({ dir }, { procInfo: table({}) }).stale, true);
  } finally { rm(base); }
});

test('backoff: grows by doubling from the base, is capped, jitters within +-25%, and a bounded wait polls only so often', async () => {
  const mid = () => 0.5;   // jitter factor 1.0
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((n) => backoffMs(n, { random: mid })), [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(backoffMs(0, { random: () => 0 }), 750);
  assert.equal(backoffMs(0, { random: () => 0.999999 }), 1250);
  assert.ok(backoffMs(1000, { random: mid }) <= 15000 * 1.25);
  const { base, dir } = tmp();
  try {
    await acquire({ dir, agent: 'a', pid: 111 }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    const sleeps = []; const c = clock();
    await assert.rejects(() => acquire({ dir, agent: 'b', pid: 222, waitMs: 60000 }, { procInfo: table({ 111: 'T1' }), random: mid, now: c.now, sleep: async (ms) => { sleeps.push(ms); c.advance(ms); } }), /busy|held by/);
    assert.deepEqual(sleeps.slice(0, 5), [1000, 2000, 4000, 8000, 15000]);
    assert.ok(sleeps.reduce((s, x) => s + x, 0) <= 60000 + 1, 'the polls never run past the wait bound');
  } finally { rm(base); }
});

test('withHeavyLock: runs fn holding the lock, releases it after, also when fn throws; the lock is held DURING fn; the env token is set during and restored after', async () => {
  const { base, dir } = tmp();
  try {
    const procInfo = table({ [process.pid]: 'ME' });
    const env = {};
    let during = null;
    const r = await withHeavyLock(async () => { during = { held: status({ dir }, { procInfo }).held, token: env.HEAVY_LOCK_TOKEN }; return 42; }, { dir, agent: 'a' }, { procInfo, env, ...noSleep });
    assert.equal(r, 42); assert.equal(during.held, true); assert.match(during.token, /^[0-9a-f]{32}$/);
    assert.equal(fs.existsSync(dir), false, 'released after'); assert.equal(env.HEAVY_LOCK_TOKEN, undefined);
    await assert.rejects(() => withHeavyLock(async () => { throw new Error('boom'); }, { dir }, { procInfo, env, ...noSleep }), /boom/);
    assert.equal(fs.existsSync(dir), false, 'released after a throw');
  } finally { rm(base); }
});

test('withHeavyLock is RE-ENTRANT for a child of the holder (its inherited token matches the live owner), so verify inside a `run` does not deadlock; a stale or foreign token does not pass', async () => {
  const { base, dir } = tmp();
  try {
    const procInfo = table({ [process.pid]: 'ME', 77: 'P' });
    const holder = await acquire({ dir, agent: 'outer', pid: process.pid }, { procInfo, ...noSleep });
    let ran = 0;
    await withHeavyLock(async () => { ran++; }, { dir, agent: 'inner' }, { procInfo, env: { HEAVY_LOCK_TOKEN: holder.token }, ...noSleep });
    assert.equal(ran, 1);
    assert.ok(fs.existsSync(dir), 'the inner call did not release the outer lock');
    await assert.rejects(() => withHeavyLock(async () => { ran++; }, { dir, agent: 'inner', waitMs: 1500 }, { procInfo, env: { HEAVY_LOCK_TOKEN: 'f'.repeat(32) }, ...clock() }), /held by outer/);
    assert.equal(ran, 1, 'a foreign token does not get through');
  } finally { rm(base); }
});

test('defaultProcInfo: this very process is alive with a start time that is the same on every read; a pid that does not exist is not alive; junk pids are not alive', () => {
  const a = defaultProcInfo(process.pid); const b = defaultProcInfo(process.pid);
  assert.equal(a.alive, true);
  assert.equal(a.startTime, b.startTime);
  assert.ok(a.startTime === null || typeof a.startTime === 'string' && a.startTime.length > 3);
  assert.equal(defaultProcInfo(0).alive, false); assert.equal(defaultProcInfo(-5).alive, false); assert.equal(defaultProcInfo(1.5).alive, false);
  assert.equal(defaultProcInfo(2 ** 22 - 3, { kill: () => { const e = new Error('x'); e.code = 'ESRCH'; throw e; } }).alive, false);
  assert.equal(defaultProcInfo(5, { kill: () => { const e = new Error('x'); e.code = 'EPERM'; throw e; }, platform: 'linux', readFile: () => { throw new Error('no /proc'); } }).startTime, null, 'EPERM = it exists; an unreadable start time is null, not stale');
  const stat = '123 (some (odd) name) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 99999 23 24';
  assert.equal(defaultProcInfo(123, { kill: () => {}, platform: 'linux', readFile: () => stat }).startTime, '99999', 'field 22 (starttime) after the last ")"');
});

test('parseCli: the four commands, the options, and every bad input is a usage error', () => {
  assert.equal(parseCli(['status']).cmd, 'status');
  const a = parseCli(['acquire', '--agent', 'w', '--command', 'mut', '--pid', '12', '--wait-ms', '500']);
  assert.deepEqual([a.agent, a.command, a.pid, a.waitMs], ['w', 'mut', 12, 500]);
  assert.deepEqual(parseCli(['run', '--agent', 'w', '--', 'node', 'x.mjs', '--flag']).rest, ['node', 'x.mjs', '--flag']);
  for (const bad of [[], ['frobnicate'], ['run'], ['run', '--agent', 'w'], ['release'], ['acquire', '--wait-ms', '0'], ['acquire', '--pid', 'x'], ['acquire', '--nope']]) {
    assert.throws(() => parseCli(bad), (e) => e instanceof HeavyLockError && e.code === 'usage', JSON.stringify(bad));
  }
  assert.equal(parseCli(['release', '--force']).force, true);
});

function nodeCli(args, env) {
  return spawnSync(process.execPath, [path.join(HERE, 'heavy-lock.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60000 });
}

test('CLI end to end (real processes): run holds the lock while the command runs, passes its exit code through, and ALWAYS releases; status and release work; a second runner times out with exit 3 naming the owner', () => {
  const { base, dir } = tmp();
  try {
    const env = { HEAVY_LOCK_DIR: dir };
    const free = nodeCli(['status'], env);
    assert.equal(JSON.parse(free.stdout).held, false);
    const sentinel = path.join(base, 'during.json');
    const script = `const fs=require('fs');const {spawnSync}=require('child_process');fs.writeFileSync(${JSON.stringify(sentinel)},JSON.stringify({held:fs.existsSync(${JSON.stringify(dir)}),tok:!!process.env.HEAVY_LOCK_TOKEN}));process.exit(7)`;
    const run = nodeCli(['run', '--agent', 'test', '--', process.execPath, '-e', script], env);
    assert.equal(run.status, 7, run.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(sentinel, 'utf8')), { held: true, tok: true });
    assert.equal(fs.existsSync(dir), false, 'released after the command exited non-zero');
    const missing = nodeCli(['run', '--', 'definitely-not-a-program-xyz'], env);
    assert.equal(missing.status, 127); assert.equal(fs.existsSync(dir), false, 'released after a command that could not start');
    // acquire as a holder pid that is alive (this test process), then a second acquirer must time out with exit 3
    const got = nodeCli(['acquire', '--agent', 'holder', '--pid', String(process.pid), '--command', 'hold'], env);
    assert.equal(got.status, 0, got.stderr);
    const tok = JSON.parse(got.stdout).token;
    const busy = nodeCli(['acquire', '--agent', 'waiter', '--wait-ms', '1200'], env);
    assert.equal(busy.status, 3); assert.match(busy.stderr, /held by holder \(pid \d+/);
    const wrong = nodeCli(['release', '--token', 'f'.repeat(32)], env);
    assert.equal(wrong.status, 4); assert.match(wrong.stderr, /not the owner/);
    const ok = nodeCli(['release', '--token', tok], env);
    assert.equal(ok.status, 0, ok.stderr); assert.equal(fs.existsSync(dir), false);
    assert.equal(nodeCli(['bogus'], env).status, 2);
  } finally { rm(base); }
});

test('cli() maps errors to exit codes without spawning: usage 2, busy 3, not_owner 4', async () => {
  const { base, dir } = tmp();
  try {
    process.env.HEAVY_LOCK_DIR = dir;
    const out = []; const err = [];
    const io = { out: (m) => out.push(m), err: (m) => err.push(m) };
    assert.equal(await cli(['nonsense'], io), 2);
    assert.equal(await cli(['status'], io), 0);
    assert.equal(JSON.parse(out.at(-1)).held, false);
    assert.equal(await cli(['release', '--token', 'x'], io), 0, 'releasing nothing is not an error');
  } finally { delete process.env.HEAVY_LOCK_DIR; rm(base); }
});

test('the SCHEDULED wrappers and the PR doctor never take the lock (they must run on a loaded machine)', () => {
  const scheduled = path.join(HERE, 'scheduled');
  const files = [...fs.readdirSync(scheduled).filter((n) => /\.(ps1|mjs|js)$/.test(n)).map((n) => path.join(scheduled, n)),
    ...['pr-doctor.mjs', 'pr-doctor-sweep.mjs', 'pr-doctor-decide.mjs', 'pr-facts.mjs', 'sweep-idle-worktrees.mjs', 'run-worktree-sweep.mjs', 'shared-checkout-ff.mjs'].map((n) => path.join(HERE, n)).filter((p) => fs.existsSync(p))];
  assert.ok(files.length >= 9, `found ${files.length} files to check`);
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /heavy-lock|heavy-run|withHeavyLock/i, `${path.basename(f)} must not use the heavy-run lock`);
});

test('mkdir failing for a reason other than EEXIST (permission, a missing drive) is a loud mkdir_failed, never read as "someone holds it"', async () => {
  const { base, dir } = tmp();
  try {
    const fsx = { ...fs, mkdirSync: (p, o) => { if (p === dir) { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; } return fs.mkdirSync(p, o); } };
    await assert.rejects(() => acquire({ dir, pid: 9, waitMs: 1000 }, { fsx, procInfo: table({ 9: 'S' }), ...noSleep }), (e) => e instanceof HeavyLockError && e.code === 'mkdir_failed' && /EACCES/.test(e.message));
  } finally { rm(base); }
});

test('clearing is never recursive: a file that APPEARS in the stale directory between the listing and the removal survives (rmdir fails, the clear reports it)', async () => {
  const { base, dir } = tmp();
  try {
    await acquire({ dir, agent: 'a', pid: 111 }, { procInfo: table({ 111: 'T1' }), ...noSleep });
    const c = classify(dir, { procInfo: table({}) });
    const fsx = { ...fs, readdirSync: (p, ...a) => { const r = fs.readdirSync(p, ...a); if (String(p).includes('.stale-')) fs.writeFileSync(path.join(p, 'late.txt'), 'arrived late'); return r; } };
    const r = clearStale(dir, c, { fsx });
    assert.equal(r.cleared, false); assert.match(r.why, /could not remove/);
    const aside = fs.readdirSync(path.dirname(dir)).find((n) => n.includes('.stale-'));
    assert.equal(fs.readFileSync(path.join(path.dirname(dir), aside, 'late.txt'), 'utf8'), 'arrived late', 'the late file was not deleted');
  } finally { rm(base); }
});

test('defaultProcInfo: EPERM means the process EXISTS (alive: true), only ESRCH means gone', () => {
  const eperm = defaultProcInfo(5, { kill: () => { const e = new Error('x'); e.code = 'EPERM'; throw e; }, platform: 'linux', readFile: () => { throw new Error('no /proc'); } });
  assert.equal(eperm.alive, true);
  const other = defaultProcInfo(5, { kill: () => { const e = new Error('x'); e.code = 'EINVAL'; throw e; }, platform: 'linux', readFile: () => { throw new Error('no /proc'); } });
  assert.equal(other.alive, true, 'an unknown error is not proof the process is gone');
});

test('CLI acquire without --pid records the PARENT process (the caller) as the holder, not the short-lived heavy-lock process itself', () => {
  const { base, dir } = tmp();
  try {
    const env = { HEAVY_LOCK_DIR: dir };
    const got = nodeCli(['acquire', '--agent', 'caller'], env);
    assert.equal(got.status, 0, got.stderr);
    assert.equal(JSON.parse(got.stdout).owner.pid, process.pid, 'the owner is this test process, which spawned the CLI');
    assert.equal(JSON.parse(nodeCli(['status'], env).stdout).stale, false, 'so the lock is not instantly stale once the CLI exits');
  } finally { rm(base); }
});

test('Security p/275#121: an OWNERLESS verdict is put back when a hand-written (or valid) owner.txt appears before the rename: the file is never deleted', async () => {
  const { base, dir } = tmp();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const c0 = clock(fs.statSync(dir).mtimeMs + OWNERLESS_GRACE_MS + 5000);
    const verdict = classify(dir, { procInfo: table({}), now: c0.now });
    assert.equal(verdict.stale, true); assert.match(verdict.why, /ownerless/);
    for (const text of ['996e8755 pid 525567 hand-written, not json\n', JSON.stringify({ token: 'a'.repeat(32), pid: 4242, startTime: 'T', agent: 'late', command: 'x', utc: 'now' })]) {
      // the person's owner.txt lands between the verdict and the rename
      const fsx = { ...fs, renameSync: (a, b) => { if (a === dir && !fs.existsSync(path.join(dir, 'owner.txt'))) fs.writeFileSync(path.join(dir, 'owner.txt'), text); return fs.renameSync(a, b); } };
      const r = clearStale(dir, verdict, { fsx });
      assert.equal(r.cleared, false); assert.match(r.why, /changed owner while it was being cleared/);
      assert.equal(fs.readFileSync(path.join(dir, 'owner.txt'), 'utf8'), text, 'their owner.txt is intact and back at the lock path');
      fs.rmSync(path.join(dir, 'owner.txt'));
    }
    // a lock that is STILL ownerless after the rename is cleared as before
    assert.equal(clearStale(dir, verdict).cleared, true);
    assert.equal(fs.existsSync(dir), false);
  } finally { rm(base); }
});

// ---- Quality p/262#148: the behaviours and boundaries a 72-mutant pass found unpinned ----

test('Q148 owner.txt read errors: a NON-ENOENT error reading owner.txt is "unreadable" (held, never cleared), not "missing" (which can be cleared after the grace)', () => {
  const { base, dir } = tmp();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'owner.txt'), JSON.stringify({ token: 't'.repeat(32), pid: 1, startTime: 'T' }));
    const fsx = { ...fs, readFileSync: (p, ...a) => { if (String(p).endsWith('owner.txt')) { const e = new Error('EACCES: denied'); e.code = 'EACCES'; throw e; } return fs.readFileSync(p, ...a); } };
    const r = readOwner(dir, fsx);
    assert.ok(r.unreadable && !r.missing, JSON.stringify(r));
    const old = clock(fs.statSync(dir).mtimeMs + OWNERLESS_GRACE_MS * 10);
    const c = classify(dir, { procInfo: table({}), now: old.now, fsx });
    assert.equal(c.stale, false, 'long after the grace, an unreadable owner.txt is still NOT cleared');
    assert.equal(readOwner(path.join(base, 'nope'), fs).missing, true, 'ENOENT is the only "missing"');
  } finally { rm(base); }
});

test('Q148 write-failed cleanup: when owner.txt cannot be written the empty lock directory is REMOVED again, so nobody is locked out', async () => {
  const { base, dir } = tmp();
  try {
    const fsx = { ...fs, writeFileSync: (p, ...a) => { if (String(p).endsWith('owner.txt')) throw new Error('ENOSPC: disk full'); return fs.writeFileSync(p, ...a); } };
    await assert.rejects(() => acquire({ dir, pid: 9 }, { fsx, procInfo: table({ 9: 'S' }), ...noSleep }), (e) => e.code === 'write_failed' && /ENOSPC/.test(e.message));
    assert.equal(fs.existsSync(dir), false, 'the lock directory was not left behind');
    assert.ok((await acquire({ dir, pid: 9 }, { procInfo: table({ 9: 'S' }), ...noSleep })).token, 'and the next taker gets it');
  } finally { rm(base); }
});

test('Q148 release with another file in the lock dir: not_empty is thrown, owner.txt is gone, the other file survives in the moved-aside folder', async () => {
  const { base, dir } = tmp();
  try {
    const a = await acquire({ dir, pid: 9 }, { procInfo: table({ 9: 'S' }), ...noSleep });
    fs.writeFileSync(path.join(dir, 'extra.txt'), 'keep');
    assert.throws(() => release({ dir, token: a.token }, { procInfo: table({ 9: 'S' }) }), (e) => e.code === 'not_empty' && /extra\.txt/.test(e.message));
    const aside = fs.readdirSync(path.dirname(dir)).find((n) => n.includes('.released-'));
    assert.ok(aside); assert.equal(fs.readFileSync(path.join(path.dirname(dir), aside, 'extra.txt'), 'utf8'), 'keep');
    assert.equal(fs.existsSync(dir), false, 'the lock name is free');
  } finally { rm(base); }
});

test('Q148 re-entrancy: a child with the live holder\'s token runs fn WITHOUT a second acquire (no wait, no sleep, the owner token is unchanged)', async () => {
  const { base, dir } = tmp();
  try {
    const procInfo = table({ [process.pid]: 'ME' });
    const holder = await acquire({ dir, agent: 'outer', pid: process.pid }, { procInfo, ...noSleep });
    const c = clock(); let slept = 0;
    let ran = 0;
    await withHeavyLock(async () => { ran++; }, { dir, agent: 'inner', waitMs: 2000 }, { procInfo, env: { HEAVY_LOCK_TOKEN: holder.token }, now: c.now, sleep: async (ms) => { slept++; c.advance(ms); } });
    assert.equal(ran, 1); assert.equal(slept, 0, 'it did not wait');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'owner.txt'), 'utf8')).token, holder.token);
  } finally { rm(base); }
});

test('Q148 a waiter retries AT ONCE (no sleep) after a stale lock was cleared and after the lock vanished between its mkdir and its read', async () => {
  const { base, dir } = tmp();
  try {
    // cleared: the dead owner's lock is cleared and the waiter takes it without sleeping
    await acquire({ dir, agent: 'dead', pid: 111 }, { procInfo: table({ 111: 'T' }), ...noSleep });
    let slept = 0; const c = clock();
    const got = await acquire({ dir, pid: 222, waitMs: 5000 }, { procInfo: table({ 222: 'S' }), now: c.now, sleep: async (ms) => { slept++; c.advance(ms); } });
    assert.ok(got.token); assert.equal(slept, 0, 'after a clear it retries immediately');
    rm(path.dirname(dir));
    // vanished: mkdir says EEXIST once, but by the time the waiter looks the directory is gone
    let first = true; slept = 0;
    const fsx = { ...fs, mkdirSync: (p, o) => { if (p === dir && first) { first = false; const e = new Error('exists'); e.code = 'EEXIST'; throw e; } return fs.mkdirSync(p, o); } };
    const got2 = await acquire({ dir, pid: 222, waitMs: 5000 }, { fsx, procInfo: table({ 222: 'S' }), now: c.now, sleep: async (ms) => { slept++; c.advance(ms); } });
    assert.ok(got2.token); assert.equal(slept, 0, 'after a vanish it takes the lock immediately');
  } finally { rm(base); }
});

test('Q148 CLI run passes stdio through: the child\'s output reaches the parent', () => {
  const { base, dir } = tmp();
  try {
    const r = nodeCli(['run', '--agent', 't', '--', process.execPath, '-e', 'console.log("hello-from-child"); console.error("err-from-child")'], { HEAVY_LOCK_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /hello-from-child/); assert.match(r.stderr, /err-from-child/);
  } finally { rm(base); }
});

test('Q148 boundaries are intentional: the ownerless grace is 10 s (strictly more, not 1 s, not equal), the default wait is 20 min, the wait ends AT the bound, the backoff never sleeps 0 ms', async () => {
  assert.equal(OWNERLESS_GRACE_MS, 10000); assert.equal(DEFAULT_WAIT_MS, 20 * 60 * 1000);
  const { base, dir } = tmp();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const m = fs.statSync(dir).mtimeMs;
    for (const [age, stale] of [[1500, false], [5000, false], [OWNERLESS_GRACE_MS, false], [OWNERLESS_GRACE_MS + 1, true], [60000, true]]) {
      assert.equal(classify(dir, { procInfo: table({}), now: () => m + age }).stale, stale, `age ${age} ms`);
    }
    // the wait ends exactly AT waitMs: a sleep that lands the clock on the bound is the LAST sleep, then it throws (no extra 1 ms sleep, no extra poll)
    await acquire({ dir: path.join(base, 'l2'), agent: 'a', pid: 111 }, { procInfo: table({ 111: 'T' }), ...noSleep });
    const c = clock(); const sleeps = [];
    await assert.rejects(() => acquire({ dir: path.join(base, 'l2'), pid: 222, waitMs: 3000 }, { procInfo: table({ 111: 'T', 222: 'S' }), now: c.now, random: () => 0.5, sleep: async (ms) => { sleeps.push(ms); c.advance(ms); } }), /waited 3 s of 3 s/);
    assert.equal(sleeps.reduce((s, x) => s + x, 0), 3000, 'the sleeps add up to exactly the bound');
    assert.deepEqual(sleeps, [1000, 2000], 'the sleep is capped to the time left, and it stops AT the bound');
    assert.equal(backoffMs(0, { baseMs: 0, maxMs: 0, random: () => 0.5 }), 1, 'never 0 ms');
  } finally { rm(base); }
});

// t/2030 (Quality p/119#295): `run --command <text>` puts the text in owner.txt (and so in every waiter's line) instead of the script name alone.
test('t/2030 cleanCommandText: one line, trimmed, clipped at the bound, and every bad value is a usage error', () => {
  assert.equal(cleanCommandText('  PR 6760 mutants  '), 'PR 6760 mutants');
  assert.equal(cleanCommandText('x'.repeat(COMMAND_TEXT_MAX)), 'x'.repeat(COMMAND_TEXT_MAX));
  const clipped = cleanCommandText('y'.repeat(COMMAND_TEXT_MAX + 1));
  assert.equal(clipped.length, COMMAND_TEXT_MAX); assert.ok(clipped.endsWith('...'));
  for (const bad of [undefined, null, 5, '', '   ', 'a\nb', 'a\r\nb', 'a\tb', 'a\u0000b', 'a\u001bb', 'a\u007fb', 'a\u0085b', 'a\u2028b', 'a\u2029b']) {
    assert.throws(() => cleanCommandText(bad), (e) => e instanceof HeavyLockError && e.code === 'usage', JSON.stringify(bad));
  }
});

test('t/2030 parseCli: run and acquire take --command; a missing or bad value is a usage error; without it the field stays undefined (the default is the wrapped command line)', () => {
  assert.equal(parseCli(['run', '--command', 'PR 6760', '--', 'node', 'x']).command, 'PR 6760');
  assert.equal(parseCli(['acquire', '--command', 'PR 6760']).command, 'PR 6760');
  assert.equal(parseCli(['run', '--', 'node', 'x']).command, undefined);
  for (const bad of [['run', '--command'], ['run', '--command', '--', 'node', 'x'], ['run', '--command', 'a\nb', '--', 'node', 'x'], ['acquire', '--command', '']]) {
    assert.throws(() => parseCli(bad), (e) => e instanceof HeavyLockError && e.code === 'usage', JSON.stringify(bad));
  }
});

test('t/2030 CLI run: owner.txt carries the --command text while the child runs; without it the wrapped command line as before; a bad text is refused before the lock is taken', () => {
  const { base, dir } = tmp();
  try {
    const reader = 'const o = JSON.parse(require("fs").readFileSync(require("path").join(process.env.HEAVY_LOCK_DIR, "owner.txt"), "utf8")); console.log("OWNER_COMMAND=" + o.command + "|AGENT=" + o.agent);';
    const withText = nodeCli(['run', '--agent', 'q', '--command', 'PR 6760 mutants', '--', process.execPath, '-e', reader], { HEAVY_LOCK_DIR: dir });
    assert.equal(withText.status, 0, withText.stderr); assert.match(withText.stdout, /OWNER_COMMAND=PR 6760 mutants\|AGENT=q/);
    const dflt = nodeCli(['run', '--agent', 'q', '--', process.execPath, '-e', reader], { HEAVY_LOCK_DIR: dir });
    assert.equal(dflt.status, 0, dflt.stderr); assert.ok(dflt.stdout.includes(`OWNER_COMMAND=${process.execPath} -e `), dflt.stdout);
    const bad = nodeCli(['run', '--agent', 'q', '--command', 'a\nb', '--', process.execPath, '-e', '1'], { HEAVY_LOCK_DIR: dir });
    assert.equal(bad.status, 2); assert.match(bad.stderr, /one line/);
    assert.equal(fs.existsSync(dir), false, 'a refused command never took the lock');
  } finally { rm(base); }
});

test('t/2030 a waiter sees the --command text in the owner line it prints (no change to fmtOwner needed: it prints the stored command)', async () => {
  const { base, dir } = tmp();
  try {
    const held = await acquire({ dir, agent: 'quality-techlead', command: cleanCommandText('PR 6760 mutants'), waitMs: 1000 });
    let msg = '';
    await assert.rejects(() => acquire({ dir, agent: 'other', waitMs: 1 }, { sleep: async () => {}, log: () => {} }), (e) => { msg = e.message; return e.code === 'busy'; });
    assert.match(msg, /quality-techlead/); assert.match(msg, /PR 6760 mutants/);
    release({ dir, token: held.token });
  } finally { rm(base); }
});

// t/2119 (Security p/275#188): without --command the owner text is the wrapped command's joined arguments; they get the same one-line, clipped treatment (not refused: a multi-line `node -e` script is legitimate).
test('t/2119 defaultCommandText: control characters become a space, whitespace folds, long text is clipped at the bound, an empty command has a fixed text, a normal line is unchanged', () => {
  assert.equal(defaultCommandText(['node', 'a.mjs', '--x']), 'node a.mjs --x');
  assert.equal(defaultCommandText(['node', '-e', 'a\nb\r\nc\td']), 'node -e a b c d');
  assert.equal(defaultCommandText(['x y\u0085z\u007fw\u0000v']), 'x y z w v');
  assert.equal(defaultCommandText(['a', '', 'b']), 'a b');
  assert.equal(defaultCommandText(['', '  ']), 'wrapped command');
  assert.equal(defaultCommandText(['y'.repeat(COMMAND_TEXT_MAX)]), 'y'.repeat(COMMAND_TEXT_MAX));
  const clipped = defaultCommandText(['y'.repeat(COMMAND_TEXT_MAX + 1)]);
  assert.equal(clipped.length, COMMAND_TEXT_MAX);
  assert.ok(clipped.endsWith('...'));
  assert.ok(!/[\u0000-\u001f]/.test(defaultCommandText(['\u001b[31mred\u001b[0m'])));
});

test('t/2119 CLI run without --command: a wrapped command with newlines and a very long argument gets a one-line, clipped owner text; owner.txt stays valid JSON with the real pid and token', () => {
  const { base, dir } = tmp();
  try {
    const reader = 'const o = JSON.parse(require("fs").readFileSync(require("path").join(process.env.HEAVY_LOCK_DIR, "owner.txt"), "utf8"));\nconsole.log("CMD=" + JSON.stringify(o.command) + "|PIDTYPE=" + typeof o.pid + "|TOKEN=" + typeof o.token);\n// ' + 'z'.repeat(400);
    const r = nodeCli(['run', '--agent', 'q', '--', process.execPath, '-e', reader], { HEAVY_LOCK_DIR: dir });
    assert.equal(r.status, 0, r.stderr);
    const m = /CMD=("(?:[^"\\]|\\.)*")\|PIDTYPE=number\|TOKEN=string/.exec(r.stdout);
    assert.ok(m, r.stdout);
    const text = JSON.parse(m[1]);
    assert.ok(!/[\u0000-\u001f]/.test(text), 'one line');
    assert.equal(text.length, COMMAND_TEXT_MAX);
    assert.ok(text.endsWith('...'));
    assert.ok(text.startsWith(`${process.execPath} -e const o = JSON.parse(`), text);
  } finally { rm(base); }
});

// Quality's optional pins on #6909 (p/119): the two ENDS of the control ranges, and the characters just outside them.
test('t/2119 defaultCommandText: U+001F and U+009F (the last control of each range) are replaced; U+0020, U+007E and U+00A0 (just outside) are kept', () => {
  assert.equal(defaultCommandText(['a\u001fb']), 'a b', 'U+001F is the last C0 control');
  assert.equal(defaultCommandText(['a\u009fb']), 'a b', 'U+009F is the last C1 control');
  assert.equal(defaultCommandText(['a\u007fb']), 'a b', 'U+007F (DEL) is the first of the DEL..C1 run');
  assert.equal(defaultCommandText(['a\u0080b']), 'a b', 'U+0080 is the first C1 control');
  assert.equal(defaultCommandText(['a~b']), 'a~b', 'U+007E (~) is a printable character');
  assert.equal(defaultCommandText(['a b']), 'a b', 'U+00A0 (no-break space) is not a control character');
  assert.equal(defaultCommandText(['a b']), 'a b', 'U+0020 is kept');
});

test('t/3444: on Windows a bare npm, npx or pnpm runs its JavaScript entry point with node, from the first shim on PATH', () => {
  const have = new Set(['C:\\n\\npm.cmd', 'C:\\n\\npx.cmd', 'C:\\n\\node_modules\\npm\\bin\\npm-cli.js', 'C:\\n\\node_modules\\npm\\bin\\npx-cli.js', 'C:\\p\\pnpm.cmd', 'C:\\p\\node_modules\\pnpm\\bin\\pnpm.cjs']);
  const o = { platform: 'win32', env: { PATH: 'C:\\none;"C:\\n";C:\\p' }, execPath: 'NODE', exists: (f) => have.has(f) };
  assert.deepEqual(resolveCommand('npx', ['tsc', '-p', 'a b'], o), { exe: 'NODE', args: ['C:\\n\\node_modules\\npm\\bin\\npx-cli.js', 'tsc', '-p', 'a b'] });
  assert.equal(resolveCommand('NPM.cmd', [], o).args[0], 'C:\\n\\node_modules\\npm\\bin\\npm-cli.js');
  assert.equal(resolveCommand('pnpm', [], o).args[0], 'C:\\p\\node_modules\\pnpm\\bin\\pnpm.cjs');
});

test('t/3444: other commands, paths and other platforms are spawned as given; an unfindable shim is null', () => {
  const o = { platform: 'win32', env: { PATH: 'C:\\n' }, execPath: 'NODE', exists: () => false };
  assert.deepEqual(resolveCommand('node', ['x'], o), { exe: 'node', args: ['x'] });
  assert.equal(resolveCommand('C:\\n\\npx.cmd', [], o).exe, 'C:\\n\\npx.cmd');
  assert.equal(resolveCommand('npx', [], { ...o, platform: 'linux' }).exe, 'npx');
  assert.equal(resolveCommand('npx', [], o), null);
});

test('t/3444: an unfindable shim refuses before the lock is taken and says nothing ran', async () => {
  const said = [];
  const dir = path.join(os.tmpdir(), `hl-3444-${process.pid}-${Date.now()}`);
  const prev = process.env.HEAVY_LOCK_DIR;
  process.env.HEAVY_LOCK_DIR = dir;
  try {
    assert.equal(await cli(['run', '--', 'npx', 'tsc'], { err: (m) => said.push(m), deps: { resolveCommand: () => null } }), 2);
  } finally {
    if (prev === undefined) delete process.env.HEAVY_LOCK_DIR; else process.env.HEAVY_LOCK_DIR = prev;
  }
  assert.match(said.join('\n'), /NOTHING RAN/);
  assert.equal(fs.existsSync(dir), false);
});

test('t/3444: npx really starts through the lock on this machine', { skip: process.platform !== 'win32' }, () => {
  const r = resolveCommand('npx', ['--version']);
  assert.ok(r, 'npx entry point found');
  assert.match(spawnSync(r.exe, r.args, { encoding: 'utf8' }).stdout, /^\d+\./);
});

// ---- t/3499: `run` waits for free memory, and never refuses ----
const GB = 2 ** 30;
function memRig(freeList) {
  let t = 0; let i = 0; const said = []; const slept = [];
  return { said, slept, deps: { freeBytes: () => freeList[Math.min(i++, freeList.length - 1)] * GB, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, log: (m) => said.push(m) } };
}

test('t/3499: enough free memory starts at once and says nothing', async () => {
  const r = memRig([4]);
  assert.deepEqual(await waitForMemory({ minBytes: 4 * GB, waitMs: 60000 }, r.deps), { waitedMs: 0, gaveUp: false });
  assert.deepEqual(r.said, []); assert.deepEqual(r.slept, []);
});

test('t/3499: below the floor it WARNs once, waits, and says when it starts', async () => {
  const r = memRig([1, 2, 5]);
  assert.deepEqual(await waitForMemory({ minBytes: 4 * GB, waitMs: 60000 }, r.deps), { waitedMs: 2 * MEM_POLL_MS, gaveUp: false });
  assert.equal(r.said.length, 2);
  assert.match(r.said[0], /WARN only 1\.0 GB of memory free \(floor 4\.0 GB\); waiting up to 60 s/);
  assert.match(r.said[1], /5\.0 GB free after 30 s; starting/);
});

test('t/3499: after the limit it starts anyway with a WARN, so nobody is stuck', async () => {
  const r = memRig([0.5]);
  assert.deepEqual(await waitForMemory({ minBytes: 4 * GB, waitMs: 40000 }, r.deps), { waitedMs: 40000, gaveUp: true });
  assert.deepEqual(r.slept, [15000, 15000, 10000]);
  assert.match(r.said.at(-1), /WARN only 0\.5 GB .*after 40 s; starting anyway/);
});

test('t/3499: a floor of 0 does not read memory; an unreadable reading WARNs and starts', async () => {
  let read = 0;
  await waitForMemory({ minBytes: 0, waitMs: 1 }, { freeBytes: () => { read++; return 0; } });
  assert.equal(read, 0);
  const said = [];
  const r = await waitForMemory({ minBytes: GB, waitMs: 1000 }, { freeBytes: () => { throw new Error('nope'); }, log: (m) => said.push(m) });
  assert.equal(r.gaveUp, false);
  assert.match(said[0], /WARN free memory cannot be read \(nope\)/);
});

test('t/3499: settings: 4 GB and 5 min by default; overridable; a private lock directory is off unless asked; a bad value WARNs and uses the default', () => {
  assert.deepEqual(memorySettings({}), { minBytes: 4 * GB, waitMs: 300000, warnings: [] });
  // t/3510: the holder waits for memory while others queue, so up to three such waits must still fit inside a queued run's wait
  assert.ok(3 * DEFAULT_MEM_WAIT_MS < DEFAULT_WAIT_MS);
  assert.deepEqual(memorySettings({ HEAVY_LOCK_MIN_FREE_GB: '2', HEAVY_LOCK_MEM_WAIT_MS: '0' }), { minBytes: 2 * GB, waitMs: 0, warnings: [] });
  assert.equal(memorySettings({ HEAVY_LOCK_DIR: 'x' }).minBytes, 0);
  assert.equal(memorySettings({ HEAVY_LOCK_DIR: 'x', HEAVY_LOCK_MIN_FREE_GB: '1' }).minBytes, GB);
  const bad = memorySettings({ HEAVY_LOCK_MIN_FREE_GB: 'lots' });
  assert.equal(bad.minBytes, 4 * GB);
  assert.match(bad.warnings[0], /WARN HEAVY_LOCK_MIN_FREE_GB="lots"/);
});

test('t/3499: `run` waits before starting the command, holding the lock; a run nested inside a run does not wait again', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't3499-')), 'heavy-run');
  // A floor no machine has, and a short limit: the command still runs, after the WARNs.
  const env = { HEAVY_LOCK_DIR: dir, HEAVY_LOCK_MIN_FREE_GB: '1000000', HEAVY_LOCK_MEM_WAIT_MS: '200' };
  const r = nodeCli(['run', '--', process.execPath, '-e', `process.stdout.write('ran held=' + require('node:fs').existsSync(${JSON.stringify(dir)}))`], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ran held=true/);
  assert.match(r.stderr, /WARN only .*starting anyway/);
  const hl = path.join(HERE, 'heavy-lock.mjs');
  const nested = nodeCli(['run', '--', process.execPath, hl, 'run', '--', process.execPath, '-e', '1'], env);
  assert.equal(nested.status, 0, nested.stderr);
  assert.equal(nested.stderr.match(/starting anyway/g).length, 1);
});
