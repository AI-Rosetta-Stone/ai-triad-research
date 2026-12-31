// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/604: notice-then-fast-forward. Each of the five conditions, the hold path, fail-closed paths and the
// happy path, with an injected git, filesystem and chat (no network, no real repo).
// t/3401: the dev-app-open refusal at the end of the file: the probe's two signals, the pure verdict, and
// both checks in a run (before the notice; again just before the merge), fail closed.
// Run: node --test operations/devops/shared-checkout-ff.test.mjs

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { acquireFfLock, releaseFfLock, ffLockFile, isNotice, FF_LOCK_TTL_MS, FF_MERGE_ALLOWANCE_MS, FF_CLOCK_SKEW_MS, appRun, describeFetchFailure, collectFacts, ffArgv, findHolds, isIdenticalUntrackedFile, moveAside, realFsx, run, safeCaseVerdict, appOpenVerdict, probeDevApp, namesCheckoutOutsideWorktrees, DEV_APP_PORT, writersSince, NOTICE_TEXT, TICKET, FF_ENV, makeGit, capList, lastRefusalLine, writeMovedList, reportCrash, INSTALL_SCRIPTS } from './shared-checkout-ff.mjs';

const ROOT = path.resolve('/repo');
const SENDER = 'worker-id';
const LEAD = 'lead-id';
const TL = 'tl-id';
const NOW = Date.parse('2026-11-25T09:00:00Z');
const HEAD = 'aaaaaaaaa1111';
const TARGET = 'bbbbbbbbb2222';

/** World: git answers and a filesystem. `onMerge` lets a test change the world mid-run. */
function world(o = {}) {
  const w = {
    branch: 'main', ahead: 0, behind: 3, status: '', ancestor: true, added: ['lib/new.ts'],
    files: {}, // relpath -> { dir?: bool, mtimeMs }
    gitDirEntries: ['HEAD', 'config', 'index'],
    others: [], // ls-files --others --modified
    blobs: {}, disk: {}, moves: [], restores: [], blobRevs: [], restoreFails: false, moveFails: false, // t/1640: origin/main blob shas, on-disk hash-object shas, moves made
    fetchFails: false, mergeFails: false, head: HEAD, target: TARGET,
    wtEqIndex: false, indexEqTarget: false, wtDiff: [], idxDiff: [],   // t/2047
    calls: [],
    ...o,
  };
  w.mergeEnvs = [];
  w.otherEnvs = [];
  w.git = (argv, env) => {
    w.calls.push(argv.join(' '));
    { let k = argv; while (k[0] === '-c') k = k.slice(2); (k[0] === 'merge' ? w.mergeEnvs : w.otherEnvs).push(env ?? null); }
    // Leading `-c key=value` pairs are config for this one call (the ff's core.hooksPath); route on the rest.
    let args = argv;
    while (args[0] === '-c') args = args.slice(2);
    if (args[0] === '--literal-pathspecs') { w.literal = true; args = args.slice(1); }
    const a = args.join(' ');
    if (args[0] === 'fetch') { if (w.fetchFails) throw Object.assign(new Error('fatal: no network'), { stderr: 'fatal: no network' }); return ''; }
    if (a === 'rev-parse --abbrev-ref HEAD') return `${w.branch}\n`;
    if (a === 'rev-parse HEAD') return `${w.head}\n`;
    if (a === 'rev-parse origin/main') return `${w.target}\n`;
    if (args[0] === 'rev-parse' && /^[0-9a-f]{40}$/.test(args[1])) return `${args[1]}\n`;
    if (args[0] === 'rev-list') return `${w.ahead}\t${w.behind}\n`;
    if (args[0] === 'status') return w.status;
    if (args[0] === 'merge-base') { if (w.ancestor === 'error') throw Object.assign(new Error('fatal: bad object'), { status: 128 }); if (!w.ancestor) throw Object.assign(new Error(''), { status: 1 }); return ''; }
    if (args[0] === 'diff' && args.includes('--quiet')) {   // t/2047: worktree == index, index == the target's tree (default: they DIFFER, so a tracked modification refuses as before)
      const eq = args.includes('--cached') ? w.indexEqTarget : w.wtEqIndex;
      if (!eq) throw Object.assign(new Error('diff differs'), { status: 1 });
      return '';
    }
    if (args[0] === 'diff' && args.includes('--name-only') && !args.includes('--diff-filter=A')) return (args.includes('--cached') ? w.idxDiff : w.wtDiff).map((p) => `${p}\0`).join('');
    if (args[0] === 'diff') return w.added.map((p) => `${p}\0`).join('');
    if (args[0] === 'diff-tree') { if (w.incomingFails) throw new Error('fatal: bad object'); return (w.incoming ?? ['lib/new.ts']).map((p) => `${p}\0`).join(''); }
    if (args[0] === 'cat-file' && args[1] === 'blob') { const text = w.contents?.[args[2]]; if (text === undefined) throw new Error('fatal: path does not exist'); return text; }
    if (args[0] === 'ls-files') { const i = args.indexOf('--'); const only = i >= 0 ? args[i + 1] : null; return w.others.filter((p) => !only || p === only).map((p) => `${p}\0`).join(''); }
    if (args[0] === 'rev-parse' && /^[^:-][^:]*:./.test(args[1])) { w.blobRevs.push(args[1].split(':')[0]); const p = args[1].slice(args[1].indexOf(':') + 1); if (!(p in w.blobs)) throw new Error('fatal: path does not exist'); return `${w.blobs[p]}\n`; }
    if (args[0] === 'hash-object') { const p = args.at(-1); if (w.hashSeq?.length) return `${w.hashSeq.shift()}\n`; if (!(p in w.disk)) throw new Error('fatal: cannot open'); return `${w.disk[p]}\n`; }
    if (args[0] === 'merge') { if (w.mergeFails) throw Object.assign(new Error('x'), { stderr: 'fatal: Not possible to fast-forward' }); w.head = args.at(-1); return ''; }
    throw new Error(`unexpected git ${a}`);
  };
  const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
  w.fsx = {
    lstat: (p) => {
      const f = w.files[rel(p)];
      return f ? { isDirectory: () => !!f.dir, mtimeMs: f.mtimeMs ?? 0 } : null;
    },
    moveAside: (from, to) => {
      if (rel(from).startsWith('..')) {   // a restore: from the quarantine back into the checkout
        if (w.restoreFails) throw new Error('EBUSY');
        w.restores.push([from, rel(to)]); w.files[rel(to)] = { mtimeMs: 1 }; return;
      }
      if (w.moveFails) throw new Error('EPERM'); w.moves.push([rel(from), to]); delete w.files[rel(from)]; delete w.disk[rel(from)];
    },
    readdir: (p) => { if (rel(p) !== '.git') throw new Error(`unexpected readdir ${p}`); return w.gitDirEntries; },
  };
  return w;
}

/** Chat/org-chart/tickets fake. `replies[id]` are the pings read back after the notice. */
function fakeApp({ owners = {}, replies = {}, failSendTo = null, failRead = null, failResolve = false, failComment = null } = {}) {
  const calls = [];
  let seq = 10;
  const app = async (appName, command, input) => {
    calls.push({ appName, command, input });
    if (appName === 'org-chart' && command === 'resolve-owner') {
      if (failResolve) throw new Error('daemon unreachable');
      const dir = path.relative(ROOT, input.path).split(path.sep).join('/');
      return { collaborator: { id: owners[dir] ?? SENDER } };
    }
    if (appName === 'chat' && command === 'send') {
      if (input.to === failSendTo) throw new Error('chat send: NotFound');
      seq += 1;
      return { ping: `p/${input.to}#${seq}` };
    }
    if (appName === 'chat' && command === 'read') {
      if (input.with === failRead) throw new Error('chat read: Busy');
      return { pings: replies[input.with] ?? [] };
    }
    if (appName === 'tickets' && command === 'comment') { if (failComment) throw failComment; return { id: `${input.id}#99` }; }
    throw new Error(`unexpected app ${appName} ${command}`);
  };
  app.calls = calls;
  return app;
}

async function go(w, app, extra = {}) {
  const sleeps = [];
  const logs = [];
  const mocks = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'warn', (l) => logs.push(String(l)))];
  try {
    const hooks = extra.hooks ?? {
      made: [], removed: [],
      make() { if (extra.hooksFail) throw new Error('EACCES'); const d = path.join(path.resolve('/tmp'), `nohooks-${this.made.length}`); this.made.push(d); return d; },
      remove(d) { this.removed.push(d); },
    };
    const out = await run({ root: ROOT, sender: SENDER, lead: LEAD, deps: { git: w.git, fsx: w.fsx, app, hooks, quarantineDir: path.resolve('/q'), stamp: () => 'STAMP', sleep: async (ms) => { sleeps.push(ms); if (extra.duringWait) extra.duringWait(w); }, now: () => NOW, ...(extra.depsExtra ?? {}) }, ...extra });
    return { out, sleeps, logs, hooks };
  } finally { mocks.forEach((m) => m.mock.restore()); }
}
const sends = (app) => app.calls.filter((c) => c.appName === 'chat' && c.command === 'send');
const merged = (w) => w.calls.some((c) => /(^| )merge --ff-only/.test(c));

// ---- the five conditions (pure verdict over collected facts) ----
test('safe: on main, behind, clean, nothing in the way, no locks, fast-forwardable', () => {
  const w = world();
  assert.deepEqual(safeCaseVerdict(collectFacts(ROOT, w)), { safe: true, reasons: [], quarantine: [], heal: false });
});

for (const [name, o, reason] of [
  ['1. not on main', { branch: 'feature/x' }, 'not-on-main'],
  ['5. ahead (diverged)', { ahead: 1 }, 'ahead-of-origin'],
  ['2. tracked modification', { status: ' M AGENTS.md\n' }, 'tracked-modifications'],
  ['3. untracked file at an incoming path', { files: { 'lib/new.ts': { mtimeMs: 1 } } }, 'untracked-collision: lib/new.ts'],
  ['3. a FILE where an incoming path needs a directory', { added: ['docs/x/y.md'], files: { 'docs/x': { mtimeMs: 1 } } }, 'untracked-collision: docs/x/y.md'],
  ['4. index.lock', { gitDirEntries: ['HEAD', 'index.lock'] }, 'git-lock: .git/index.lock'],
  ['4. refs/heads/main.lock', { files: { '.git/refs/heads/main.lock': {} } }, 'git-lock: .git/refs/heads/main.lock'],
  ['5. not fast-forwardable', { ancestor: false }, 'not-fast-forwardable'],
  ['nothing to do (0 behind)', { behind: 0 }, 'not-behind'],
]) {
  test(`not safe: ${name}`, () => {
    const v = safeCaseVerdict(collectFacts(ROOT, world(o)));
    assert.equal(v.safe, false);
    assert.ok(v.reasons.includes(reason), v.reasons.join(' | '));
  });
}

test('3. an existing DIRECTORY on the path to an incoming file is fine; an ignored file AT the path is a collision', () => {
  assert.equal(safeCaseVerdict(collectFacts(ROOT, world({ added: ['docs/x/y.md'], files: { docs: { dir: true }, 'docs/x': { dir: true } } }))).safe, true);
  // lstat sees ignored files too: git would overwrite one silently.
  assert.equal(safeCaseVerdict(collectFacts(ROOT, world({ added: ['.env'], files: { '.env': { mtimeMs: 1 } } }))).safe, false);
});

test('fail closed: a fetch failure or an unreadable ancestry check is not safe', () => {
  assert.match(safeCaseVerdict(collectFacts(ROOT, world({ fetchFails: true }))).reasons[0], /^cannot-verify: fatal: no network/);
  assert.match(safeCaseVerdict(collectFacts(ROOT, world({ ancestor: 'error' }))).reasons[0], /^cannot-verify/);
  assert.equal(safeCaseVerdict(null).safe, false);
});

// ---- pure helpers ----
test('writersSince: directories with writes in the window, deduped; older writes ignored', () => {
  const since = NOW - 7200000;
  assert.deepEqual(writersSince([
    { path: '/repo/engineering/tech-lead/decisions/a.md', mtimeMs: NOW - 60000 },
    { path: '/repo/engineering/tech-lead/decisions/b.md', mtimeMs: NOW - 120000 },
    { path: '/repo/agent-devops/old.txt', mtimeMs: since - 1 },
  ], since), ['/repo/engineering/tech-lead/decisions']);
});

test('findHolds (t/2457, TL p/9#2110): only a reply that IS a stop word halts the run (any case, trailing punctuation trimmed, optional ": reason")', () => {
  const p = (id, body, ref = 'p/1#2') => ({ ref, sender: { id }, body });
  // a standalone stop word is a hold: any case, with or without trailing punctuation or a ": reason"
  assert.equal(findHolds([p(TL, 'hold')], [TL]).length, 1);
  assert.equal(findHolds([p(TL, 'HOLD')], [TL]).length, 1);
  assert.equal(findHolds([p(TL, 'Hold.')], [TL]).length, 1, 'trailing punctuation is trimmed');
  assert.equal(findHolds([p(TL, 'hold: mid-commit')], [TL]).length, 1, 'a stop word with a ": reason" is a stop');
  assert.equal(findHolds([p(TL, 'stop')], [TL]).length, 1, 'the notice now asks for STOP');
  assert.equal(findHolds([p(TL, 'stop: editing')], [TL]).length, 1);
  // anything that merely CONTAINS a stop word, wrapped in other words, is a clearance
  assert.equal(findHolds([p(TL, 'HOLD please')], [TL]).length, 0, 'a sentence containing the word is not a standalone stop');
  assert.equal(findHolds([p(TL, 'go ahead, no objection')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'household')], [TL]).length, 0);
  assert.equal(findHolds([p(SENDER, NOTICE_TEXT)], [TL]).length, 0, 'our own notice text is not a hold');
  // a non-recipient is still ignored even when they say hold
  assert.equal(findHolds([p('someone-else', 'hold')], [TL]).length, 0);
});

test('findHolds (t/2457, TL p/9#2110): a chatty clearance is never a hold; only a standalone stop word is', () => {
  const p = (id, body, ref = 'p/1#2') => ({ ref, sender: { id }, body });
  // the natural clearance replies the notice provokes - none of these stop the ff
  assert.equal(findHolds([p(TL, 'No hold')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'no h-o-l-d, go ahead')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'No hold - fast-forward away.')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'Still no hold from Comp-Linguist. Go ahead.')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'NOT a hold')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'no a hold')], [TL]).length, 0);
  // a sentence that merely contains a stop word is a clearance too (fail-OPEN toward running)
  assert.equal(findHolds([p(TL, 'hold, I am mid-edit')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'no objection, but hold')], [TL]).length, 0);
  assert.equal(findHolds([p(TL, 'no, hold: I am editing')], [TL]).length, 0, 'a comma is not the ":" separator');
  assert.equal(findHolds([p(TL, 'no hold, and also hold')], [TL]).length, 0);
  // a deliberate standalone stop word still stops the run
  assert.equal(findHolds([p(TL, 'Hold.')], [TL]).length, 1);
  assert.equal(findHolds([p(TL, 'hold: mid-commit')], [TL]).length, 1);
  assert.equal(findHolds([p(TL, 'STOP')], [TL]).length, 1);
  // a non-recipient is still ignored even when they say hold
  assert.equal(findHolds([p('someone-else', 'No hold')], [TL]).length, 0);
});

test('t/2457 (TL p/9#2110): the notice names the stop word the reader must reply ("reply STOP to halt")', () => {
  assert.match(NOTICE_TEXT, /reply STOP to halt\.$/, 'the notice asks for STOP, not hold');
});

test('t/2457 (TL p/9#2110): when the sender IS the Lead, the lead ping is skipped (the chat app refuses a send-to-self); the writer notices still go out', async () => {
  const w = world({ others: ['engineering/tech-lead/decisions/d.md'], files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 1000 } } });
  const app = fakeApp({ owners: { 'engineering/tech-lead/decisions': TL } });
  const { out } = await go(w, app, { sender: LEAD });
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.ok(sends(app).some((s) => s.input.to === TL), 'the recent writer is still noticed');
  assert.ok(sends(app).every((s) => s.input.to !== LEAD), 'no send-to-self ping to the Lead');
});

// ---- the run ----
test('happy path: notice the writers and the Lead, wait 5 min, re-check, ff-only, post SHAs on t/557', async () => {
  const w = world({ others: ['engineering/tech-lead/decisions/d.md', 'agent-devops/x.md'],
    files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 600000 }, 'agent-devops/x.md': { mtimeMs: NOW - 9000000 } } });
  const app = fakeApp({ owners: { 'engineering/tech-lead/decisions': TL } });
  const { out, sleeps, hooks } = await go(w, app);
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.equal(out.action, 'fast-forwarded');
  assert.deepEqual(sleeps, [5 * 60 * 1000]);
  assert.deepEqual(sends(app).map((s) => s.input.to), [LEAD, TL], 'the Lead plus the recent writer (the old write is outside 2 h)');
  assert.ok(sends(app).every((s) => s.input.body.startsWith(NOTICE_TEXT) && s.input.sender === SENDER));
  // Hooks OFF (Security on #5517): the exact argv, with core.hooksPath at the empty dir made for it.
  assert.equal(hooks.made.length, 1);
  assert.ok(w.calls.includes(`-c core.hooksPath=${hooks.made[0]} merge --ff-only -q ${TARGET}`), w.calls.join('\n'));
  assert.deepEqual(hooks.removed, hooks.made, 'the empty hooks dir is removed afterwards');
  assert.equal(w.calls.filter((c) => c === 'fetch -q origin').length, 2, 'the conditions are read again (with a fetch) right before');
  const post = app.calls.find((c) => c.appName === 'tickets');
  assert.equal(post.input.id, TICKET);
  assert.match(post.input.body, new RegExp(`${HEAD.slice(0, 9)} → ${TARGET.slice(0, 9)}`));
  assert.match(post.input.body, /p\/lead-id#11, p\/tl-id#12; no hold/);
});

test('not safe -> exit 2, nothing sent, nothing merged (the caller alerts as today)', async () => {
  const w = world({ status: ' M x\n' });
  const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 2);
  assert.deepEqual(app.calls, []);
  assert.equal(merged(w), false);
});

test('HOLD (t/2457): a recipient replies with a standalone stop word ("hold: mid-commit") -> no ff, the Lead is told', async () => {
  const w = world({ others: ['engineering/tech-lead/decisions/d.md'], files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 1000 } } });
  const app = fakeApp({ owners: { 'engineering/tech-lead/decisions': TL }, replies: { [TL]: [{ ref: 'p/9#600', sender: { id: TL }, body: 'hold: mid-commit' }] } });
  const { out } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.equal(out.action, 'held');
  assert.deepEqual(out.holds, ['p/9#600']);
  assert.equal(merged(w), false);
  assert.match(sends(app).at(-1).input.body, /HELD: p\/9#600/);
  assert.equal(sends(app).at(-1).input.to, LEAD);
});

test('fail closed: an unreadable reply conversation counts as a hold', async () => {
  const w = world();
  const app = fakeApp({ failRead: LEAD });
  const { out } = await go(w, app);
  assert.equal(out.action, 'held');
  assert.deepEqual(out.holds, [`unreadable:${LEAD}`]);
  assert.equal(merged(w), false);
});

test('fail closed: a failed notice stops before the wait; nothing merged', async () => {
  const w = world({ others: ['engineering/tech-lead/decisions/d.md'], files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 1000 } } });
  const app = fakeApp({ owners: { 'engineering/tech-lead/decisions': TL }, failSendTo: TL });
  const { out, sleeps } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.deepEqual(out.reasons, [`notice-failed: ${TL}`]);
  assert.deepEqual(sleeps, []);
  assert.equal(merged(w), false);
});

test('fail closed: owners unreadable -> no notice, no ff, the Lead is told', async () => {
  const w = world({ others: ['a/b.md'], files: { 'a/b.md': { mtimeMs: NOW - 1000 } } });
  const app = fakeApp({ failResolve: true });
  const { out } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.equal(merged(w), false);
  assert.match(sends(app)[0].input.body, /NOT started: could not work out whom to notify/);
});

test('re-check: a condition that broke during the wait stops the ff (an agent started editing)', async () => {
  const w = world();
  const app = fakeApp();
  const { out } = await go(w, app, { duringWait: (x) => { x.status = ' M AGENTS.md\n'; } });
  assert.equal(out.exit, 3);
  assert.deepEqual(out.reasons, ['tracked-modifications']);
  assert.equal(merged(w), false);
  assert.match(sends(app).at(-1).input.body, /STOPPED at the re-check: tracked-modifications/);
});

test('re-check: origin/main moved during the wait -> ff to the NEW target, collisions judged against it', async () => {
  const w = world();
  const app = fakeApp();
  const { out } = await go(w, app, { duringWait: (x) => { x.target = 'ccccccccc3333'; x.behind = 4; } });
  assert.equal(out.exit, 0);
  assert.ok(w.calls.some((c) => c.endsWith('merge --ff-only -q ccccccccc3333')));
});

test('ff-only refusal is reported, never retried another way', async () => {
  const w = world({ mergeFails: true });
  const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.match(out.reasons[0], /^ff-failed: fatal: Not possible to fast-forward/);
  assert.ok(!w.calls.some((c) => /^(reset|stash|clean|checkout)/.test(c)), w.calls.join('\n'));
});

test('never resets, stashes, cleans or checks out, on any path', async () => {
  for (const o of [{}, { status: ' M x\n' }, { mergeFails: true }]) {
    const w = world(o);
    await go(w, fakeApp());
    assert.ok(!w.calls.some((c) => /^(reset|stash|clean|checkout|rm|mv)\b/.test(c)), w.calls.join('\n'));
  }
});

test('the sender is never noticed (chat refuses a send to yourself); dry-run sends nothing', async () => {
  const w = world({ others: ['operations/devops/worker/x.md'], files: { 'operations/devops/worker/x.md': { mtimeMs: NOW - 1000 } } });
  const app = fakeApp(); // owner defaults to SENDER
  const { out } = await go(w, app, { dryRun: true });
  assert.equal(out.action, 'dry-run');
  assert.deepEqual(out.recipients, [LEAD]);
  assert.deepEqual(sends(app), []);
  assert.equal(merged(w), false);
});

// ---- hooks off (Security on #5517, Lead p/233#144, t/604) ----
test('ffArgv: hooks disabled through an empty core.hooksPath, then merge --ff-only to the exact SHA', () => {
  assert.deepEqual(ffArgv('/tmp/nohooks-x', TARGET), ['-c', 'core.hooksPath=/tmp/nohooks-x', 'merge', '--ff-only', '-q', TARGET]);
});

test('every merge the run makes carries core.hooksPath (no bare merge), on the happy path and on a refusal', async () => {
  for (const o of [{}, { mergeFails: true }]) {
    const w = world(o);
    const { hooks } = await go(w, fakeApp());
    const merges = w.calls.filter((c) => /(^| )merge --ff-only/.test(c));
    assert.equal(merges.length, 1, JSON.stringify(o));
    assert.ok(merges[0].startsWith(`-c core.hooksPath=${hooks.made[0]} `), merges[0]);
    assert.deepEqual(hooks.removed, hooks.made, `removed even when the merge failed: ${JSON.stringify(o)}`);
  }
});

test('fail closed: no empty hooks dir -> no merge (never with hooks on), the Lead is told', async () => {
  const w = world();
  const app = fakeApp();
  const { out } = await go(w, app, { hooksFail: true });
  assert.equal(out.exit, 3);
  assert.deepEqual(out.reasons, ['no-hooks-dir: EACCES']);
  assert.equal(merged(w), false);
  assert.match(sends(app).at(-1).input.body, /could not make an empty hooks dir/);
});

test('the script runs no worktree sweep and no hook itself (code lines, comments excluded)', () => {
  const src = readFileSync(fileURLToPath(new URL('./shared-checkout-ff.mjs', import.meta.url)), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n');
  assert.doesNotMatch(code, /sweep-landed-worktrees|post-merge|\.githooks/);
});

// ---------------- t/1640: a BYTE-IDENTICAL untracked collision is moved aside (logged); everything else is refused as before ----------------

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const identicalWorld = (o = {}) => world({ added: ['docs/ux/t.md'], files: { 'docs/ux/t.md': { mtimeMs: 1 } }, others: ['docs/ux/t.md'], blobs: { 'docs/ux/t.md': SHA_A }, disk: { 'docs/ux/t.md': SHA_A }, ...o });

test('t/1640: an untracked file byte-identical to origin/main\'s copy is NOT a reason to refuse: the verdict is safe and names it for quarantine', () => {
  const v = safeCaseVerdict(collectFacts(ROOT, identicalWorld()));
  assert.equal(v.safe, true, v.reasons.join(' | '));
  assert.deepEqual(v.quarantine, ['docs/ux/t.md']);
});

test('t/1640: everything else is refused as before: different bytes, an IGNORED file (not untracked), a directory, a symlink, a file where a directory is needed, an unreadable blob or hash', () => {
  const refused = (o, why) => { const v = safeCaseVerdict(collectFacts(ROOT, identicalWorld(o))); assert.equal(v.safe, false, why); assert.deepEqual(v.quarantine, [], why); assert.ok(v.reasons.some((r) => /untracked-collision: docs\/ux\/t\.md/.test(r)), why + ': ' + v.reasons.join(' | ')); };
  refused({ disk: { 'docs/ux/t.md': SHA_B } }, 'different bytes (the real 12-08 case: one line differed)');
  refused({ others: [] }, 'an ignored file is not untracked');
  refused({ files: { 'docs/ux/t.md': { dir: true } } }, 'a directory');
  refused({ blobs: {} }, 'no blob to compare with');
  refused({ disk: {} }, 'the on-disk bytes cannot be hashed');
  refused({ blobs: { 'docs/ux/t.md': '' }, disk: { 'docs/ux/t.md': '' } }, 'two EMPTY hashes are not a match');
  const w = identicalWorld(); const lstat = w.fsx.lstat; w.fsx.lstat = (p) => { const st = lstat(p); return st && { ...st, isSymbolicLink: () => true }; };
  assert.equal(safeCaseVerdict(collectFacts(ROOT, w)).safe, false, 'a symlink');
  const parent = safeCaseVerdict(collectFacts(ROOT, world({ added: ['docs/x/y.md'], files: { 'docs/x': { mtimeMs: 1 } }, others: ['docs/x'], blobs: { 'docs/x/y.md': SHA_A }, disk: { 'docs/x/y.md': SHA_A } })));
  assert.equal(parent.safe, false, 'a file where a directory is needed'); assert.deepEqual(parent.quarantine, []);
});

test('t/1640: one identical and one DIFFERENT collision together: still refused, and only the different one is named', () => {
  const w = identicalWorld({ added: ['docs/ux/t.md', 'docs/ux/u.md'], files: { 'docs/ux/t.md': { mtimeMs: 1 }, 'docs/ux/u.md': { mtimeMs: 1 } }, others: ['docs/ux/t.md', 'docs/ux/u.md'], blobs: { 'docs/ux/t.md': SHA_A, 'docs/ux/u.md': SHA_A }, disk: { 'docs/ux/t.md': SHA_A, 'docs/ux/u.md': SHA_B } });
  const v = safeCaseVerdict(collectFacts(ROOT, w));
  assert.equal(v.safe, false);
  assert.ok(v.reasons.includes('untracked-collision: docs/ux/u.md'), v.reasons.join(' | '));
  assert.deepEqual(v.quarantine, ['docs/ux/t.md']);
});

test('t/1640: isIdenticalUntrackedFile reads raw bytes (hash-object --no-filters) and fails closed on any read error', () => {
  const calls = [];
  const git = (a) => { calls.push(a.join(' ')); if (a.includes('ls-files')) return 'p.md\0'; if (a[0] === 'rev-parse') return SHA_A + '\n'; return SHA_A + '\n'; };
  const st = { isDirectory: () => false };
  assert.equal(isIdenticalUntrackedFile(ROOT, 'p.md', st, { git }), true);
  assert.ok(calls.some((c) => /^hash-object --no-filters -- p\.md$/.test(c)), calls.join(' | '));
  assert.ok(calls.some((c) => /^--literal-pathspecs ls-files /.test(c)), 'ls-files runs with --literal-pathspecs: ' + calls.join(' | '));
  assert.equal(isIdenticalUntrackedFile(ROOT, 'p.md', st, { git: () => { throw new Error('boom'); } }), false);
  assert.equal(isIdenticalUntrackedFile(ROOT, 'p.md', null, { git }), false);
  assert.equal(isIdenticalUntrackedFile(ROOT, 'p.md', { isDirectory: () => false, isFile: () => false }, { git }), false, 'not a regular file');
});

test('t/1640: the run moves the identical file aside AFTER the notice and the hold check and BEFORE the merge, logs it, and reports it on t/557', async () => {
  const w = identicalWorld(); const app = fakeApp();
  const { out, logs } = await go(w, app);
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.deepEqual(w.moves, [['docs/ux/t.md', path.join(path.resolve('/q'), 'STAMP', 'docs', 'ux', 't.md')]]);
  assert.ok(logs.some((l) => /^QUARANTINE: moved docs\/ux\/t\.md \(byte-identical to origin\/main's copy, untracked\) to /.test(l)), logs.join('\n'));
  assert.ok(merged(w));
  assert.ok(sends(app).every((c) => /Untracked files byte-identical to origin\/main's copy will be moved aside first \(quarantine, kept\): docs\/ux\/t\.md/.test(c.input.body)), 'the notice names the file');
  const ticket = app.calls.find((c) => c.appName === 'tickets').input.body;
  assert.match(ticket, /Moved aside first, untracked and byte-identical to origin\/main's copy \(kept in quarantine\): docs\/ux\/t\.md -> /);
  assert.deepEqual(out.moved.map((m) => m.path), ['docs/ux/t.md']);
});

test('t/1640: a hold means NOTHING is moved; a dry run moves nothing and reports the plan', async () => {
  const w = identicalWorld(); const app = fakeApp({ replies: { [LEAD]: [{ ref: 'p/1#1', sender: { id: LEAD }, body: 'hold' }] } });
  const { out } = await go(w, app);
  assert.equal(out.action, 'held');
  assert.deepEqual(w.moves, []);
  const w2 = identicalWorld(); const d = await go(w2, fakeApp(), { dryRun: true });
  assert.deepEqual(w2.moves, []);
  assert.equal(d.out.action, 'dry-run'); assert.deepEqual(d.out.quarantine, ['docs/ux/t.md'], 'the dry run reports the plan');
});

test('t/1640: the file changed during the wait (no longer byte-identical) -> NOTHING is moved or merged, the Lead is told', async () => {
  const w = identicalWorld(); const app = fakeApp();
  const { out } = await go(w, app, { duringWait: (x) => { x.disk['docs/ux/t.md'] = SHA_B; } });
  assert.equal(out.exit, 3, JSON.stringify(out));
  assert.deepEqual(w.moves, []);
  assert.equal(merged(w), false);
  assert.ok(sends(app).some((c) => c.input.to === LEAD && /STOPPED/.test(c.input.body)));
});

test('t/1640: a failed move stops the run before the merge; the Lead is told which files were already moved', async () => {
  const w = identicalWorld({ moveFails: true }); const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.deepEqual(out.reasons, ['quarantine-failed: docs/ux/t.md']);
  assert.equal(merged(w), false);
  assert.ok(sends(app).some((c) => c.input.to === LEAD && /could not move docs\/ux\/t\.md aside/.test(c.input.body)));
});

test('t/1640: a refused collision (different bytes) is exit 2, nothing sent, nothing moved, nothing merged: the all-clear procedure applies', async () => {
  const w = identicalWorld({ disk: { 'docs/ux/t.md': SHA_B } }); const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 2);
  assert.deepEqual(w.moves, []);
  assert.equal(sends(app).length, 0);
  assert.equal(merged(w), false);
});

test('t/1640 follow-up (Security p/275#36 b): if the merge refuses after the move, the file is MOVED BACK, the Lead is told, and the run reports it as restored', async () => {
  const w = identicalWorld({ mergeFails: true }); const app = fakeApp();
  const { out, logs } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.deepEqual(w.restores, [[path.join(path.resolve('/q'), 'STAMP', 'docs', 'ux', 't.md'), 'docs/ux/t.md']], 'back from quarantine to the original path');
  assert.deepEqual(out.restored.map((m) => m.path), ['docs/ux/t.md']);
  assert.deepEqual(out.moved, [], 'nothing is left in quarantine');
  assert.ok(logs.some((l) => /^RESTORED: moved docs\/ux\/t\.md back from .* \(the merge was refused\)$/.test(l)), logs.join('\n'));
  assert.ok(sends(app).some((c) => c.input.to === LEAD && /Moved back to where they were: docs\/ux\/t\.md\./.test(c.input.body) && !/COULD NOT/.test(c.input.body)));
});

test('t/1640 follow-up: a restore that FAILS leaves the file in quarantine and the Lead is told exactly which', async () => {
  const w = identicalWorld({ mergeFails: true, restoreFails: true }); const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 3);
  assert.deepEqual(out.restored, []);
  assert.deepEqual(out.moved.map((m) => m.path), ['docs/ux/t.md']);
  assert.ok(sends(app).some((c) => c.input.to === LEAD && /COULD NOT move back \(still in quarantine, byte-identical to origin\/main's\): docs\/ux\/t\.md -> .* \(EBUSY\)/.test(c.input.body)));
});

test('t/1640 follow-up (Quality p/262#63): the blob is read at the fetched TARGET sha, never at the moving origin/main; ls-files runs with --literal-pathspecs', async () => {
  const w = identicalWorld();
  collectFacts(ROOT, w);
  assert.ok(w.blobRevs.length > 0 && w.blobRevs.every((r) => r === TARGET), w.blobRevs.join(','));
  assert.equal(w.literal, true, '--literal-pathspecs was passed');
  const w2 = identicalWorld(); const app = fakeApp();
  await go(w2, app);
  assert.ok(w2.blobRevs.length >= 2 && w2.blobRevs.every((r) => r === TARGET), 'the re-proof before the move also uses the target: ' + w2.blobRevs.join(','));
  assert.ok(!w2.calls.some((c) => /rev-parse origin\/main:/.test(c)), w2.calls.join(' | '));
});

test('t/1640 follow-up: the target moved after the facts were read: the re-proof uses the NEW facts\' target, so a blob that changed on main is compared at its own sha', async () => {
  const w = identicalWorld(); const app = fakeApp();
  const { out } = await go(w, app, { duringWait: (x) => { x.target = 'ccccccccc3333'; x.behind = 4; } });
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.ok(w.blobRevs.includes('ccccccccc3333'), w.blobRevs.join(','));
});

test('t/1640: the file changes AFTER the re-check and BEFORE the move (the third read differs): the re-proof stops it, nothing is moved or merged', async () => {
  const w = identicalWorld({ hashSeq: [SHA_A, SHA_A, SHA_B] }); const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 3, JSON.stringify(out));
  assert.deepEqual(out.reasons, ['quarantine-changed: docs/ux/t.md']);
  assert.deepEqual(w.moves, []);
  assert.equal(merged(w), false);
  assert.ok(sends(app).some((c) => c.input.to === LEAD && /stopped being a byte-identical untracked copy/.test(c.input.body)));
});

// ---- REAL git: the collision facts and the move against a real repository (host git config isolated: Git for Windows defaults to autocrlf=true) ----
test('t/1640 REAL git: an identical untracked copy is found, a different one and an ignored one are not; the move leaves the bytes in quarantine and the merge then succeeds', async () => {
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't1640-'));
  const empty = path.join(b, 'empty-gitconfig'); fs.writeFileSync(empty, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const origin = path.join(b, 'origin.git'); const seed = path.join(b, 'seed'); const shared = path.join(b, 'shared');
    fs.mkdirSync(seed); g(b, 'init', '-q', '--bare', '-b', 'main', origin); g(seed, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(seed, 'a.txt'), 'a\n'); g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'one'); g(seed, 'remote', 'add', 'origin', origin); g(seed, 'push', '-q', 'origin', 'main');
    g(b, 'clone', '-q', origin, shared);
    fs.mkdirSync(path.join(seed, 'docs')); fs.writeFileSync(path.join(seed, '.gitignore'), 'ign.txt\n');
    fs.writeFileSync(path.join(seed, 'docs', 'same.md'), 'same\n'); fs.writeFileSync(path.join(seed, 'docs', 'diff.md'), 'on main\n'); fs.writeFileSync(path.join(seed, 'ign.txt'), 'x\n');
    g(seed, 'add', '-A'); g(seed, 'add', '-f', 'ign.txt'); g(seed, 'commit', '-q', '-m', 'two'); g(seed, 'push', '-q', 'origin', 'main');
    // the shared checkout (behind by one) holds: an identical untracked copy, a different one, and (after .gitignore lands) nothing ignored yet
    fs.mkdirSync(path.join(shared, 'docs')); fs.writeFileSync(path.join(shared, 'docs', 'same.md'), 'same\n'); fs.writeFileSync(path.join(shared, 'docs', 'diff.md'), 'a stray draft\n');
    const git = (a) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: shared, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const fsx = { lstat: (p) => { try { return fs.lstatSync(p); } catch { return null; } }, readdir: (p) => fs.readdirSync(p) };
    const facts = collectFacts(shared, { git, fsx });
    assert.equal(facts.error, undefined, facts.error);
    assert.deepEqual(facts.collisions.sort(), ['docs/diff.md', 'docs/same.md']);
    assert.deepEqual(facts.identical, ['docs/same.md'], 'only the byte-identical untracked copy');
    const v = safeCaseVerdict(facts);
    assert.equal(v.safe, false); assert.ok(v.reasons.includes('untracked-collision: docs/diff.md'), v.reasons.join(' | '));
    // the different one goes away (the owner's call): now the identical one is quarantined and the merge goes through
    fs.rmSync(path.join(shared, 'docs', 'diff.md'));
    const facts2 = collectFacts(shared, { git, fsx });
    assert.equal(safeCaseVerdict(facts2).safe, true);
    assert.deepEqual(safeCaseVerdict(facts2).quarantine, ['docs/same.md']);
    const dest = path.join(b, 'q', 'STAMP', 'docs', 'same.md');
    fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(path.join(shared, 'docs', 'same.md'), dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'same\n');
    git(['merge', '--ff-only', '-q', 'origin/main']);
    assert.equal(git(['rev-parse', 'HEAD']).trim(), git(['rev-parse', 'origin/main']).trim());
    assert.equal(fs.readFileSync(path.join(shared, 'docs', 'same.md'), 'utf8'), 'same\n', 'main\'s copy is now in place');
    assert.equal(git(['status', '--porcelain']).trim(), '', 'clean');
  } finally { fs.rmSync(b, { recursive: true, force: true }); }
});

test('t/1640 REAL git: a file git IGNORES at an incoming path is a collision that is never quarantined', () => {
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't1640-'));
  const empty = path.join(b, 'empty-gitconfig'); fs.writeFileSync(empty, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const origin = path.join(b, 'origin.git'); const seed = path.join(b, 'seed'); const shared = path.join(b, 'shared');
    fs.mkdirSync(seed); g(b, 'init', '-q', '--bare', '-b', 'main', origin); g(seed, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(seed, '.gitignore'), 'ign.txt\n'); fs.writeFileSync(path.join(seed, 'a.txt'), 'a\n'); g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'one'); g(seed, 'remote', 'add', 'origin', origin); g(seed, 'push', '-q', 'origin', 'main');
    g(b, 'clone', '-q', origin, shared);
    fs.writeFileSync(path.join(seed, 'ign.txt'), 'x\n'); g(seed, 'add', '-f', 'ign.txt'); g(seed, 'commit', '-q', '-m', 'two'); g(seed, 'push', '-q', 'origin', 'main');
    fs.writeFileSync(path.join(shared, 'ign.txt'), 'x\n');   // byte-identical, but IGNORED in the shared checkout
    const git = (a) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: shared, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const facts = collectFacts(shared, { git, fsx: { lstat: (p) => { try { return fs.lstatSync(p); } catch { return null; } }, readdir: (p) => fs.readdirSync(p) } });
    assert.deepEqual(facts.collisions, ['ign.txt']);
    assert.deepEqual(facts.identical, [], 'ignored: not untracked, so never moved');
    assert.equal(safeCaseVerdict(facts).safe, false);
  } finally { fs.rmSync(b, { recursive: true, force: true }); }
});

// ---- moveAside: the CLI's mover, exported and tested on its branches (Quality p/262#63: five survivors were all here) ----
test('moveAside (real fs): moves into a new folder; refuses an existing destination and leaves BOTH files; link errors other than EEXIST and EXDEV are rethrown', () => {
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't1640m-'));
  try {
    const from = path.join(b, 'a.txt'); const to = path.join(b, 'q', 'STAMP', 'docs', 'a.txt');
    fs.writeFileSync(from, 'one');
    moveAside(from, to);
    assert.throws(() => fs.readFileSync(from), (e) => e.code === 'ENOENT', 'the source is gone (one read, no existence check before a write)'); assert.equal(fs.readFileSync(to, 'utf8'), 'one');
    fs.writeFileSync(from, 'two');
    assert.throws(() => moveAside(from, to), /the quarantine destination already exists/);
    assert.equal(fs.readFileSync(from, 'utf8'), 'two', 'the source is untouched'); assert.equal(fs.readFileSync(to, 'utf8'), 'one', 'the destination is untouched');
    assert.throws(() => moveAside(path.join(b, 'missing.txt'), path.join(b, 'q2', 'x.txt')), (e) => e.code === 'ENOENT', 'a non-EXDEV, non-EEXIST error comes through as it is');
  } finally { fs.rmSync(b, { recursive: true, force: true }); }
});

/** An in-memory fs: linkSync is the move (EXCLUSIVE: EEXIST when the destination exists) or throws `linkError` (EXDEV by default: another drive); copyFileSync with COPYFILE_EXCL is exclusive too. Calls are recorded. */
function crossDriveFs({ copyDiffers = false, copyFails = false, linkError = 'EXDEV', unlinkFails = false } = {}) {
  const calls = []; const files = new Map([['/from', Buffer.from('payload')]]);
  const err = (code) => Object.assign(new Error(code), { code });
  return {
    calls, files,
    constants: { COPYFILE_EXCL: 1 },
    mkdirSync: (d, o) => calls.push(['mkdir', d, o.recursive]),
    linkSync: (a, b) => { calls.push(['link', a, b]); if (linkError) throw err(linkError); if (files.has(b)) throw err('EEXIST'); files.set(b, files.get(a)); },
    copyFileSync: (a, b, flags) => { calls.push(['copy', a, b, flags]); if (copyFails) throw new Error('copy failed'); if ((flags & 1) && files.has(b)) throw err('EEXIST'); files.set(b, copyDiffers ? Buffer.from('other') : Buffer.from(files.get(a))); },
    readFileSync: (p) => files.get(p),
    unlinkSync: (p) => { calls.push(['unlink', p]); if (unlinkFails) throw new Error('EBUSY'); files.delete(p); },
  };
}

test('moveAside across drives (EXDEV): copy with COPYFILE_EXCL, compare the bytes, THEN unlink the original', () => {
  const fx = crossDriveFs();
  moveAside('/from', '/q/to', fx);
  assert.deepEqual(fx.calls.map((c) => c[0]), ['mkdir', 'link', 'copy', 'unlink'], 'the link is tried first, refused as another drive, then the copy');
  assert.deepEqual(fx.calls[2], ['copy', '/from', '/q/to', 1], 'copied with COPYFILE_EXCL');
  assert.deepEqual(fx.calls[3], ['unlink', '/from']);
  assert.equal(fx.files.has('/from'), false); assert.equal(fx.files.get('/q/to').toString(), 'payload');
});

test('moveAside across drives: a copy that differs from the original is NEVER followed by an unlink (the original stays)', () => {
  const fx = crossDriveFs({ copyDiffers: true });
  assert.throws(() => moveAside('/from', '/q/to', fx), /the copy differs from the original; the original was left in place/);
  assert.ok(!fx.calls.some((c) => c[0] === 'unlink'), 'no unlink');
  assert.equal(fx.files.has('/from'), true);
});

test('moveAside across drives: a failed copy leaves the original; a link error that is not EXDEV or EEXIST does not copy at all', () => {
  const fx = crossDriveFs({ copyFails: true });
  assert.throws(() => moveAside('/from', '/q/to', fx), /copy failed/);
  assert.ok(!fx.calls.some((c) => c[0] === 'unlink'));
  const other = crossDriveFs({ linkError: 'EPERM' });
  assert.throws(() => moveAside('/from', '/q/to', other), (e) => e.code === 'EPERM');
  assert.ok(!other.calls.some((c) => c[0] === 'copy' || c[0] === 'unlink'), 'EPERM is not treated as a cross-drive move');
  const missing = crossDriveFs({ linkError: 'ENOENT' });
  assert.throws(() => moveAside('/from', '/q/to', missing), (e) => e.code === 'ENOENT');
  assert.ok(!missing.calls.some((c) => c[0] === 'copy' || c[0] === 'unlink'), 'a missing source is rethrown, never copied');
  const exists = crossDriveFs({ linkError: null }); exists.files.set('/q/to', Buffer.from('already'));
  assert.throws(() => moveAside('/from', '/q/to', exists), /already exists/);
  assert.ok(!exists.calls.some((c) => c[0] === 'copy' || c[0] === 'unlink'), 'EEXIST from the link stops before any copy and any unlink');
  assert.equal(exists.files.get('/q/to').toString(), 'already', 'the earlier quarantined copy is untouched');
  const existsAcross = crossDriveFs(); existsAcross.files.set('/q/to', Buffer.from('already'));
  assert.throws(() => moveAside('/from', '/q/to', existsAcross), /already exists/);
  assert.ok(!existsAcross.calls.some((c) => c[0] === 'unlink'), 'across drives an existing destination is refused by COPYFILE_EXCL, and the original stays');
  assert.equal(existsAcross.files.get('/q/to').toString(), 'already');
});

test('t/1640 follow-up REAL git: a file whose NAME has glob characters is matched as itself (--literal-pathspecs) and quarantined when identical', () => {
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't1640g-'));
  const empty = path.join(b, 'empty-gitconfig'); fs.writeFileSync(empty, '');
  const env = { ...process.env, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: '1' };
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const origin = path.join(b, 'origin.git'); const seed = path.join(b, 'seed'); const shared = path.join(b, 'shared');
    fs.mkdirSync(seed); g(b, 'init', '-q', '--bare', '-b', 'main', origin); g(seed, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(seed, 'a.txt'), 'a\n'); g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'one'); g(seed, 'remote', 'add', 'origin', origin); g(seed, 'push', '-q', 'origin', 'main');
    g(b, 'clone', '-q', origin, shared);
    fs.mkdirSync(path.join(seed, 'docs')); fs.writeFileSync(path.join(seed, 'docs', 'n[1].md'), 'glob name\n'); g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'two'); g(seed, 'push', '-q', 'origin', 'main');
    fs.mkdirSync(path.join(shared, 'docs')); fs.writeFileSync(path.join(shared, 'docs', 'n[1].md'), 'glob name\n');
    const git = (a) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd: shared, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const facts = collectFacts(shared, { git, fsx: { lstat: (p) => { try { return fs.lstatSync(p); } catch { return null; } }, readdir: (p) => fs.readdirSync(p) } });
    assert.equal(facts.error, undefined, facts.error);
    assert.deepEqual(facts.identical, ['docs/n[1].md'], 'the bracket name is found as itself');
  } finally { fs.rmSync(b, { recursive: true, force: true }); }
});

test('realFsx (what the CLI passes to run): lstat and readdir are the real ones, and its moveAside is moveAside: an existing destination is REFUSED, not overwritten', () => {
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 't1640r-'));
  try {
    const x = realFsx();
    const a = path.join(b, 'a.txt'); const dest = path.join(b, 'q', 'a.txt');
    fs.writeFileSync(a, 'src');
    assert.equal(x.lstat(path.join(b, 'nope')), null, 'a missing path is null, not an exception');
    assert.equal(x.lstat(a).isFile(), true);
    assert.deepEqual(x.readdir(b), ['a.txt']);
    x.moveAside(a, dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'src');
    fs.writeFileSync(a, 'second');
    assert.throws(() => x.moveAside(a, dest), /the quarantine destination already exists/);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'src', 'the earlier quarantined copy was not overwritten');
  } finally { fs.rmSync(b, { recursive: true, force: true }); }
});

test('moveAside on the same drive: link then unlink (never a rename, never an existence check); a failing unlink after the link keeps BOTH copies and says so', () => {
  const fx = crossDriveFs({ linkError: null });
  moveAside('/from', '/q/to', fx);
  assert.deepEqual(fx.calls.map((c) => c[0]), ['mkdir', 'link', 'unlink']);
  assert.deepEqual(fx.calls[1], ['link', '/from', '/q/to']);
  assert.equal(fx.files.has('/from'), false); assert.equal(fx.files.get('/q/to').toString(), 'payload');
  const stuck = crossDriveFs({ linkError: null, unlinkFails: true });
  assert.throws(() => moveAside('/from', '/q/to', stuck), /was linked into quarantine at \/q\/to but the original could not be removed \(EBUSY\); both copies are intact/);
  assert.equal(stuck.files.has('/from'), true); assert.equal(stuck.files.has('/q/to'), true);
});

// ---- the 'WARN: could not post this on t/557: fetch failed' report (Lead p/233#920): the failure must say WHY ----

const resetCause = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });

test('describeFetchFailure keeps the cause code and message, the elapsed time and the endpoint (Node says only "fetch failed")', () => {
  const m = describeFetchFailure(resetCause(), 1234);
  assert.match(m, /^fetch failed \(cause: ECONNRESET read ECONNRESET\) after 1234 ms, calling http:\/\/127\.0\.0\.1:7420\/api\/mcp$/);
  assert.match(describeFetchFailure(new TypeError('fetch failed'), 5), /^fetch failed after 5 ms, calling /, 'no cause: nothing invented');
  assert.match(describeFetchFailure(Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED 127.0.0.1:7420') }), 1), /\(cause: connect ECONNREFUSED 127\.0\.0\.1:7420\)/);
  assert.match(describeFetchFailure('plain string', 2), /^plain string after 2 ms/);
});

test('appRun: a failed fetch becomes an error naming the app and command, the cause, the elapsed time; the original error stays as .cause', async () => {
  let t = 1000;
  const nowFn = () => { const v = t; t += 250; return v; };
  const boom = resetCause();
  await assert.rejects(() => appRun('tickets', 'comment', { id: 't/557' }, { fetchFn: async () => { throw boom; }, nowFn }), (e) => {
    assert.match(e.message, /^tickets comment: fetch failed \(cause: ECONNRESET read ECONNRESET\) after 250 ms, calling http:\/\/127\.0\.0\.1:7420\/api\/mcp$/);
    assert.equal(e.cause, boom);
    return true;
  });
});

test('appRun: a good answer, and a daemon refusal, behave as before (the new wrapper does not touch them)', async () => {
  const ok = { json: async () => ({}), text: async () => JSON.stringify({ result: { structuredContent: { result: { stdout: JSON.stringify({ id: 't/557#1' }) } } } }) };
  assert.deepEqual(await appRun('tickets', 'comment', {}, { fetchFn: async () => ok }), { id: 't/557#1' });
  const refused = { text: async () => JSON.stringify({ result: { structuredContent: { result: { stdout: JSON.stringify({ error: { code: 'NotFound', message: 'no such ticket' } }) } } } }) };
  await assert.rejects(() => appRun('tickets', 'comment', {}, { fetchFn: async () => refused }), /^Error: tickets comment: no such ticket$/);
  await assert.rejects(() => appRun('tickets', 'comment', {}, { fetchFn: async () => ({ text: async () => 'garbage' }) }), /^Error: tickets comment: no answer \(garbage\)$/);
});

test('a failed ticket comment after a good fast-forward: the Lead gets the report plus the WARN carrying the cause and the timing (the 12-10 04:06Z case)', async () => {
  const w = world();
  const err = Object.assign(new Error('tickets comment: ' + describeFetchFailure(resetCause(), 77)), {});
  const app = fakeApp({ failComment: err });
  const { out } = await go(w, app);
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.equal(out.action, 'fast-forwarded');
  const leadMsgs = app.calls.filter((c) => c.appName === 'chat' && c.command === 'send' && c.input.to === LEAD && /could not post this on/.test(c.input.body));
  assert.equal(leadMsgs.length, 1);
  assert.match(leadMsgs[0].input.body, /\(WARN: could not post this on t\/557: tickets comment: fetch failed \(cause: ECONNRESET read ECONNRESET\) after 77 ms, calling http:\/\/127\.0\.0\.1:7420\/api\/mcp\)/);
  assert.match(leadMsgs[0].input.body, /Shared checkout fast-forwarded/);
});

test('t/1903: only the merge carries AITRIAD_SHARED_CHECKOUT_FF=1 (the reference-transaction layer, #6751); no other git call does', async () => {
  const w = world({});
  const { out } = await go(w, fakeApp({ owners: {} }));
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.deepEqual(w.mergeEnvs, [{ AITRIAD_SHARED_CHECKOUT_FF: '1' }], 'exactly one merge, with the variable');
  assert.ok(w.otherEnvs.length > 0 && w.otherEnvs.every((e) => e === null), 'fetch, status and the reads run without it');
  assert.deepEqual(FF_ENV, { AITRIAD_SHARED_CHECKOUT_FF: '1' });
});

test('t/1903 makeGit (the real shim): with env the child gets process.env plus the token (PATH kept); without env no env option is passed', () => {
  const seen = [];
  const fake = (cmd, args, opts) => { seen.push({ cmd, args, opts }); return 'ok'; };
  const git = makeGit('/repo', fake);
  assert.equal(git(['merge', '--ff-only', '-q', 'abc'], FF_ENV), 'ok');
  assert.equal(seen[0].cmd, 'git');
  assert.deepEqual(seen[0].args, ['merge', '--ff-only', '-q', 'abc']);
  assert.equal(seen[0].opts.cwd, '/repo');
  assert.equal(seen[0].opts.env.AITRIAD_SHARED_CHECKOUT_FF, '1', 'the token reaches the child');
  assert.equal(seen[0].opts.env.PATH ?? seen[0].opts.env.Path, process.env.PATH ?? process.env.Path, 'the child keeps the parent environment (PATH)');
  git(['status', '--short']);
  assert.equal('env' in seen[1].opts, false, 'a call without env carries no env key');
  assert.equal(seen[1].opts.encoding, 'utf8');
  git(['fetch', 'origin']);
  assert.ok(seen.slice(1).every((c) => !('env' in c.opts)), 'only the call given the env carries it');
});

// ---- t/2047 (TL ruling p/9#1676, incident t/557#73): heal the "bare pull refused at the ref update" state: worktree == index == the target's tree ----
const healWorld = (o = {}) => world({ status: 'M  lib/a.ts\nA  lib/new.ts\n', wtEqIndex: true, indexEqTarget: true, files: { 'lib/new.ts': { mtimeMs: 1 } }, ...o });
const GUARD_LINE = '2026-11-25T08:40:00Z\tcollaborator=unknown\tpid=845440\tclass=ref-update\tref=refs/heads/main';

test('t/2047: worktree == index == the target tree heals: the verdict is safe with heal=true even though files are staged and the incoming path is already on disk (it is tracked, not a collision)', () => {
  const f = collectFacts(ROOT, healWorld());
  assert.equal(f.healable, true); assert.deepEqual(f.differing, []);
  const v = safeCaseVerdict(f);
  assert.deepEqual(v, { safe: true, reasons: [], quarantine: [], heal: true });
});

test('t/2047: the heal runs the SAME notice, 5-minute wait, hold read and re-check, then a ref-only ff-only merge with the allowed variable only on the merge, and says WARN with the guard log\'s last refusal', async () => {
  const w = healWorld(); const app = fakeApp();
  const { out, sleeps, hooks, logs } = await go(w, app, { depsExtra: { lastRefusal: async () => GUARD_LINE } });
  assert.equal(out.exit, 0, JSON.stringify(out)); assert.equal(out.action, 'fast-forwarded');
  assert.deepEqual(sleeps, [5 * 60 * 1000], 'the notice wait still applies');
  assert.ok(sends(app).length >= 1 && sends(app).every((c) => c.input.body.startsWith(NOTICE_TEXT) && /already equal the target/.test(c.input.body)));
  assert.ok(w.calls.includes(`-c core.hooksPath=${hooks.made[0]} merge --ff-only -q ${TARGET}`), w.calls.join('\n'));
  assert.deepEqual(w.mergeEnvs, [FF_ENV], 'the variable goes on the merge call only');
  assert.equal(w.calls.filter((c) => /^(checkout|reset|stash|clean|restore)\b/.test(c)).length, 0, 'no tree-touching command is ever run');
  const ticket = app.calls.find((c) => c.appName === 'tickets').input.body;
  assert.match(ticket, /WARN: the shared checkout's index and tree already equalled bbbbbbbbb \(an earlier pull was refused at the ref update; HEAD lagged\): healed by a ref-only fast-forward; the guard log's last ref-update refusal: 2026-11-25T08:40:00Z\t.*class=ref-update/);
  assert.ok(logs.some((l) => /^WARN: the shared checkout's index and tree already equalled/.test(l)), 'a WARN on the console too');
});

test('t/2047: with no refusal line in the guard log the WARN says so; an unreadable log is the same, never a failure', async () => {
  for (const lastRefusal of [async () => null, async () => { throw new Error('EBUSY'); }, undefined]) {
    const w = healWorld(); const app = fakeApp();
    const { out } = await go(w, app, lastRefusal ? { depsExtra: { lastRefusal } } : {});
    assert.equal(out.exit, 0);
    assert.match(app.calls.find((c) => c.appName === 'tickets').input.body, /no ref-update refusal line in the guard log in the last hour/);
  }
});

test('t/2047: ONE differing file REFUSES (exit 2): the index differs from the target, the path is named, nothing is sent and nothing changes', async () => {
  const w = healWorld({ indexEqTarget: false, idxDiff: ['docs/other.md'] }); const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 2); assert.equal(out.action, 'not-safe');
  assert.ok(out.reasons.includes('tracked-modifications')); assert.ok(out.reasons.includes('differs-from-target: docs/other.md'), out.reasons.join(' | '));
  assert.deepEqual(app.calls, []); assert.equal(merged(w), false);
  assert.equal(w.calls.filter((c) => /^(checkout|reset|stash|clean|restore|update-ref)\b/.test(c)).length, 0);
});

test('t/2047: an UNSTAGED difference (worktree != index) refuses, with its path named, even when the index equals the target', async () => {
  const w = healWorld({ wtEqIndex: false, wtDiff: ['lib/a.ts'] }); const app = fakeApp();
  const { out } = await go(w, app);
  assert.equal(out.exit, 2); assert.ok(out.reasons.includes('differs-from-target: lib/a.ts'), out.reasons.join(' | '));
  assert.equal(merged(w), false); assert.deepEqual(app.calls, []);
});

test('t/2047: the differing paths are listed up to 20 and then "..." (the first 20, sorted)', () => {
  const idxDiff = Array.from({ length: 30 }, (_, i) => `d/f${String(i).padStart(2, '0')}.md`);
  const v = safeCaseVerdict(collectFacts(ROOT, healWorld({ indexEqTarget: false, idxDiff })));
  const line = v.reasons.find((r) => r.startsWith('differs-from-target:'));
  assert.equal(line.match(/d\/f\d\d\.md/g).length, 20, line);
  assert.ok(line.includes('d/f00.md') && line.includes('d/f19.md') && !line.includes('d/f20.md'), 'the first 20, sorted');
  assert.ok(line.endsWith(', ...'));
});

test('t/2047: a git LOCK refuses even in the otherwise healable state', async () => {
  for (const entry of ['index.lock', 'HEAD.lock']) {
    const w = healWorld({ gitDirEntries: ['HEAD', 'config', 'index', entry] }); const app = fakeApp();
    const { out } = await go(w, app);
    assert.equal(out.exit, 2, entry); assert.ok(out.reasons.some((r) => r.startsWith('git-lock:')), out.reasons.join(' | '));
    assert.equal(merged(w), false);
  }
});

test('t/2047: HEAD not an ancestor of the target (diverged or ahead) refuses in the otherwise healable state; so does not being on main', async () => {
  for (const o of [{ ancestor: false, ahead: 2 }, { ancestor: false }, { branch: 'feature/x' }]) {
    const w = healWorld(o); const app = fakeApp();
    const { out } = await go(w, app);
    assert.equal(out.exit, 2, JSON.stringify(o)); assert.equal(merged(w), false); assert.deepEqual(app.calls, []);
  }
});

test('t/2047: a hold during the wait stops the heal like any other fast-forward (nothing moves)', async () => {
  const w = healWorld(); const app = fakeApp({ replies: { [LEAD]: [{ ref: 'p/x#1', sender: { id: LEAD }, body: 'hold' }] } });
  const { out } = await go(w, app);
  assert.equal(out.exit, 3); assert.equal(out.action, 'held'); assert.equal(merged(w), false);
});

test('t/2047: the state changing during the wait (a file now differs from the target) STOPS at the re-check and merges nothing', async () => {
  const w = healWorld(); const app = fakeApp();
  const { out } = await go(w, app, { duringWait: (x) => { x.indexEqTarget = false; x.idxDiff = ['lib/a.ts']; } });
  assert.equal(out.exit, 3); assert.equal(merged(w), false);
  assert.ok(sends(app).some((c) => /STOPPED at the re-check/.test(c.input.body)), 'the Lead is told');
});

test('t/2047: a read that fails (git diff exits with an error, not 1) is unreadable: cannot-verify, never a heal', () => {
  const w = healWorld(); const orig = w.git;
  w.git = (argv, env) => { if (argv[0] === 'diff' && argv.includes('--quiet')) throw Object.assign(new Error('fatal: bad revision'), { status: 128 }); return orig(argv, env); };
  const v = safeCaseVerdict(collectFacts(ROOT, w));
  assert.equal(v.safe, false); assert.match(v.reasons[0], /^cannot-verify: /); assert.equal(v.heal, false);
});

test('t/2047: nothing modified means the plain path as before (no diff --quiet is even asked, and heal is false)', () => {
  const w = world(); const f = collectFacts(ROOT, w);
  assert.equal(f.healable, false); assert.equal(w.calls.filter((c) => c.includes('--quiet')).length, 0);
  assert.equal(safeCaseVerdict(f).heal, false);
});

// ---- t/2022: no message grows with the number of moved files ----
test('t/2022 capList: at most N items then the count of the rest; short lists untouched', () => {
  assert.equal(capList(['a', 'b']), 'a, b');
  assert.equal(capList(Array.from({ length: 10 }, (_, i) => `p${i}`)), Array.from({ length: 10 }, (_, i) => `p${i}`).join(', '));
  assert.equal(capList(Array.from({ length: 11 }, (_, i) => `p${i}`)), 'p0, p1, p2, p3, p4, p5, p6, p7, p8, p9 and 1 more (11 in all)');
  assert.equal(capList([]), '');
});

test('t/2022: 200 moved paths of 250 characters: every chat body and the ticket stay small, the count is stated, and the FULL list goes to a file whose path is quoted', async () => {
  const names = Array.from({ length: 200 }, (_, i) => `${'d'.repeat(120)}/${String(i).padStart(3, '0')}${'x'.repeat(124)}.md`);
  assert.ok(names.every((n) => n.length >= 250));
  const w = world({ added: names, files: Object.fromEntries(names.map((n) => [n, { mtimeMs: 1 }])), others: names, blobs: Object.fromEntries(names.map((n) => [n, 'a'.repeat(40)])), disk: Object.fromEntries(names.map((n) => [n, 'a'.repeat(40)])) });
  const app = fakeApp(); const saved = [];
  const { out } = await go(w, app, { depsExtra: { saveList: (lines) => { saved.push(...lines); return 'C:/q/moved-STAMP.txt'; } } });
  assert.equal(out.exit, 0, JSON.stringify(out)); assert.equal(out.moved.length, 200);
  for (const c of app.calls.filter((x) => x.command === 'send' || x.command === 'comment')) assert.ok(c.input.body.length < 8000, `${c.command} body is ${c.input.body.length} chars`);   // 10 listed paths of ~500 characters (path + quarantine path), however many moved
  const ticket = app.calls.find((c) => c.appName === 'tickets').input.body;
  assert.match(ticket, /and 190 more \(200 in all\)/); assert.match(ticket, /full list: C:\/q\/moved-STAMP\.txt/);
  assert.equal(saved.length, 200); assert.ok(saved[0].startsWith(names[0] + '\t'));
});

test('t/2022: a quarantine failure after many moves says so in a short body (first 10 + count + the list file); a list that cannot be saved is said, not thrown', async () => {
  const names = Array.from({ length: 40 }, (_, i) => `docs/${'q'.repeat(200)}${i}.md`);
  const w = world({ added: names, files: Object.fromEntries(names.map((n) => [n, { mtimeMs: 1 }])), others: names, blobs: Object.fromEntries(names.map((n) => [n, 'a'.repeat(40)])), disk: Object.fromEntries(names.map((n) => [n, 'a'.repeat(40)])) });
  const orig = w.fsx.moveAside; let n = 0;
  w.fsx.moveAside = (a, b) => { n++; if (n === 31) throw new Error('EPERM'); return orig(a, b); };
  const app = fakeApp();
  const { out } = await go(w, app, { depsExtra: { saveList: () => { throw new Error('disk full'); } } });
  assert.equal(out.exit, 3);
  const stop = sends(app).find((c) => /STOPPED: could not move/.test(c.input.body));
  assert.ok(stop && stop.input.body.length < 4000, stop?.input.body.length);
  assert.match(stop.input.body, /and 20 more \(30 in all\)/); assert.match(stop.input.body, /could not be saved: disk full/);
});

test('t/2022: with NO recent writers the Lead is still noticed, and a failed notice stops BEFORE any merge (the notice step is never skipped)', async () => {
  const w = world(); const app = fakeApp({ failSendTo: LEAD });
  const { out } = await go(w, app);
  assert.equal(out.exit, 3); assert.equal(out.action, 'stopped'); assert.ok(out.reasons[0].startsWith('notice-failed'));
  assert.equal(merged(w), false);
  const ok = fakeApp(); const w2 = world(); await go(w2, ok);
  assert.deepEqual(sends(ok).map((s) => s.input.to), [LEAD], 'zero writers still means the Lead gets the notice');
});

// ---- the guard log line ----
test('t/2047 lastRefusalLine: the LAST class=ref-update line within the hour; older, other classes, bad times and empty input give null', () => {
  const now = Date.parse('2026-12-11T20:30:00Z');
  const log = [
    '2026-12-11T20:10:54Z\tcollaborator=unknown\tpid=1\tclass=ref-update\tref=refs/heads/main',
    '2026-12-11T20:18:49.694Z\tcollaborator=x\tclass=token\tcommand=AITRIAD_SHARED_CHECKOUT_FF',
    '2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=HEAD',
  ].join('\n');
  assert.equal(lastRefusalLine(log, now), '2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=HEAD');
  assert.equal(lastRefusalLine(log, Date.parse('2026-12-11T21:25:00Z')), null, 'both older than an hour');
  assert.equal(lastRefusalLine(log, Date.parse('2026-12-11T21:19:00Z')), '2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=HEAD', 'just inside the hour');
  assert.equal(lastRefusalLine('', now), null); assert.equal(lastRefusalLine(undefined, now), null);
  assert.equal(lastRefusalLine('garbage\tclass=ref-update\n', now), 'a refusal line could not be parsed', 'a matching line without a readable time is reported as unparsable, never quoted');
  assert.equal(lastRefusalLine('2026-12-11T20:40:00Z\tclass=ref-update\tref=refs/heads/main', now), null, 'a time in the future (clock skew over a minute) is not used');
  assert.equal(lastRefusalLine('2026-12-11T20:10:00Z\tclass=pull\tcommand=git pull', now), null, 'another class');
});

test('t/2022 writeMovedList (CodeQL 6938): with a folder it writes moved-<stamp>.txt there, exclusively (a second write of the same name is refused, never overwritten), 0600; with NO folder it makes a private mkdtemp directory, never a fixed name in the temp dir', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wml-'));
  try {
    const dir = path.join(base, 'q', 'deep');
    const f = writeMovedList(dir, ['a\tb', 'c\td'], 'S1');
    assert.equal(f, path.join(dir, 'moved-S1.txt')); assert.equal(fs.readFileSync(f, 'utf8'), 'a\tb\nc\td\n');
    if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    assert.throws(() => writeMovedList(dir, ['x'], 'S1'), (e) => e.code === 'EEXIST', 'an existing file is never overwritten');
    assert.equal(fs.readFileSync(f, 'utf8'), 'a\tb\nc\td\n');
    const g = writeMovedList(null, ['z'], 'S2', fs, base);
    assert.match(path.relative(base, g), /^aitriad-ff-moved-[A-Za-z0-9]{6}[/\\]moved-S2\.txt$/);
    const h = writeMovedList(null, ['z'], 'S2', fs, base);
    assert.notEqual(path.dirname(g), path.dirname(h), 'every call gets its own private directory');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('t/2022 writeMovedList passes the private modes to the file system (0700 directories, 0600 file, exclusive create), whatever the platform enforces', () => {
  const calls = [];
  const spy = { mkdtempSync: (p) => { calls.push(['mkdtemp', p]); return p + 'ABC123'; }, mkdirSync: (d, o) => calls.push(['mkdir', d, o]), writeFileSync: (f, t, o) => calls.push(['write', f, t, o]) };
  writeMovedList(null, ['a', 'b'], 'S', spy, '/tmp');
  assert.deepEqual(calls.map((c) => c[0]), ['mkdtemp', 'mkdir', 'write']);
  assert.deepEqual(calls[1][2], { recursive: true, mode: 0o700 });
  assert.deepEqual(calls[2][3], { flag: 'wx', mode: 0o600 });
  assert.equal(calls[2][2], 'a\nb\n');
});

// ---- Security p/131#342: the heal WARN quotes ONLY allowlisted fields of the guard-log line ----
const SECRET_LINE = '2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=refs/heads/main\tos_user=jsnov\tparent=git.exe\tparent_cmd=git pull --password hunter2\textra_unknown=zzz-secret';

test('Security p/131#342: lastRefusalLine keeps only time, collaborator, pid, class and ref: os_user, parent, parent_cmd and ANY unknown field are dropped (allowlist, not a denylist)', () => {
  const now = Date.parse('2026-12-11T20:30:00Z');
  const q = lastRefusalLine(SECRET_LINE, now);
  assert.equal(q, '2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=refs/heads/main');
  for (const bad of ['hunter2', 'parent_cmd', 'os_user', 'parent=', 'extra_unknown', 'zzz-secret', 'password']) assert.ok(!q.includes(bad), bad);
  // a line with only the old fields is quoted unchanged
  const old = '2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=HEAD';
  assert.equal(lastRefusalLine(old, now), old);
  // an allowlisted field with an odd value is masked, never quoted raw; a repeated field keeps the first
  const odd = lastRefusalLine('2026-12-11T20:20:00Z\tcollaborator=a b;rm -rf\tpid=2\tclass=ref-update\tref=x\tref=y', now);
  assert.equal(odd, '2026-12-11T20:20:00Z\tcollaborator=?\tpid=2\tclass=ref-update\tref=x');
  // an unparsable matching line is NEVER quoted raw
  for (const raw of ['garbage\tclass=ref-update\tparent_cmd=git pull --password hunter2', '\tclass=ref-update\tparent_cmd=secret', '2026-13-45\tclass=ref-update\tparent_cmd=secret']) {
    const r = lastRefusalLine(raw, now); assert.equal(r, 'a refusal line could not be parsed', raw); assert.ok(!/secret|hunter2|parent_cmd/.test(r));
  }
});

test('Security p/131#342: through the whole heal run, neither the console WARN, the posted ticket comment nor any chat body ever contains the dropped fields', async () => {
  const w = healWorld(); const app = fakeApp();
  const { out, logs } = await go(w, app, { depsExtra: { lastRefusal: async (nowMs) => lastRefusalLine(SECRET_LINE, Date.parse('2026-12-11T20:30:00Z') + 0 * nowMs) } });
  assert.equal(out.exit, 0, JSON.stringify(out));
  const everything = [...logs, ...app.calls.map((c) => JSON.stringify(c.input))].join('\n');
  for (const bad of ['hunter2', 'parent_cmd', 'os_user', 'extra_unknown', 'zzz-secret']) assert.ok(!everything.includes(bad), `${bad} leaked`);
  assert.match(app.calls.find((c) => c.appName === 'tickets').input.body, /the guard log's last ref-update refusal: 2026-12-11T20:20:00Z\tcollaborator=unknown\tpid=2\tclass=ref-update\tref=refs\/heads\/main/);
  assert.ok(logs.some((l) => /^WARN: .*class=ref-update\tref=refs\/heads\/main$/.test(l)), 'the console WARN carries the sanitized line');
});

// ---- Quality p/233#1130: 'equal' is equal AS GIT SEES IT, proven with a real repository under core.autocrlf=true ----
function crlfRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ffeol-'));
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=true', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const origin = path.join(base, 'origin.git'); const seed = path.join(base, 'seed'); const clone = path.join(base, 'clone');
  fs.mkdirSync(origin); execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(seed); g(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, '.gitattributes'), '* text=auto\n'); fs.writeFileSync(path.join(seed, 'f.txt'), 'a\nb\n');
  g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'one'); g(seed, 'remote', 'add', 'origin', origin); g(seed, 'push', '-q', 'origin', 'main');
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=true', origin, clone]);
  fs.writeFileSync(path.join(seed, 'f.txt'), 'a\nb\nc\n'); g(seed, 'commit', '-q', '-am', 'two'); g(seed, 'push', '-q', 'origin', 'main');
  g(clone, 'fetch', '-q', 'origin');
  // the refused-pull state: index and worktree moved to origin/main's tree, HEAD left behind (the eol filter writes CRLF into the worktree)
  g(clone, 'read-tree', '-u', '--reset', 'origin/main');
  return { base, clone, g };
}
const realFacts = (clone) => collectFacts(clone, { git: makeGit(clone), fsx: realFsx() });

test('Quality p/233#1130 (REAL git, core.autocrlf=true, * text=auto): a CRLF-only difference between worktree and index is EQUAL as git sees it, so the heal state holds: LF in the index == the target exactly, CRLF in the worktree', () => {
  const r = crlfRepo();
  try {
    const onDisk = fs.readFileSync(path.join(r.clone, 'f.txt'));
    assert.ok(onDisk.includes(Buffer.from('\r\n')), 'the worktree really holds CRLF while the index holds LF');
    const f = realFacts(r.clone);
    assert.equal(f.error, undefined, f.error); assert.deepEqual(f.trackedMods.length > 0, true, 'git status shows the staged difference from HEAD');
    assert.equal(f.healable, true); assert.deepEqual(f.differing, []);
    assert.equal(safeCaseVerdict(f).heal, true);
  } finally { fs.rmSync(r.base, { recursive: true, force: true }); }
});

test('Quality p/233#1130 (REAL git): a ONE-CHARACTER content difference refuses, in the worktree (unstaged) and in the index, and names the file', () => {
  const r = crlfRepo();
  try {
    fs.writeFileSync(path.join(r.clone, 'f.txt'), 'a\r\nb\r\nX\r\n');   // same length and line endings as the target, one character different
    const wt = realFacts(r.clone);
    assert.equal(wt.healable, false); assert.deepEqual(wt.differing, ['f.txt']);
    const v = safeCaseVerdict(wt); assert.equal(v.safe, false); assert.ok(v.reasons.includes('differs-from-target: f.txt'));
    r.g(r.clone, 'add', 'f.txt');   // now the INDEX differs from the target (exact comparison), worktree == index
    const ix = realFacts(r.clone);
    assert.equal(ix.healable, false); assert.deepEqual(ix.differing, ['f.txt']); assert.equal(safeCaseVerdict(ix).heal, false);
  } finally { fs.rmSync(r.base, { recursive: true, force: true }); }
});

test('Quality p/233#1130 (REAL git): the INDEX must equal the target EXACTLY: an index blob that differs from the target only by CRLF is NOT equal (no eol filter on that comparison), so it refuses', () => {
  const r = crlfRepo();
  try {
    const crlf = execFileSync('git', ['hash-object', '-w', '--no-filters', '--stdin'], { cwd: r.clone, input: 'a\r\nb\r\nc\r\n', encoding: 'utf8' }).trim();
    r.g(r.clone, 'update-index', '--cacheinfo', `100644,${crlf},f.txt`);   // the index now holds CRLF bytes where the target holds LF
    fs.writeFileSync(path.join(r.clone, 'f.txt'), 'a\r\nb\r\nc\r\n');       // and the worktree matches the index
    const f = realFacts(r.clone);
    assert.equal(f.healable, false, 'worktree == index, but index != target exactly'); assert.deepEqual(f.differing, ['f.txt']);
    assert.equal(safeCaseVerdict(f).heal, false);
  } finally { fs.rmSync(r.base, { recursive: true, force: true }); }
});

// ---- Quality p/119#319 must-pins (t/2047) ----
test('Quality #319 (1) REAL git, core.autocrlf=true: a WHITESPACE-ONLY content change (a space, a tab, trailing whitespace) in the worktree REFUSES the heal, while a CRLF-only difference heals', () => {
  for (const [name, content] of [['a space added to one line', 'a \r\nb\r\nc\r\n'], ['a tab added to one line', 'a\t\r\nb\r\nc\r\n'], ['a space inside a line', 'a\r\nb c\r\nc\r\n'], ['trailing blank spaces', 'a\r\nb\r\nc  \r\n']]) {
    const r = crlfRepo();
    try {
      const f0 = realFacts(r.clone); assert.equal(f0.healable, true, 'the unmodified CRLF state heals (control)');
      fs.writeFileSync(path.join(r.clone, 'f.txt'), content);
      const f = realFacts(r.clone);
      assert.equal(f.healable, false, name); assert.deepEqual(f.differing, ['f.txt'], name);
      assert.equal(safeCaseVerdict(f).heal, false, name);
    } finally { fs.rmSync(r.base, { recursive: true, force: true }); }
  }
});

test('Quality #319 (2) the quoted time field must be strictly ISO: a first field Date.parse accepts but is not YYYY-MM-DDTHH:MM:SS(.fff)Z returns the FIXED unparsable text, never the line', () => {
  const now = Date.parse('2026-12-11T20:30:00Z');
  for (const first of ['Dec 11 2026 10:00 evil', 'Fri, 11 Dec 2026 20:20:00 GMT', '2026-12-11 20:20:00Z', '2026-12-11T20:20:00+00:00', '2026-12-11T20:20:00', '12/11/2026 20:20 UTC', '2026-12-11T20:20:00Zextra']) {
    const line = `${first}\tcollaborator=unknown\tclass=ref-update\tparent_cmd=git pull --password hunter2`;
    const r = lastRefusalLine(line, now);
    assert.equal(r, 'a refusal line could not be parsed', first); assert.ok(!/hunter2|evil|parent_cmd/.test(String(r)), first);
  }
  assert.equal(lastRefusalLine('2026-12-11T20:20:00.123Z\tclass=ref-update\tref=HEAD', now), '2026-12-11T20:20:00.123Z\tclass=ref-update\tref=HEAD', 'a fractional-second ISO time is fine');
});

test('Quality #319 (3) a line with TWO class fields (class=other then class=ref-update) is the fixed unparsable text, not the raw line; a repeated ref keeps the first', () => {
  const now = Date.parse('2026-12-11T20:30:00Z');
  assert.equal(lastRefusalLine('2026-12-11T20:20:00Z\tcollaborator=x\tclass=other\tclass=ref-update\tparent_cmd=secret', now), 'a refusal line could not be parsed');
  assert.equal(lastRefusalLine('2026-12-11T20:20:00Z\tclass=ref-update\tclass=other\tparent_cmd=secret', now), '2026-12-11T20:20:00Z\tclass=ref-update', 'the FIRST class decides and is the one quoted');
});

test('Quality #319 (4) the verdict heal flag is FALSE whenever another reason refuses (a lock, ahead > 0, not an ancestor), even in the otherwise healable state', () => {
  const base = { branch: 'main', ahead: 0, behind: 3, trackedMods: ['M  a'], locks: [], collisions: [], identical: [], ffable: true, healable: true, differing: [] };
  assert.deepEqual(safeCaseVerdict(base), { safe: true, reasons: [], quarantine: [], heal: true });
  for (const over of [{ locks: ['.git/index.lock'] }, { ahead: 2 }, { ffable: false }, { branch: 'x' }, { behind: 0 }]) {
    const v = safeCaseVerdict({ ...base, ...over }); assert.equal(v.safe, false, JSON.stringify(over)); assert.equal(v.heal, false, JSON.stringify(over));
  }
});

test('Quality #319 should-pin: a 121-character allowlisted value becomes ?, a 120-character one is kept, and a "class=ref-update" inside another field\'s value does not select a line', () => {
  const now = Date.parse('2026-12-11T20:30:00Z');
  const long = lastRefusalLine(`2026-12-11T20:20:00Z\tcollaborator=${'a'.repeat(121)}\tclass=ref-update`, now);
  assert.equal(long, '2026-12-11T20:20:00Z\tcollaborator=?\tclass=ref-update');
  assert.equal(lastRefusalLine(`2026-12-11T20:20:00Z\tcollaborator=${'a'.repeat(120)}\tclass=ref-update`, now), `2026-12-11T20:20:00Z\tcollaborator=${'a'.repeat(120)}\tclass=ref-update`);
  assert.equal(lastRefusalLine('2026-12-11T20:20:00Z\tclass=pull\tparent_cmd=git class=ref-update', now), null, 'no tab before the inner class=ref-update');
  assert.equal(lastRefusalLine('2026-12-11T20:20:00Z\tclass=pull\tparent_cmd=x\tclass=ref-updated', now), null, 'class=ref-updated is not class=ref-update');
});

// ---- t/2147: a notice is not a hold; one ff run at a time ----
test('t/2147 findHolds: a NOTICE sent by a recipient is not a hold, whoever sent it; a real later standalone stop word still is (t/2457)', () => {
  const p = (id, body, ref = 'p/1#2') => ({ ref, sender: { id }, body });
  const notice = `${NOTICE_TEXT} Shared checkout a4b0cfefa → origin/main 62f852fef (43 behind).`;
  assert.equal(findHolds([p(TL, notice)], [TL]).length, 0, 'a recipient announcing its own ff');
  assert.equal(findHolds([p(TL, `  ${notice}`)], [TL]).length, 0, 'leading whitespace');
  assert.equal(findHolds([p(TL, 'devops fast-forwarding the shared checkout in 10 min; reply hold to stop.')], [TL]).length, 0, 'another wording of the same notice, any case');
  assert.equal(findHolds([p(TL, notice), p(TL, 'hold: mid-commit', 'p/1#9')], [TL]).map((x) => x.ref).join(), 'p/1#9', 'the real standalone stop word after the notice still holds');
  assert.equal(findHolds([p(TL, 'Re: DevOps fast-forwarding the shared checkout: hold please')], [TL]).length, 0, 'a reply that merely contains a stop word is a clearance (t/2457 fail-open)');
  assert.equal(findHolds([p(TL, 'hold')], [TL]).length, 1);
});

test('t/2147 run: the 12-13 case: a recipient ALSO announced its own ff during our 5 minutes; that notice is not a hold and the ff goes ahead; a real hold beside it still stops it', async () => {
  const w = world({ others: ['engineering/tech-lead/decisions/d.md'], files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 1000 } } });
  const ownNotice = { ref: 'p/233#1353', sender: { id: TL }, body: `${NOTICE_TEXT} Shared checkout a4b0cfefa → origin/main 62f852fef (43 behind).` };
  const app = fakeApp({ owners: { 'engineering/tech-lead/decisions': TL }, replies: { [TL]: [ownNotice] } });
  const { out } = await go(w, app);
  assert.equal(out.exit, 0, JSON.stringify(out)); assert.equal(out.action, 'fast-forwarded'); assert.equal(merged(w), true);
  const w2 = world({ others: ['engineering/tech-lead/decisions/d.md'], files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 1000 } } });
  const app2 = fakeApp({ owners: { 'engineering/tech-lead/decisions': TL }, replies: { [TL]: [ownNotice, { ref: 'p/233#1400', sender: { id: TL }, body: 'hold' }] } });
  const r2 = await go(w2, app2);
  assert.equal(r2.out.action, 'held'); assert.deepEqual(r2.out.holds, ['p/233#1400']); assert.equal(merged(w2), false);
});

function lockDir() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 't2147-')); return { d, file: path.join(d, 'sub', 'shared-checkout-ff.lock'), done: () => fs.rmSync(d, { recursive: true, force: true }) }; }

test('t/2147 acquireFfLock: the first run takes it (owner pid + time); a second refuses while the owner is alive and the lock is young; release removes only OUR lock', () => {
  const L = lockDir();
  try {
    const t0 = Date.now();
    assert.deepEqual(acquireFfLock(L.file, { now: () => t0, pid: 111, isAlive: () => true }), { ok: true });
    assert.deepEqual(JSON.parse(fs.readFileSync(L.file, 'utf8')), { pid: 111, at: new Date(t0).toISOString() });
    const second = acquireFfLock(L.file, { now: () => t0 + 60000, pid: 222, isAlive: () => true });
    assert.equal(second.ok, false); assert.equal(second.owner.pid, 111);
    releaseFfLock(L.file, { pid: 222 });
    assert.ok(fs.existsSync(L.file), 'a run that does not own it never removes it');
    releaseFfLock(L.file, { pid: 111 });
    assert.equal(fs.existsSync(L.file), false);
    releaseFfLock(L.file, { pid: 111 });   // already gone: no error
  } finally { L.done(); }
});

test('t/2147 acquireFfLock: a lock whose owner is not running, or that is older than 15 minutes, is stale: taken over with a WARN; a corrupt young lock still refuses', () => {
  const L = lockDir();
  try {
    const warns = [];
    const warn = (m) => warns.push(m);
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'x' }));
    assert.deepEqual(acquireFfLock(L.file, { pid: 222, isAlive: () => false, warn }), { ok: true });
    assert.match(warns[0], /stale ff lock \(owner pid 111 is not running\)/);
    assert.equal(JSON.parse(fs.readFileSync(L.file, 'utf8')).pid, 222);
    const old = Date.now() + FF_LOCK_TTL_MS + 1000;
    assert.deepEqual(acquireFfLock(L.file, { now: () => old, pid: 333, isAlive: () => true, warn }), { ok: true });
    assert.match(warns[1], /15 min old, ttl 15 min|\d+ min old, ttl 15 min/);
    assert.equal(FF_LOCK_TTL_MS, 15 * 60 * 1000);
    fs.writeFileSync(L.file, 'not json');
    assert.equal(acquireFfLock(L.file, { pid: 444, isAlive: () => true, warn }).ok, false, 'a corrupt but young lock is not taken: fail closed');
    assert.equal(warns.length, 2);
  } finally { L.done(); }
});

test('t/2147 run: a SECOND overlapping run is refused with "another ff run is waiting": no notice, no merge, exit 3 busy; the first run finishes and frees the lock; a stop frees it too; a dry run takes none', async () => {
  const L = lockDir();
  try {
    const lock = { file: L.file, pid: 111, isAlive: () => true, now: () => Date.now() };
    let secondOut = null; let secondApp = null; let secondWorld = null;
    const w1 = world();
    const app1 = fakeApp();
    const first = await go(w1, app1, { depsExtra: { lock }, duringWait: async () => {
      secondWorld = world(); secondApp = fakeApp();
      secondOut = (await go(secondWorld, secondApp, { depsExtra: { lock: { ...lock, pid: 222 } } })).out;
    } });
    assert.equal(first.out.action, 'fast-forwarded');
    assert.equal(secondOut.exit, 3); assert.equal(secondOut.action, 'busy'); assert.equal(secondOut.owner.pid, 111);
    assert.equal(sends(secondApp).length, 0, 'the second run sent no notice');
    assert.equal(merged(secondWorld), false);
    assert.equal(fs.existsSync(L.file), false, 'the first run freed the lock');
    // a stopped run (here: a hold) frees it too
    const w3 = world({ others: ['engineering/tech-lead/decisions/d.md'], files: { 'engineering/tech-lead/decisions/d.md': { mtimeMs: NOW - 1000 } } });
    const held = await go(w3, fakeApp({ owners: { 'engineering/tech-lead/decisions': TL }, replies: { [TL]: [{ ref: 'p/9#600', sender: { id: TL }, body: 'hold' }] } }), { depsExtra: { lock } });
    assert.equal(held.out.action, 'held'); assert.equal(fs.existsSync(L.file), false);
    // a dry run neither takes nor needs the lock (a FRESH lock file: nothing about it is checked before it is written)
    const L2 = lockDir();
    try {
      fs.mkdirSync(path.dirname(L2.file), { recursive: true }); fs.writeFileSync(L2.file, JSON.stringify({ pid: 999, at: new Date().toISOString() }));
      const dry = await go(world(), fakeApp(), { depsExtra: { lock: { ...lock, file: L2.file } }, dryRun: true });
      assert.equal(dry.out.action, 'dry-run');
      assert.equal(JSON.parse(fs.readFileSync(L2.file, 'utf8')).pid, 999, 'the dry run left the other run\'s lock alone');
    } finally { L2.done(); }
  } finally { L.done(); }
});

// ---- Security p/131#420 on #7169: the five changes ----
test('p/131#420 (1) findHolds (containment superseded by t/2457, TL p/9#2110): a body that merely CONTAINS a stop word is a clearance; only a standalone stop word halts, whoever sent it', () => {
  const p = (body, ref = 'p/1#2') => ({ ref, sender: { id: TL }, body });
  const notice = `${NOTICE_TEXT} Shared checkout a4b0cfefa → origin/main 62f852fef (43 behind).`;
  // t/2457 replaced the p/131#420 fail-closed containment with the strict stop-word rule:
  // these chatty bodies are clearances now, by the TL's ruling (p/9#2110).
  assert.equal(findHolds([p(notice + ' hold, I am mid-edit')], [TL]).length, 0, 'the notice text then "hold" in ONE body is not a standalone stop word');
  assert.equal(findHolds([p('HOLD. ' + notice)], [TL]).length, 0, 'a stop word inside a longer body is not standalone');
  assert.equal(findHolds([p(notice + ' Please hold off until 5.')], [TL]).length, 0, 'hold used in a sentence after the notice');
  // a standalone stop word is still a hold, whoever sent it
  assert.equal(findHolds([p('hold')], [TL]).length, 1);
  assert.equal(findHolds([p('STOP')], [TL]).length, 1);
  assert.equal(findHolds([p(notice)], [TL]).length, 0, 'the plain notice');
  assert.equal(findHolds([p('DevOps fast-forwarding the shared checkout in 10 min (t/557); reply hold to stop. Shared checkout a1 → origin/main b2 (3 behind).')], [TL]).length, 0, 'the same notice with "in 10 min"');
  assert.equal(findHolds([p('devops FAST-FORWARDING the shared checkout in 7 min; REPLY HOLD TO STOP.')], [TL]).length, 0, 'any case');
  assert.equal(isNotice(notice), true); assert.equal(isNotice(notice + ' hold'), false); assert.equal(isNotice('hold'), false); assert.equal(isNotice(undefined), false);
});

test('p/131#420 (2) ffLockFile: the lock lives under %LOCALAPPDATA%\\aitriad ONLY; no temp-directory fallback: with LOCALAPPDATA unset or relative it throws Goal / Problem / Location / Next Steps', () => {
  const base = path.resolve('/localapp');
  assert.equal(ffLockFile({ LOCALAPPDATA: base }), path.join(base, 'aitriad', 'shared-checkout-ff.lock'));
  for (const env of [{}, { LOCALAPPDATA: '' }, { LOCALAPPDATA: 'relative/dir' }, { TMP: '/tmp', TEMP: '/tmp' }]) {
    assert.throws(() => ffLockFile(env), (e) => /^Goal:.*\nProblem: LOCALAPPDATA is not set/.test(e.message) && /\nLocation: ffLockFile/.test(e.message) && /\nNext Steps:/.test(e.message) && !/tmp/i.test(e.message.replace(/shared C:\/tmp|temp directory/g, '')), JSON.stringify(env));
  }
  assert.ok(!ffLockFile({ LOCALAPPDATA: base, TMP: '/tmp' }).startsWith(path.resolve('/tmp')));
});

test('p/131#420 (3) acquireFfLock: a lock with a NEGATIVE age (its time is in the future: the clock moved back) is STALE and taken over with a WARN, even when its owner is alive; a young live one still refuses', () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'x' }));
    const future = new Date(Date.now() + 3 * 3600 * 1000);
    fs.utimesSync(L.file, future, future);
    const warns = [];
    assert.deepEqual(acquireFfLock(L.file, { pid: 222, isAlive: () => true, warn: (m) => warns.push(m) }), { ok: true });
    assert.match(warns[0], /its time is in the future \(the clock moved\)/);
    assert.equal(JSON.parse(fs.readFileSync(L.file, 'utf8')).pid, 222);
    assert.equal(acquireFfLock(L.file, { pid: 333, isAlive: () => true, warn: (m) => warns.push(m) }).ok, false, 'a young live lock still refuses');
    assert.equal(warns.length, 1);
    // a lock a FRACTION of a second 'in the future' is the same clock read a moment apart (file times are finer than Date.now()): still young
    assert.equal(FF_CLOCK_SKEW_MS, 2000);
    const soon = new Date(Date.now() + 500);
    fs.utimesSync(L.file, soon, soon);
    assert.equal(acquireFfLock(L.file, { pid: 444, isAlive: () => true, warn: (m) => warns.push(m) }).ok, false, '0.5 s ahead is still young');
    assert.equal(warns.length, 1);
    const edge = new Date(Date.now() + FF_CLOCK_SKEW_MS + 1500);
    fs.utimesSync(L.file, edge, edge);
    assert.deepEqual(acquireFfLock(L.file, { pid: 555, isAlive: () => true, warn: (m) => warns.push(m) }), { ok: true }, 'beyond the skew it is stale');
  } finally { L.done(); }
});

test('p/131#420 (4) acquireFfLock takeover: the lock is re-read just before the unlink; one REPLACED by a live run between the judgement and the unlink is NOT removed, and the caller refuses', () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'stale' }));
    let replaced = false;
    const fsApi = { ...fs, statSync: (p, ...rest) => { const s = fs.statSync(p, ...rest); if (!replaced) { replaced = true; fs.writeFileSync(L.file, JSON.stringify({ pid: 222, at: new Date().toISOString() })); } return s; } };
    const warns = [];
    const r = acquireFfLock(L.file, { fsApi, pid: 333, isAlive: (p) => p !== 111, warn: (m) => warns.push(m) });
    assert.equal(r.ok, false); assert.equal(r.owner?.pid, 222, 'the live run that replaced it is the owner');
    assert.equal(JSON.parse(fs.readFileSync(L.file, 'utf8')).pid, 222, 'its lock was NOT unlinked');
    assert.deepEqual(warns, [], 'no takeover was announced: none happened');
    // and when nothing replaces it, the same stale lock is taken over
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'stale' }));
    assert.deepEqual(acquireFfLock(L.file, { pid: 333, isAlive: (p) => p !== 111, warn: (m) => warns.push(m) }), { ok: true });
    assert.equal(warns.length, 1);
  } finally { L.done(); }
});

test('p/131#420 (4)+(6) acquireFfLock: a lock replaced by ANOTHER stale one between the judgement and the unlink is re-judged and then taken over: the run ends holding ITS OWN lock (it needs a third pass to write it)', () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'stale-1' }));
    let replaced = false;
    const fsApi = { ...fs, statSync: (p, ...rest) => { const s = fs.statSync(p, ...rest); if (!replaced) { replaced = true; fs.writeFileSync(L.file, JSON.stringify({ pid: 112, at: 'stale-2' })); } return s; } };
    const warns = [];
    const r = acquireFfLock(L.file, { fsApi, pid: 333, isAlive: (p) => p !== 111 && p !== 112, warn: (m) => warns.push(m) });
    assert.deepEqual(r, { ok: true });
    assert.equal(JSON.parse(fs.readFileSync(L.file, 'utf8')).pid, 333, 'our lock is in place');
    assert.equal(warns.length, 1); assert.match(warns[0], /owner pid 112 is not running/, 'the takeover names the lock actually removed');
  } finally { L.done(); }
});

test('p/131#420 (5) run: a notice that would let a second run take over a LIVE lock (notice + merge allowance not under the ttl) is REFUSED, nothing sent; a shorter one runs', async () => {
  assert.equal(FF_MERGE_ALLOWANCE_MS, 5 * 60 * 1000);
  const L = lockDir();
  try {
    const lock = { file: L.file, pid: 111, isAlive: () => true, now: () => Date.now() };
    const w = world(); const app = fakeApp();
    const long = await go(w, app, { noticeMinutes: 10, depsExtra: { lock } });
    assert.equal(long.out.exit, 2); assert.equal(long.out.action, 'refused'); assert.deepEqual(long.out.reasons, ['notice-longer-than-lock-ttl']);
    assert.equal(sends(app).length, 0, 'nothing was sent'); assert.equal(merged(w), false); assert.equal(fs.existsSync(L.file), false, 'no lock was taken');
    assert.match(long.logs.join('\n'), /REFUSED: a 10-minute notice plus 5 minutes .* under the lock's 15-minute expiry, so a second run could take over .* under 10 minutes./);
    const ok = await go(world(), fakeApp(), { noticeMinutes: 9, depsExtra: { lock } });
    assert.equal(ok.out.action, 'fast-forwarded'); assert.deepEqual(ok.sleeps, [9 * 60 * 1000]);
    // a longer ttl allows a longer notice
    const longer = await go(world(), fakeApp(), { noticeMinutes: 20, depsExtra: { lock: { ...lock, ttlMs: 30 * 60 * 1000 } } });
    assert.equal(longer.out.action, 'fast-forwarded');
    // a dry run takes no lock, so no ttl rule applies to it
    const dry = await go(world(), fakeApp(), { noticeMinutes: 60, dryRun: true, depsExtra: { lock } });
    assert.equal(dry.out.action, 'dry-run');
  } finally { L.done(); }
});

// ---- Quality p/119#398 on #7169 ----
test('Quality (1): a lock that cannot be WRITTEN for any reason but "it exists" (EACCES, ENOSPC, EROFS) THROWS: a lock that cannot be taken is no reason to run', () => {
  const L = lockDir();
  try {
    for (const code of ['EACCES', 'ENOSPC', 'EROFS', 'EPERM']) {
      const fsApi = { ...fs, writeFileSync: () => { const e = new Error(code + ': cannot write'); e.code = code; throw e; } };
      assert.throws(() => acquireFfLock(L.file, { fsApi, pid: 1, isAlive: () => true }), (e) => e.code === code, code);
    }
    // and the run itself does not go ahead: no notice, no merge
    const w = world(); const app = fakeApp();
    const lock = { file: L.file, pid: 1, isAlive: () => true, now: () => Date.now(), fsApi: { ...fs, writeFileSync: () => { const e = new Error('EACCES: nope'); e.code = 'EACCES'; throw e; } } };
    assert.throws(() => acquireFfLock(lock.file, lock), /EACCES/);
  } finally { L.done(); }
});

test('Quality (2): a YOUNG lock whose owner cannot be read as a live-or-dead pid ({} with no pid, empty, half-written, a string pid) is BUSY, never "dead": nobody takes it over; once it is past the ttl or far in the future it is stale', () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    for (const body of ['{}', '', '{"pid":', '{"pid":"12"}', '{"pid":null,"at":"x"}', '[]', 'null', 'garbage']) {
      fs.writeFileSync(L.file, body);
      const warns = [];
      const r = acquireFfLock(L.file, { pid: 222, isAlive: () => false, warn: (m) => warns.push(m) });
      assert.equal(r.ok, false, JSON.stringify(body) + ': young + unreadable owner = busy (isAlive is never even asked about a pid that is not there)');
      assert.deepEqual(warns, [], JSON.stringify(body)); assert.equal(fs.readFileSync(L.file, 'utf8'), body, 'left untouched');
    }
    // the same bodies are stale when OLD (past the ttl) ...
    fs.writeFileSync(L.file, '{}');
    assert.deepEqual(acquireFfLock(L.file, { pid: 333, isAlive: () => true, now: () => Date.now() + FF_LOCK_TTL_MS + 1000, warn: () => {} }), { ok: true });
    // ... and when dated far in the FUTURE (Security (3): the clock moved), young-looking or not
    fs.unlinkSync(L.file); fs.writeFileSync(L.file, '');
    const future = new Date(Date.now() + 3 * 3600 * 1000);
    fs.utimesSync(L.file, future, future);
    const warns = [];
    assert.deepEqual(acquireFfLock(L.file, { pid: 444, isAlive: () => true, warn: (m) => warns.push(m) }), { ok: true });
    assert.match(warns[0], /its time is in the future/);
  } finally { L.done(); }
});

test('Quality (3): a lock whose age is EXACTLY the ttl is stale (the boundary: age < ttl is young, age == ttl is not); one millisecond younger is busy', () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'x' }));
    const mtime = fs.statSync(L.file).mtimeMs;
    const young = acquireFfLock(L.file, { pid: 222, isAlive: () => true, ttlMs: 60000, now: () => mtime + 60000 - 1, warn: () => {} });
    assert.equal(young.ok, false, 'ttl - 1 ms: busy');
    const warns = [];
    assert.deepEqual(acquireFfLock(L.file, { pid: 222, isAlive: () => true, ttlMs: 60000, now: () => mtime + 60000, warn: (m) => warns.push(m) }), { ok: true }, 'age == ttl: stale');
    assert.match(warns[0], /1 min old, ttl 1 min/);
  } finally { L.done(); }
});

test('Quality (4): the busy line says another run is waiting, names the owner pid (or ? when it cannot be read) and its age in SECONDS', async () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 4242, at: 'x' }));
    const m = fs.statSync(L.file).mtimeMs;
    const lock = { file: L.file, pid: 1, isAlive: () => true, now: () => m + 90 * 1000 };
    const busy = await go(world(), fakeApp(), { depsExtra: { lock } });
    assert.equal(busy.out.action, 'busy');
    assert.ok(busy.logs.some((l) => l === `another ff run is waiting (lock ${L.file}, owner pid 4242, 90 s old); this run sent no notice and moved nothing`), busy.logs.join('\n'));
    const L2 = lockDir();   // a fresh lock path: nothing about it is checked before it is written (CodeQL js/file-system-race)
    try {
      fs.mkdirSync(path.dirname(L2.file), { recursive: true });
      fs.writeFileSync(L2.file, '{}');
      const m2 = fs.statSync(L2.file).mtimeMs;
      const unreadable = await go(world(), fakeApp(), { depsExtra: { lock: { ...lock, file: L2.file, now: () => m2 + 5000 } } });
      assert.equal(unreadable.out.action, 'busy'); assert.deepEqual(unreadable.out.owner, {}, 'the parsed body is reported as read');
      assert.ok(unreadable.logs.some((l) => /owner pid \?, 5 s old/.test(l)), unreadable.logs.join('\n'));
    } finally { L2.done(); }
  } finally { L.done(); }
});

// ---- Quality p/119#401 on #7169: the REAL CLI wiring (main's lockFile = ffLockFile() and deps.lock), by spawning the script ----
const FF_SCRIPT = fileURLToPath(new URL('./shared-checkout-ff.mjs', import.meta.url));
function spawnFf(args, env) {
  const r = spawnSync(process.execPath, [FF_SCRIPT, ...args], { encoding: 'utf8', env, timeout: 60000 });
  return { status: r.status, out: String(r.stdout ?? '') + String(r.stderr ?? '') };
}
const cleanEnv = () => { const e = { ...process.env }; delete e.LOCALAPPDATA; return e; };

test('Quality p/119#401 (1): the CLI SPAWNED with LOCALAPPDATA holding a YOUNG lock says another run is waiting and exits 3, before any git or chat call (the repo path does not even exist)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 't2147-cli-'));
  try {
    const lockFile = path.join(base, 'aitriad', 'shared-checkout-ff.lock');
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const r = spawnFf(['--repo', path.join(base, 'no-such-repo'), '--sender', 'S', '--lead', 'L', '--notice-minutes', '1'], { ...process.env, LOCALAPPDATA: base });
    assert.equal(r.status, 3, r.out);
    assert.match(r.out, /another ff run is waiting \(lock .*shared-checkout-ff\.lock, owner pid \d+, \d+ s old\); this run sent no notice and moved nothing/);
    assert.match(r.out, /"action":"busy"/);
    assert.doesNotMatch(r.out, /could not ping|ERROR|not-safe|"action":"error"/i, 'no git or chat step was reached');
    assert.equal(JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid, process.pid, 'the other run\'s lock is untouched');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('Quality p/119#401 (2): the CLI SPAWNED with LOCALAPPDATA unset: a real run exits 1 naming LOCALAPPDATA; a --dry-run needs no lock and never mentions it', () => {
  const real = spawnFf(['--repo', path.join(os.tmpdir(), 't2147-no-such-repo'), '--sender', 'S', '--lead', 'L'], cleanEnv());
  assert.equal(real.status, 1, real.out);
  assert.match(real.out, /"action":"error"/); assert.match(real.out, /LOCALAPPDATA/);
  const dry = spawnFf(['--repo', path.join(os.tmpdir(), 't2147-no-such-repo'), '--sender', 'S', '--lead', 'L', '--dry-run'], cleanEnv());
  assert.doesNotMatch(dry.out, /LOCALAPPDATA/, dry.out);
  assert.doesNotMatch(dry.out, /another ff run is waiting/);
});

test('Quality p/119#401 (3): the clock-skew edge: a lock dated exactly FF_CLOCK_SKEW_MS in the future is still young (busy); one millisecond further is stale', () => {
  const L = lockDir();
  try {
    fs.mkdirSync(path.dirname(L.file), { recursive: true });
    fs.writeFileSync(L.file, JSON.stringify({ pid: 111, at: 'x' }));
    const m = fs.statSync(L.file).mtimeMs;
    const edge = acquireFfLock(L.file, { pid: 222, isAlive: () => true, now: () => m - FF_CLOCK_SKEW_MS, warn: () => {} });
    assert.equal(edge.ok, false, 'age == -skew: young');
    const warns = [];
    assert.deepEqual(acquireFfLock(L.file, { pid: 222, isAlive: () => true, now: () => m - FF_CLOCK_SKEW_MS - 1, warn: (w) => warns.push(w) }), { ok: true }, 'age == -skew - 1: stale');
    assert.match(warns[0], /its time is in the future/);
  } finally { L.done(); }
});

// ---- t/3001 (TL ruling t/3001#2): the repair may finish at an EARLIER landed commit; REAL git in a temporary repository ----
// seed: one -> two -> three on origin/main. The clone is at 'one' with its index and tree at 'two' (a pull the hook refused, then main moved on).
function laggingRepo({ moveOn = true, mid = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ff3001-'));
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const origin = path.join(base, 'origin.git'); const seed = path.join(base, 'seed'); const clone = path.join(base, 'clone');
  fs.mkdirSync(origin); execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  fs.mkdirSync(seed); g(seed, 'init', '-q', '-b', 'main'); g(seed, 'remote', 'add', 'origin', origin);
  const commit = (files, msg) => {
    for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(seed, f), c);
    g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', msg); g(seed, 'push', '-q', 'origin', 'main');
    return g(seed, 'rev-parse', 'HEAD').trim();
  };
  const one = commit({ 'f.txt': 'one\n' }, 'one');
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', origin, clone]);
  const between = mid ? commit({ 'm.txt': 'm\n' }, 'between') : null;
  const two = commit({ 'f.txt': 'two\n', 'g.txt': 'g\n' }, 'two');
  g(clone, 'fetch', '-q', 'origin');
  g(clone, 'read-tree', '-m', '-u', one, two);
  const three = moveOn ? commit({ 'f.txt': 'three\n', 'h.txt': 'h\n' }, 'three') : null;
  return { base, clone, g, commit, one, between, two, three };
}
async function goReal(r, { duringWait } = {}) {
  const app = fakeApp(); const logs = [];
  const mocks = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'warn', (l) => logs.push(String(l)))];
  const app2 = async (a, c, i) => (a === 'org-chart' ? { collaborator: { id: SENDER } } : app(a, c, i));
  try {
    const hooks = { make: () => fs.mkdtempSync(path.join(r.base, 'nohooks-')), remove: (d) => fs.rmdirSync(d) };
    const out = await run({ root: r.clone, sender: SENDER, lead: LEAD, deps: { git: makeGit(r.clone), fsx: realFsx(), app: app2, hooks, quarantineDir: path.join(r.base, 'q'), stamp: () => 'S', sleep: async () => { if (duringWait) duringWait(r); }, now: () => Date.now() } });
    return { out, app, logs };
  } finally { mocks.forEach((m) => m.mock.restore()); }
}
const headOf = (r) => r.g(r.clone, 'rev-parse', 'HEAD').trim();
const statusOf = (r) => r.g(r.clone, 'status', '--porcelain', '--untracked-files=no');
const withRepo = async (opts, fn) => { const r = laggingRepo(opts); try { await fn(r); } finally { fs.rmSync(r.base, { recursive: true, force: true }); } };

test('t/3001 REAL git: index and tree equal an OLDER landed commit: one run repairs to it and stops (partial); a second run, with its own notice, reaches main', () => withRepo({}, async (r) => {
  const facts = collectFacts(r.clone, { git: makeGit(r.clone), fsx: realFsx() });
  assert.equal(facts.healable, true); assert.equal(facts.healAt, r.two); assert.equal(facts.target, r.three);
  const one = await goReal(r);
  assert.equal(one.out.exit, 3, JSON.stringify(one.out)); assert.equal(one.out.action, 'partial'); assert.equal(one.out.after, r.two); assert.equal(headOf(r), r.two); assert.equal(statusOf(r), '');
  assert.ok(sends(one.app).some((c) => c.input.body.includes('only HEAD moves, to that commit. origin/main is newer')), 'the notice names this run\'s scope');
  assert.ok(sends(one.app).some((c) => /PARTIAL: .*run again to reach it.*State now, re-read: HEAD: /.test(c.input.body)));
  assert.match(one.app.calls.find((c) => c.appName === 'tickets').input.body, /an earlier landed commit; origin\/main was /);
  const two = await goReal(r);
  assert.equal(two.out.exit, 0, JSON.stringify(two.out)); assert.equal(headOf(r), r.three); assert.equal(statusOf(r), '');
  assert.equal(fs.readFileSync(path.join(r.clone, 'f.txt'), 'utf8'), 'three\n');
}));

test('t/3001 REAL git: ONE changed byte in the INDEX refuses; nothing is sent and HEAD does not move', () => withRepo({}, async (r) => {
  fs.writeFileSync(path.join(r.clone, 'f.txt'), 'twO\n'); r.g(r.clone, 'add', 'f.txt');
  const { out, app } = await goReal(r);
  assert.equal(out.exit, 2); assert.ok(out.reasons.includes('tracked-modifications')); assert.deepEqual(app.calls, []); assert.equal(headOf(r), r.one);
}));

test('t/3001 REAL git: ONE changed byte in the WORKING TREE refuses; the changed file is left as it is', () => withRepo({}, async (r) => {
  fs.writeFileSync(path.join(r.clone, 'f.txt'), 'twO\n');
  const { out, app } = await goReal(r);
  assert.equal(out.exit, 2); assert.ok(out.reasons.includes('differs-from-target: f.txt') || out.reasons.some((x) => x.startsWith('differs-from-target:'))); assert.deepEqual(app.calls, []);
  assert.equal(headOf(r), r.one); assert.equal(fs.readFileSync(path.join(r.clone, 'f.txt'), 'utf8'), 'twO\n');
}));

test('t/3001#12 REAL git: main moving DURING the repair\'s notice: the run still only moves HEAD to the commit the notice named, then stops', () => withRepo({ moveOn: false }, async (r) => {
  let three;
  const { out, app } = await goReal(r, { duringWait: () => { three = r.commit({ 'f.txt': 'three\n' }, 'three'); } });
  assert.ok(sends(app)[0].input.body.includes('only HEAD moves, to that commit.'));
  assert.equal(out.action, 'partial', JSON.stringify(out)); assert.equal(headOf(r), r.two); assert.equal(statusOf(r), ''); assert.notEqual(three, r.two);
  assert.equal(fs.readFileSync(path.join(r.clone, 'f.txt'), 'utf8'), 'two\n');
}));

test('t/3001#12 REAL git: an untracked file in the way of the newer commits is not touched by the repair; the second run refuses it', () => withRepo({}, async (r) => {
  fs.writeFileSync(path.join(r.clone, 'h.txt'), 'mine\n');
  assert.equal((await goReal(r)).out.action, 'partial'); assert.equal(headOf(r), r.two);
  const two = await goReal(r);
  assert.equal(two.out.exit, 2); assert.ok(two.out.reasons.some((x) => x.startsWith('untracked-collision: h.txt')), two.out.reasons.join(' | '));
  assert.equal(headOf(r), r.two); assert.equal(fs.readFileSync(path.join(r.clone, 'h.txt'), 'utf8'), 'mine\n');
}));

test('t/3001 REAL git: the index changing during the wait to ANOTHER landed commit stops at the re-check; nothing moves', () => withRepo({}, async (r) => {
  const { out } = await goReal(r, { duringWait: () => { r.g(r.clone, 'fetch', '-q', 'origin'); r.g(r.clone, 'read-tree', '-m', '-u', r.two, r.three); } });
  assert.equal(out.exit, 3); assert.match(out.reasons[0], /^heal-target-changed: /); assert.equal(headOf(r), r.one);
}));

test('t/3001#17 REAL git: HEAD moving during the wait stops the run even though the heal target is the same', () => withRepo({ mid: true }, async (r) => {
  const { out, app } = await goReal(r, { duringWait: () => { r.g(r.clone, 'update-ref', 'refs/heads/main', r.between); } });
  assert.equal(out.exit, 3, JSON.stringify(out)); assert.equal(out.action, 'stopped'); assert.match(out.reasons[0], /^head-changed: /);
  assert.equal(headOf(r), r.between, 'the run moved nothing');
  assert.ok(sends(app).some((c) => /STOPPED at the re-check: head-changed: /.test(c.input.body)));
}));

test('t/3001 REAL git: output over 1 MiB (Node\'s default limit) is read; output over the tool\'s own limit stops the run and names the command', () => withRepo({}, async (r) => {
  const long = 'u'.repeat(180);
  fs.mkdirSync(path.join(r.clone, 'many'));
  for (let i = 0; i < 6500; i++) fs.writeFileSync(path.join(r.clone, 'many', long + i), '');
  const listed = makeGit(r.clone)(['ls-files', '--others', '--exclude-standard', '-z']);
  assert.ok(listed.length > 1024 * 1024, String(listed.length));
  assert.throws(() => makeGit(r.clone, execFileSync, 64 * 1024)(['ls-files', '--others', '--exclude-standard', '-z']), /git ls-files --others --exclude-standard -z: output over the 65536-byte limit \(ENOBUFS\)/);
  const { out } = await goReal(r);
  assert.equal(out.action, 'partial', JSON.stringify(out)); assert.equal(headOf(r), r.two);
}));

// ---- t/3001#7 (DevOps Lead): a partial or refused run reports only what was re-read ----
// `wrap(git, r)` returns the git the run sees: the real one with one fault injected.
async function goShim(r, wrap) {
  const app = fakeApp(); const logs = [];
  const mocks = [mock.method(console, 'log', (l) => logs.push(String(l))), mock.method(console, 'warn', (l) => logs.push(String(l)))];
  const app2 = async (a, c, i) => (a === 'org-chart' ? { collaborator: { id: SENDER } } : app(a, c, i));
  const moves = [];
  try {
    const hooks = { make: () => fs.mkdtempSync(path.join(r.base, 'nohooks-')), remove: (d) => fs.rmdirSync(d) };
    const fsx = { ...realFsx(), moveAside: (a, b) => moves.push([a, b]) };
    const git = wrap(makeGit(r.clone), r);
    const out = await run({ root: r.clone, sender: SENDER, lead: LEAD, deps: { git, fsx, app: app2, hooks, quarantineDir: path.join(r.base, 'q'), stamp: () => 'S', sleep: async () => {}, now: () => Date.now() } });
    return { out, app, moves };
  } finally { mocks.forEach((m) => m.mock.restore()); }
}
const isMerge = (args) => args.includes('merge') && args.includes('--ff-only');
const bodies = (app) => app.calls.filter((c) => c.command === 'send' || c.command === 'comment').map((c) => c.input.body).join('\n');

test('t/3001#7 REAL git: a tracked edit arriving after the repair: the report says the working tree DIFFERS, never clean, and the edit is kept', () => withRepo({}, async (r) => {
  const { out, app } = await goShim(r, (git) => (args, env) => { const x = git(args, env); if (isMerge(args)) fs.writeFileSync(path.join(r.clone, 'f.txt'), 'someone else\n'); return x; });
  assert.equal(out.action, 'partial');
  assert.match(out.state, /index: matches HEAD; working tree: DIFFERS from the index/);
  assert.ok(bodies(app).includes('working tree: DIFFERS from the index')); assert.ok(!/clean index/.test(bodies(app)));
  assert.equal(headOf(r), r.two); assert.equal(fs.readFileSync(path.join(r.clone, 'f.txt'), 'utf8'), 'someone else\n');
}));

test('t/3001#7 REAL git: a merge that writes the files and index and is then refused at the ref: the report says HEAD stayed and the index DIFFERS from it', () => withRepo({}, async (r) => {
  const { out, app } = await goShim(r, (git) => (args, env) => { if (isMerge(args)) { git(['read-tree', '-m', '-u', r.two, r.three]); throw Object.assign(new Error('x'), { stderr: 'fatal: ref updates forbidden by hook' }); } return git(args, env); });
  assert.equal(out.exit, 3); assert.equal(out.action, 'stopped'); assert.ok(out.reasons[0].startsWith('ff-failed: fatal: ref updates forbidden'), out.reasons.join(' | '));
  assert.equal(headOf(r), r.one);
  assert.match(bodies(app), new RegExp('State now, re-read: HEAD: ' + r.one.slice(0, 9) + '; index: DIFFERS from HEAD; working tree: matches the index\\. No git reset or restore was run\\.'));
  assert.ok(!/clean index|Nothing else was touched/.test(bodies(app)));
  assert.equal(fs.readFileSync(path.join(r.clone, 'f.txt'), 'utf8'), 'three\n', 'what the failed merge wrote is left for the next run to repair');
}));

test('t/3001#7 REAL git: when the state cannot be re-read the report says COULD NOT BE READ, and claims nothing', () => withRepo({}, async (r) => {
  const { out, app } = await goShim(r, (git) => { let merged = false; return (args, env) => { if (merged && !isMerge(args)) throw Object.assign(new Error('x'), { stderr: 'fatal: index file corrupt' }); const x = git(args, env); if (isMerge(args)) merged = true; return x; }; });
  assert.equal(out.action, 'partial'); assert.equal(out.after, null);
  assert.match(out.state, /HEAD: COULD NOT BE READ \(fatal: index file corrupt\); index: COULD NOT BE READ/);
  assert.match(bodies(app), /\(HEAD unreadable\), NOT confirmed at origin\/main/); assert.ok(!/NOT at origin\/main/.test(bodies(app)), 'an unread HEAD proves nothing about where it is');
}));

test('t/3001#7 REAL git: a git output over the limit stops run() itself: no notice, no move, no merge, and the reason names the command', () => withRepo({}, async (r) => {
  fs.mkdirSync(path.join(r.clone, 'many'));
  for (let i = 0; i < 700; i++) fs.writeFileSync(path.join(r.clone, 'many', 'u'.repeat(100) + i), '');
  const calls = [];
  const { out, app, moves } = await goShim(r, (_, repo) => { const small = makeGit(repo.clone, execFileSync, 64 * 1024); return (args, env) => { calls.push(args); return small(args, env); }; });
  assert.equal(out.exit, 3); assert.match(out.reasons[0], /^writers-unreadable: git ls-files --others --modified --exclude-standard -z: output over the 65536-byte limit \(ENOBUFS\)/);
  assert.deepEqual(moves, []); assert.equal(calls.filter(isMerge).length, 0); assert.equal(headOf(r), r.one);
  assert.ok(sends(app).every((c) => c.input.to === LEAD && /NOT started/.test(c.input.body)), 'only the Lead stop message; no notice');
}));

test('t/3001 REAL git: the checkout restored or pulled DURING a repair\'s notice: the run stops; it never does a full fast-forward under a "only HEAD moves" notice', async () => {
  for (const [name, reason, change] of [
    ['the tree restored to HEAD', 'repair-no-longer-needed', (r) => r.g(r.clone, 'read-tree', '--reset', '-u', r.one)],
    ['someone completed the fast-forward', 'head-changed', (r) => r.g(r.clone, 'merge', '--ff-only', '-q', r.two)],
  ]) {
    await withRepo({}, async (r) => {
      let headAfterChange;
      const { out, app } = await goReal(r, { duringWait: () => { change(r); headAfterChange = headOf(r); } });
      assert.equal(out.exit, 3, name + ' ' + JSON.stringify(out)); assert.ok(out.reasons[0].startsWith(reason + ': '), name + ': ' + out.reasons[0]);
      assert.equal(headOf(r), headAfterChange, name + ': the run moved HEAD'); assert.notEqual(headOf(r), r.three, name);
      assert.ok(sends(app).some((c) => c.input.body.includes('STOPPED at the re-check: ' + reason)), name);
    });
  }
});

test('t/3001 REAL git: a pull refused at the ref DURING a plain run\'s notice: the run stops; it does not turn into a repair nobody was told about', () => withRepo({}, async (r) => {
  r.g(r.clone, 'read-tree', '--reset', '-u', r.one);   // start clean at HEAD: the plain safe case
  const { out } = await goReal(r, { duringWait: () => { r.g(r.clone, 'read-tree', '-m', '-u', r.one, r.two); } });
  assert.equal(out.exit, 3, JSON.stringify(out)); assert.match(out.reasons[0], /^repair-now-needed: /); assert.equal(headOf(r), r.one);
}));

// ---- t/3401: the dev app must not be running from the checkout while it moves ----

test('t/3401 (pure): appOpenVerdict allows only a free port and no Electron process; every other reading, a missing one included, refuses', () => {
  const ok = appOpenVerdict({ port: 'free', electron: 'none' });
  assert.equal(ok.appOpen, false);
  assert.deepEqual(ok.reasons, []);
  assert.equal(appOpenVerdict({ port: 'listening', electron: 'none' }).appOpen, true);
  assert.equal(appOpenVerdict({ port: 'free', electron: 'found' }).appOpen, true);
  assert.equal(appOpenVerdict({ port: 'unknown', electron: 'none' }).appOpen, true, 'an unreadable port check refuses');
  assert.equal(appOpenVerdict({ port: 'free', electron: 'unknown' }).appOpen, true, 'an unreadable process check refuses');
  assert.equal(appOpenVerdict(null).appOpen, true, 'a missing reading refuses');
  const both = appOpenVerdict({ port: 'listening', electron: 'found' });
  assert.equal(both.appOpen, true);
  assert.equal(both.reasons.length, 2);
});

test('t/3401 (probe): probeDevApp reads the two signals from the probe output, keeping the root out of its arguments; a failing command or a non-Windows platform is unknown', () => {
  const seen = [];
  const ok = probeDevApp('C:\\repo', {
    platform: 'win32',
    execFile: (file, args) => { seen.push({ file, args }); return JSON.stringify({ port: 'listening', electron: 'read', lines: [`${path.resolve('C:\\repo')}\\node_modules\\electron.exe .`] }); },
  });
  assert.deepEqual({ port: ok.port, electron: ok.electron }, { port: 'listening', electron: 'found' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].file, 'powershell.exe');
  const script = seen[0].args.at(-1);
  assert.ok(script.includes('Get-NetTCPConnection -State Listen'), script);
  assert.ok(script.includes(`$_.LocalPort -eq ${DEV_APP_PORT}`), script);
  assert.ok(!script.includes('-LocalPort'), 'the -LocalPort form throws when nothing listens (Quality, p/262#396)');
  assert.ok(!seen[0].args.includes(path.resolve('C:\\repo')), 'no argument carries the root: the probe cannot match its own child');
  const boom = probeDevApp('C:\\repo', { platform: 'win32', execFile: () => { throw new Error('spawn EACCES'); } });
  assert.equal(boom.port, 'unknown'); assert.equal(boom.electron, 'unknown'); assert.match(boom.why, /spawn EACCES/);
  const off = probeDevApp('C:\\repo', { platform: 'linux' });
  assert.equal(off.port, 'unknown'); assert.equal(off.electron, 'unknown'); assert.match(off.why, /Windows-only/);
});

test('t/3401 (real probe): the real probe reads an unused port as free and a bound port as listening; off Windows both are unknown', async () => {
  // Quality, p/262#396: the mocked probe test cannot catch a PowerShell script bug (it never runs the script).
  // This one runs the real probe: on Windows it must read an unused port as 'free' (the bug read it as 'unknown'
  // and refused every fast-forward) and a port with a real listener as 'listening'.
  if (process.platform !== 'win32') {
    const off = probeDevApp('C:\\repo', { port: 59173 });
    assert.equal(off.port, 'unknown');
    assert.match(off.why, /Windows-only/);
    return;
  }
  const free = probeDevApp('C:\\repo', { port: 59173 });
  assert.equal(free.port, 'free', `the real probe must read an unused port as free (got ${free.port}; why: ${free.why})`);
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const bound = server.address().port;
    const listening = probeDevApp('C:\\repo', { port: bound });
    assert.equal(listening.port, 'listening', `the real probe must read a bound port as listening (why: ${listening.why})`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const PI = 'C:\\repo\\node_modules\\electron\\dist\\electron.exe --app-path="C:\\repo\\taxonomy-editor"';
const AGENT = 'C:\\repo\\.worktrees\\dw-t1\\node_modules\\electron.exe --app-path="C:\\repo\\.worktrees\\dw-t1\\taxonomy-editor"';

test('t/3731: an Electron process run from a worktree does not count; one naming a path in the checkout itself does', () => {
  const counts = (line) => namesCheckoutOutsideWorktrees(line, 'C:\\repo');
  assert.equal(counts(AGENT), false, 'worktree only');
  assert.equal(counts(PI), true, 'checkout only');
  assert.equal(counts(`${AGENT} --load="C:\\repo\\taxonomy-editor"`), true, 'both');
  assert.equal(counts('c:/REPO/.WorkTrees/dw-t1/electron.exe .'), false, 'either slash, any case');
  assert.equal(counts('c:/REPO/taxonomy-editor/electron.exe .'), true);
  assert.equal(counts('C:\\repo\\.worktrees\\dw-t1\\electron.exe ..\\..\\taxonomy-editor'), true, 'a path that climbs out of the worktree');
  assert.equal(counts('C:\\repo\\.worktrees-old\\electron.exe'), true, 'only the .worktrees folder itself');
  assert.equal(counts('D:\\other\\electron.exe'), false);
});

test('t/3731 (probe): the process signal is found, none or unknown from the lines read; anything unreadable refuses', () => {
  const probe = (out) => probeDevApp('C:\\repo', { platform: 'win32', execFile: () => JSON.stringify(out) });
  const read = (lines) => probe({ port: 'free', electron: 'read', lines });
  if (process.platform === 'win32') {
    assert.equal(read([AGENT]).electron, 'none');
    assert.equal(read([AGENT, PI]).electron, 'found');
  }
  assert.equal(read([]).electron, 'none');
  for (const bad of [{ port: 'free', electron: 'unknown', lines: [] }, { port: 'free', electron: 'read' }, { port: 'free', electron: 'read', lines: [null] }, { port: 'free', electron: 'none', lines: [] }]) {
    assert.equal(probe(bad).electron, 'unknown', JSON.stringify(bad));
    assert.equal(appOpenVerdict(probe(bad)).appOpen, true);
  }
});

test('t/3731 (real script): PowerShell hands back one or many command lines as a list, and a failed query as unknown', { skip: process.platform !== 'win32' && 'Windows-only' }, () => {
  const root = 'C:\\répo';
  const run = (fake) => probeDevApp(root, {
    port: 59173,
    execFile: (file, args, opts) => execFileSync(file, [...args.slice(0, -1), `function Get-CimInstance { ${fake} }; ${args.at(-1)}`], opts),
  });
  const line = (l) => `[pscustomobject]@{ CommandLine = '${l}' }`;
  assert.equal(run(line(`${root}\\electron.exe .`)).electron, 'found');
  assert.equal(run(line(`${root}\\.worktrees\\a\\electron.exe .`)).electron, 'none');
  assert.equal(run(`${line(`${root}\\.worktrees\\a\\electron.exe`)}; ${line(`${root}\\electron.exe`)}`).electron, 'found');
  assert.equal(run('').electron, 'none');
  assert.equal(run("throw 'no access'").electron, 'unknown');
});

test('t/3740: with refuseInstallChanges, incoming package files stop the run before any notice; without it they do not', async () => {
  for (const file of ['package.json', 'taxonomy-editor/package.json', 'pnpm-lock.yaml', 'lib/debate/package-lock.json', 'pnpm-workspace.yaml', '.npmrc', 'x/yarn.lock', 'x/npm-shrinkwrap.json']) {
    const w = world({ incoming: ['lib/new.ts', file] });
    const app = fakeApp();
    const { out } = await go(w, app, { refuseInstallChanges: true });
    assert.deepEqual([out.exit, out.action], [3, 'needs-install'], file);
    assert.ok(out.reasons[0].includes(file), out.reasons[0]);
    assert.equal(sends(app).length, 0, 'nobody is noticed');
    assert.equal(merged(w), false);
  }
  const plain = world({ incoming: ['lib/new.ts', 'docs/package.json.md', 'a/my-package.json'] });
  assert.equal((await go(plain, fakeApp(), { refuseInstallChanges: true })).out.action, 'fast-forwarded');
  const manual = world({ incoming: ['pnpm-lock.yaml'] });
  assert.equal((await go(manual, fakeApp())).out.action, 'fast-forwarded');
});

test('t/3740: unreadable incoming files, or a package change that arrives during the notice wait, stop the run', async () => {
  const bad = world({ incomingFails: true });
  const first = await go(bad, fakeApp(), { refuseInstallChanges: true });
  assert.equal(first.out.action, 'needs-install');
  assert.ok(first.logs.some((l) => l.startsWith('WARN:')), 'the fallback is logged');
  assert.equal(merged(bad), false);
  const late = world();
  const app = fakeApp();
  const { out } = await go(late, app, { refuseInstallChanges: true, duringWait: (w) => { w.incoming = ['pnpm-lock.yaml']; } });
  assert.equal(out.action, 'needs-install');
  assert.ok(out.notices.length > 0);
  assert.equal(merged(late), false);
});

test('t/3802: a package.json whose only change is a script an install does not run does not stop the move', async () => {
  const base = { name: 'x', scripts: { build: 'a', licenses: 'old' }, dependencies: { a: '1' } };
  const attempt = async (before, after) => {
    const w = world({ incoming: ['app/package.json'] });
    const text = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
    w.contents = {};
    if (before !== undefined) w.contents[`${w.head}:app/package.json`] = text(before);
    if (after !== undefined) w.contents[`${w.target}:app/package.json`] = text(after);
    return (await go(w, fakeApp(), { refuseInstallChanges: true })).out.action;
  };
  const scripts = (o) => ({ ...base, scripts: { ...base.scripts, ...o } });
  assert.equal(await attempt(base, scripts({ licenses: 'new', added: 'z' })), 'fast-forwarded');
  assert.equal(await attempt(base, { name: 'x', dependencies: { a: '1' } }), 'fast-forwarded', 'the whole scripts block removed');
  for (const name of INSTALL_SCRIPTS) assert.equal(await attempt(base, scripts({ [name]: 'node x.js' })), 'needs-install', name);
  // An install script that runs another script makes every script count; one that only runs a tool does not.
  for (const cmd of ['npm run x', 'pnpm x', 'yarn x', 'run-s x', 'node --run x']) {
    assert.equal(await attempt(scripts({ postinstall: cmd, x: '1' }), scripts({ postinstall: cmd, x: '2' })), 'needs-install', cmd);
  }
  assert.equal(await attempt(scripts({ postinstall: 'npx tool', x: '1' }), scripts({ postinstall: 'npx tool', x: '2' })), 'fast-forwarded', 'npx runs a tool, not a script');
  assert.equal(await attempt(base, { ...base, dependencies: { a: '2' } }), 'needs-install', 'dependency');
  assert.equal(await attempt(base, { ...base, pnpm: {} }), 'needs-install', 'another field');
  assert.equal(await attempt(undefined, base), 'needs-install', 'added');
  assert.equal(await attempt(base, undefined), 'needs-install', 'deleted');
  assert.equal(await attempt(base, '{not json'), 'needs-install', 'unreadable JSON');
  assert.equal(await attempt('[]', '[]'), 'needs-install', 'not an object');
  assert.equal(await attempt(base, { ...base, scripts: 'x' }), 'needs-install', 'scripts is not an object');
});

test('t/3401: a run REFUSES while the dev app is open: no notice, nothing merged, before any chat call', async () => {
  const w = world();
  const app = fakeApp();
  const { out, logs } = await go(w, app, { depsExtra: { appProbe: () => ({ port: 'listening', electron: 'found' }) } });
  assert.equal(out.exit, 3);
  assert.equal(out.action, 'app-open');
  assert.equal(out.reasons.length, 2);
  assert.ok(logs.some((l) => l.startsWith('REFUSED: the dev app is running from the checkout')), logs.join('\n'));
  assert.equal(sends(app).length, 0, 'no notice was sent');
  assert.equal(merged(w), false, 'nothing was merged');
});

test('t/3401: a run proceeds when the dev app is NOT open: the fast-forward happens', async () => {
  const w = world();
  const { out } = await go(w, fakeApp(), { depsExtra: { appProbe: () => ({ port: 'free', electron: 'none' }) } });
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.equal(out.action, 'fast-forwarded');
  assert.equal(merged(w), true);
});

test('t/3401: the app opening DURING the notice wait stops the run at the re-check (check 2): the Lead is pinged, nothing merges', async () => {
  const w = world();
  const app = fakeApp();
  let open = false;
  const { out } = await go(w, app, {
    depsExtra: { appProbe: () => ({ port: open ? 'listening' : 'free', electron: open ? 'found' : 'none' }) },
    duringWait: () => { open = true; },
  });
  assert.equal(out.exit, 3);
  assert.equal(out.action, 'app-open');
  assert.equal(merged(w), false);
  // Pin the whole Lead ping: every string mutant on the pingLead line must die here (pr-diff mutation run).
  assert.ok(
    sends(app).some((c) => c.input.body === 'Shared-checkout fast-forward (t/3401) STOPPED at the re-check: the dev app is running from the checkout (the page server is listening on port 5173; an Electron process is running from the checkout). Not fast-forwarding; close the app and run again.'),
    sends(app).map((c) => c.input.body).join('\n'),
  );
});

test('t/3401: a probe that throws is read as "could not tell" and refuses (fail closed)', async () => {
  const w = world();
  const app = fakeApp();
  const { out } = await go(w, app, { depsExtra: { appProbe: () => { throw new Error('probe exploded'); } } });
  assert.equal(out.exit, 3);
  assert.equal(out.action, 'app-open');
  assert.ok(out.reasons.some((r) => r.includes('could not be read')), out.reasons.join(' | '));
  assert.equal(sends(app).length, 0);
  assert.equal(merged(w), false);
});

test('t/3401: no appProbe wired: the check is off and the run behaves as before (old callers)', async () => {
  const w = world();
  const { out } = await go(w, fakeApp());
  assert.equal(out.exit, 0, JSON.stringify(out));
  assert.equal(out.action, 'fast-forwarded');
});

// ---- t/3572: the human runs it with --sender human ----
const asHuman = async (app, env = {}) => {
  const r = await go(world(), app, { sender: 'human', depsExtra: { env } });
  return { ...r, lines: r.logs };
};
const appCalls = (app) => app.calls.filter((c) => c.appName === 'chat' || c.appName === 'tickets');

test('t/3572: as the human, no chat or ticket call carries sender, member or author, and the notice says no reply is needed', async () => {
  const app = fakeApp({ replies: { [LEAD]: [{ ref: 'p/1#3', sender: { id: LEAD }, body: 'go ahead' }] } });
  const { out, lines } = await asHuman(app);
  assert.equal(out.action, 'fast-forwarded', lines.join('\n'));
  assert.ok(appCalls(app).length >= 3, 'notice, read, ticket comment');
  for (const c of appCalls(app)) for (const k of ['sender', 'member', 'author']) assert.equal(k in c.input, false, `${c.appName} ${c.command} carries ${k}`);
  assert.match(sends(app)[0].input.body, /No reply is needed unless it is STOP\./);
  assert.ok(lines.some((l) => l === `REPLY p/1#3 from ${LEAD}: go ahead`), lines.join('\n'));
});

test('t/3572: an agent id is sent as before', async () => {
  const app = fakeApp();
  await go(world(), app);
  assert.equal(sends(app)[0].input.sender, SENDER);
  assert.equal(app.calls.find((c) => c.command === 'read').input.member, SENDER);
  assert.equal(app.calls.find((c) => c.appName === 'tickets').input.author, SENDER);
  assert.doesNotMatch(sends(app)[0].input.body, /No reply is needed/);
});

test('t/3572: as the human, a STOP from a recipient halts the run, and the ping to the Lead has no sender', async () => {
  const app = fakeApp({ replies: { [LEAD]: [{ ref: 'p/1#4', sender: { id: LEAD }, body: 'STOP' }] } });
  const { out } = await asHuman(app);
  assert.equal(out.action, 'held');
  assert.equal('sender' in sends(app).at(-1).input, false);
});

test('t/3572: as the human, a failed read and an answer with no list of pings both halt the run', async () => {
  const failed = await asHuman(fakeApp({ failRead: LEAD }));
  assert.equal(failed.out.action, 'held');
  const odd = fakeApp();
  const shapeless = Object.assign(async (a, c, i) => (c === 'read' ? { conversation: 'p/1' } : odd(a, c, i)), { calls: odd.calls });
  const r = await asHuman(shapeless);
  assert.equal(r.out.action, 'held');
});

test('t/3572: --sender human in an agent session is refused before any call; a dry run is allowed', async () => {
  for (const k of ['INTERWEAVE_COLLABORATOR', 'CLAUDECODE', 'AI_AGENT']) {
    const app = fakeApp();
    const { out } = await asHuman(app, { [k]: 'x' });
    assert.equal(out.action, 'refused', k);
    assert.equal(app.calls.length, 0, k);
  }
  const app = fakeApp();
  const { out } = await go(world(), app, { sender: 'human', dryRun: true, depsExtra: { env: { CLAUDECODE: '1' } } });
  assert.equal(out.action, 'dry-run');
  assert.equal(sends(app).length, 0);
});

test('t/3572: a missing --sender is a usage error, never the human', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./shared-checkout-ff.mjs', import.meta.url)), '--repo', '.', '--lead', LEAD], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^usage:/);
});

test('t/3572: a dry run sends nothing, even when an owner lookup fails (as the human in an agent session too)', async () => {
  const app = fakeApp({ failResolve: true });
  const file = 'engineering/tech-lead/decisions/x.md';
  const w = world({ others: [file], files: { [file]: { mtimeMs: NOW - 1000 } } });
  const { out } = await go(w, app, { sender: 'human', dryRun: true, depsExtra: { env: { CLAUDECODE: '1' } } });
  assert.ok(app.calls.some((c) => c.command === 'resolve-owner'), 'the failing lookup was reached');
  assert.deepEqual([out.action, sends(app).length], ['stopped', 0], JSON.stringify(out));
});

test('t/3572: the ping for a thrown run is printed on a dry run and sent otherwise, for an agent and for the human', async () => {
  for (const sender of [SENDER, 'human']) {
    const lines = [];
    const m = mock.method(console, 'log', (l) => lines.push(String(l)));
    const app = fakeApp();
    try { await reportCrash({ app, sender, lead: LEAD, err: new Error('boom'), dryRun: true }); } finally { m.mock.restore(); }
    assert.equal(app.calls.length, 0, sender);
    assert.match(lines.join(' '), /dry run, not sent to the Lead: .*boom/);
    await reportCrash({ app, sender, lead: LEAD, err: new Error('boom'), dryRun: false });
    assert.equal(sends(app).length, 1, sender);
  }
});

// ---------------- t/3857: a pinned target ----------------

test('t/3857: a pinned commit is the target of the facts, the notice and the merge', async () => {
  const PIN = 'c'.repeat(40);
  const w = world(); const app = fakeApp();
  const { out } = await go(w, app, { pin: PIN });
  assert.equal(out.action, 'fast-forwarded');
  assert.ok(w.calls.includes(`merge-base --is-ancestor ${PIN} origin/main`), 'the pin has landed');
  assert.ok(w.calls.some((c) => c.endsWith(`merge --ff-only -q ${PIN}`)));
  assert.match(sends(app)[0].input.body, /→ the pinned commit ccccccccc /);
});

test('t/3857: a pin that is not a full commit id, or has not landed on main, moves nothing', async () => {
  for (const [w, pin] of [[world(), 'origin/main'], [world(), 'abc1234'], [world({ ancestor: false }), 'c'.repeat(40)]]) {
    const app = fakeApp();
    const { out } = await go(w, app, { pin });
    assert.equal(out.action, 'not-safe', pin);
    assert.match(out.reasons[0], /^cannot-verify/, pin);
    assert.equal(merged(w), false, pin);
    assert.equal(sends(app).length, 0, pin);
  }
});

test('t/3857: a package install that starts during the notice wait stops the run at the re-check', async () => {
  const w = world(); const app = fakeApp(); let started = false;
  const { out } = await go(w, app, { depsExtra: { unfinished: () => (started ? ['run1'] : []) }, duringWait: () => { started = true; } });
  assert.equal(out.action, 'install-unfinished');
  assert.equal(merged(w), false);
  assert.match(sends(app).at(-1).input.body, /STOPPED at the re-check: install-unfinished: run1/);
});
