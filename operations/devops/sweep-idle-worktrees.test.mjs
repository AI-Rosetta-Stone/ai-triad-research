// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1594: the wider worktree sweep. Pure arms by table, the whole sweep on a TEMP repo with a bare origin (never the real checkout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  makeRecoveryWriter, gatherFacts, SCAN_BUDGET_MS, mergedAtTipFn, parseWorktrees, evaluateWorktree, groupOverTwo, planBranchPrune, branchBornMs, ignoredOutsideCache, isProtected, adminName, scanTree, cliOptions, sweep, main,
  worktreeEntry, branchEntry, candidateListSha, PROTECTED_NAMES, TECH_LEAD, DEVOPS_LEAD, DONE_LINE, DAY_MS,
} from './sweep-idle-worktrees.mjs';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const ago = (d) => NOW - d * DAY_MS;
const good = () => ({ isMain: false, protectedName: false, locked: false, folderMissing: false, branch: 'wip/x', detached: false, modified: 0, untracked: 0, pushed: true, tipMs: ago(10), bornMs: ago(10), newestMs: ago(10), nested: [], links: [], ignoredOutside: [], scanPartial: false, scanError: null });
const ev = (over = {}) => evaluateWorktree({ ...good(), ...over }, { nowMs: NOW, idleDays: 3 });

test('evaluateWorktree: the one removal case, and the negation of each condition keeps the worktree', () => {
  assert.equal(ev().action, 'remove');
  // every "keep" below must not be a removal
  const keeps = {
    'the shared checkout': { isMain: true },
    'protected': { protectedName: true },
    'locked': { locked: true },
    'folder missing': { folderMissing: true },
    'tip time unreadable': { tipMs: null },
    'creation time unreadable': { bornMs: null },
    'newest file time unreadable': { newestMs: null },
    'scan error': { scanError: 'EACCES' },
    'scan hit its budget': { scanPartial: true },
    'tip under 3 days': { tipMs: ago(1) },
    'creation under 3 days': { bornMs: ago(1) },
    'a file under 3 days': { newestMs: ago(2.9) },
    'modified count unreadable': { modified: null },
    'untracked count unreadable': { untracked: null },
    'pushed unreadable': { pushed: null },
    'dirty (modified)': { modified: 1 },
    'dirty (untracked)': { untracked: 1 },
    'unpushed': { pushed: false },
    'nested repo': { nested: ['/x/.git'] },
    'a link': { links: ['/x/link'] },
    'ignored file outside the cache': { ignoredOutside: ['.env'] },
    'ignored list unreadable': { ignoredOutside: null },
  };
  for (const [name, over] of Object.entries(keeps)) assert.notEqual(ev(over).action, 'remove', name);
});

test('evaluateWorktree: exactly 3 days idle is removable, just under is not; the idle-days parameter is honoured', () => {
  const at = (d) => ({ tipMs: ago(d), bornMs: ago(d), newestMs: ago(d) });
  assert.equal(ev(at(3)).action, 'remove');
  assert.notEqual(ev(at(2.99)).action, 'remove');
  assert.equal(evaluateWorktree({ ...good(), ...at(5) }, { nowMs: NOW, idleDays: 7 }).action, 'keep');
  assert.equal(evaluateWorktree({ ...good(), ...at(8) }, { nowMs: NOW, idleDays: 7 }).action, 'remove');
});

test('evaluateWorktree: an idle dirty or unpushed worktree is reported to its owner, not removed; an active dirty one is just work', () => {
  assert.deepEqual([ev({ modified: 2 }).action, ev({ modified: 2 }).report], ['report', 'dirty']);
  assert.deepEqual([ev({ untracked: 2 }).action, ev({ untracked: 2 }).report], ['report', 'dirty']);
  assert.deepEqual([ev({ pushed: false }).action, ev({ pushed: false }).report], ['report', 'unpushed']);
  assert.equal(ev({ modified: 2, newestMs: ago(0.5) }).action, 'keep');
  assert.equal(ev({ nested: ['/a/.git'] }).report, 'blocked');
  assert.match(ev({ modified: 3, untracked: 1 }).reason, /3 modified\/staged, 1 untracked/);
  assert.match(ev({ branch: 'wip/x', pushed: false }).reason, /origin\/wip\/x/);
});

test('protected list: the scheduled tasks\' worktrees and the folder name only', () => {
  for (const n of ['budget-report', 'installation-snapshot', 'stuck-pr-ping', 'pr-doctor', 'main-tools', 'lead-tools']) assert.ok(PROTECTED_NAMES.includes(n), n);
  assert.ok(isProtected('C:\\repo\\.worktrees\\Lead-Tools'));
  assert.ok(isProtected('C:/rs/main-tools/'));
  assert.ok(!isProtected('C:/repo/.worktrees/t1594'));
  assert.ok(!isProtected('C:/repo/.worktrees/lead-tools-2'));
});

test('parseWorktrees: branch, detached, locked, bare; out-of-tree paths included', () => {
  const p = parseWorktrees('worktree C:/repo\nHEAD aaa\nbranch refs/heads/main\n\nworktree C:/rs/t1\nHEAD bbb\ndetached\n\nworktree C:/tmp/x\nHEAD ccc\nbranch refs/heads/wip/y\nlocked reason\n\nworktree C:/bare\nbare\n');
  assert.deepEqual(p.map((w) => [w.path, w.branch, w.detached, w.locked, w.bare]), [['C:/repo', 'main', false, false, false], ['C:/rs/t1', null, true, false, false], ['C:/tmp/x', 'wip/y', false, true, false], ['C:/bare', null, false, false, true]]);
});

test('ignoredOutsideCache: cache names and tsbuildinfo pass; anything else blocks', () => {
  assert.deepEqual(ignoredOutsideCache(['node_modules/', 'a/dist/x', 'x.tsbuildinfo', '.env', '.claude/settings.local.json', 'scratch/']), ['.env', '.claude/settings.local.json', 'scratch/']);
});

test('groupOverTwo: more than 2 per owner is over; 2 is not; unowned worktrees are counted apart', () => {
  const e = (owner, n) => Array.from({ length: n }, (_, i) => ({ path: `/w/${owner}${i}`, owner }));
  const g = groupOverTwo([...e('a', 3), ...e('b', 2), ...e('', 4)]);
  assert.deepEqual(g.over.map((o) => [o.owner, o.paths.length]), [['a', 3]]);
  assert.equal(g.unowned.length, 4);
});

test('planBranchPrune: merged goes; gone goes ONLY with a merged PR at the tip; gone without one is reported; checked out, main, unpushed and unreadable stay', () => {
  const b = (name, o = {}) => ({ name, sha: 'abc', track: '', hasUpstream: true, tipMs: ago(10), mergedIntoMain: false, bornMs: ago(10), ...o });
  const plan = planBranchPrune([
    b('merged', { mergedIntoMain: true }), b('main', { mergedIntoMain: true }), b('held', { mergedIntoMain: true }), b('ahead', { track: '[ahead 2]', mergedIntoMain: true }),
    b('gone-pr-merged', { track: '[gone]', prMergedAtTip: true }), b('gone-pr-merged-fresh', { track: '[gone]', prMergedAtTip: true, tipMs: ago(0) }),
    b('gone-no-pr', { track: '[gone]', prMergedAtTip: false }), b('gone-unreadable', { track: '[gone]', prMergedAtTip: null }), b('gone-unchecked', { track: '[gone]' }),
    b('no-upstream', { hasUpstream: false }), b('on-origin'), b('unreadable-merge', { mergedIntoMain: null }),
  ], { checkedOut: new Set(['held']), nowMs: NOW });
  assert.deepEqual(plan.prune.map((p) => p.name), ['merged', 'gone-pr-merged', 'gone-pr-merged-fresh']);
  assert.equal(plan.keep.length, 9);
  assert.deepEqual(plan.keep.filter((k) => k.report === 'gone-unmerged').map((k) => k.name), ['gone-no-pr']);
  assert.ok(plan.keep.find((k) => k.name === 'gone-unreadable').warn, 'a failed PR read is a WARN, not a report to the owner');
  assert.ok(plan.keep.find((k) => k.name === 'gone-unchecked').warn);
  assert.ok(plan.keep.find((k) => k.name === 'no-upstream').warn);
});

test('t/1594#8 (Quality): an unreadable merge state (null OR undefined) is fail closed: kept with a WARN, never pruned, even beside a branch that is pruned', () => {
  const b = (name, o = {}) => ({ name, sha: 'abc', track: '', hasUpstream: true, tipMs: ago(10), mergedIntoMain: false, bornMs: ago(10), ...o });
  const plan = planBranchPrune([b('ok', { mergedIntoMain: true }), b('null-state', { mergedIntoMain: null }), b('undefined-state', { mergedIntoMain: undefined }), b('gone-null', { track: '[gone]', mergedIntoMain: null, prMergedAtTip: true })], { checkedOut: new Set(), nowMs: NOW });
  assert.deepEqual(plan.prune.map((p) => p.name), ['ok']);
  for (const n of ['null-state', 'undefined-state', 'gone-null']) {
    const k = plan.keep.find((x) => x.name === n);
    assert.ok(k && k.warn === true && /merge state could not be read; fail closed/.test(k.why), n);
  }
});

test('t/1594#7 (Security): a merged branch is pruned only when the BRANCH is older than the idle days: a brand-new branch at a main commit stays; the boundary is whole days; an unreadable age fails closed', () => {
  const b = (name, o = {}) => ({ name, sha: 'abc', track: '', hasUpstream: true, tipMs: ago(60), mergedIntoMain: true, ...o });
  const plan = planBranchPrune([
    b('old', { bornMs: ago(10) }), b('exactly-3-days', { bornMs: NOW - 3 * DAY_MS }), b('just-under', { bornMs: NOW - 3 * DAY_MS + 1 }),
    b('born-today', { bornMs: NOW - 60000 }), b('age-null', { bornMs: null }), b('age-undefined', {}),
  ], { checkedOut: new Set(), nowMs: NOW, idleDays: 3 });
  assert.deepEqual(plan.prune.map((p) => p.name), ['old', 'exactly-3-days']);
  const why = (n) => plan.keep.find((k) => k.name === n);
  assert.match(why('born-today').why, /younger than 3 days: a brand-new branch at a main commit/); assert.ok(!why('born-today').warn, 'a young branch is not a WARN');
  assert.match(why('just-under').why, /younger than 3 days/);
  for (const n of ['age-null', 'age-undefined']) { assert.ok(why(n).warn); assert.match(why(n).why, /age could not be read \(no reflog\); fail closed/); }
  const five = planBranchPrune([b('b', { bornMs: NOW - 4 * DAY_MS })], { checkedOut: new Set(), nowMs: NOW, idleDays: 5 });
  assert.deepEqual(five.prune, [], 'the idle days parameter is honoured: 4 days old is under 5');
});

test('branchBornMs: the OLDEST reflog entry of the ref (not the tip commit\'s date); no reflog is null', () => {
  const r = makeRepo();
  try {
    sh(r.repo, ['branch', 'young', 'origin/main'], { GIT_COMMITTER_DATE: new Date(ago(30)).toISOString() });   // the reflog entry gets the committer date of the creation
    const born = branchBornMs(r.git, 'young');
    assert.equal(born, Math.floor(ago(30) / 1000) * 1000, 'the entry time, not the (30 days old) tip commit time of main');
    sh(r.repo, ['branch', 'now-b', 'origin/main']);
    assert.ok(Math.abs(branchBornMs(r.git, 'now-b') - Date.now()) < 120000, 'a branch made now is born now although main\'s tip commit is 30 days old');
    assert.equal(branchBornMs(r.git, 'does-not-exist'), null);
    assert.equal(branchBornMs(() => { throw new Error('boom'); }, 'x'), null, 'a git failure is null (fail closed)');
    assert.equal(branchBornMs(() => 'garbage\n\n', 'x'), null);
  } finally { rm(r.base); }
});

test('cliOptions: report-only is the default; --remove and --notify are explicit; bad input is an error', () => {
  assert.deepEqual(cliOptions([], {}), { remove: false, pruneBranches: false, notify: false, confirm: null, onlyLanded: false, maxRemovals: 25, idleDays: 3 });
  assert.deepEqual(cliOptions(['--remove'], {}), { remove: true, pruneBranches: false, notify: false, confirm: null, onlyLanded: false, maxRemovals: 25, idleDays: 3 }, '--remove does not prune branches');
  assert.deepEqual(cliOptions(['--prune-branches'], {}), { remove: false, pruneBranches: true, notify: false, confirm: null, onlyLanded: false, maxRemovals: 25, idleDays: 3 }, '--prune-branches does not remove worktrees');
  assert.deepEqual(cliOptions(['--remove', '--prune-branches', '--notify', '--idle-days', '5'], {}), { remove: true, pruneBranches: true, notify: true, confirm: null, onlyLanded: false, maxRemovals: 25, idleDays: 5 });
  assert.equal(cliOptions([], { SWEEP_IDLE_DAYS: '7' }).idleDays, 7);
  assert.equal(cliOptions([], { SWEEP_IDLE_DAYS: 'junk' }).idleDays, 3);
  assert.ok(cliOptions(['--force']).error);
  assert.ok(cliOptions(['--idle-days', '0']).error);
  assert.ok(cliOptions(['--idle-days', '1.5']).error);
});

// ---- a real repo ----
const sh = (cwd, args, env = {}) => execFileSync('git', ['-c', 'user.email=t@e.invalid', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });

function makeRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 't1594-'));
  const origin = path.join(base, 'origin.git'); const repo = path.join(base, 'repo');
  sh(base, ['init', '-q', '--bare', '-b', 'main', origin]);
  sh(base, ['init', '-q', '-b', 'main', repo]);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  sh(repo, ['add', '-A']); sh(repo, ['commit', '-q', '-m', 'base'], { GIT_COMMITTER_DATE: new Date(ago(30)).toISOString(), GIT_AUTHOR_DATE: new Date(ago(30)).toISOString() });
  sh(repo, ['remote', 'add', 'origin', origin]); sh(repo, ['push', '-q', 'origin', 'main']); sh(repo, ['fetch', '-q', 'origin']);
  fs.mkdirSync(path.join(repo, '.git', 'x'), { recursive: true });
  return { base, origin, repo, git: (args) => sh(repo, args) };
}
const old = (d) => new Date(Date.now() - d * DAY_MS);
// A worktree on branch `name`, one commit dated `days` ago, pushed (or not), every file and the .git file backdated.
function addWt(r, name, { days = 10, push = true, dirty = false, untracked = false, ignoredFile = false } = {}) {
  const wt = path.join(r.repo, '.worktrees', name);
  r.git(['worktree', 'add', '-q', '-b', `wip/${name}`, wt, 'origin/main']);
  fs.writeFileSync(path.join(wt, `${name}.txt`), name);
  sh(wt, ['add', '-A']);
  sh(wt, ['commit', '-q', '-m', name], { GIT_COMMITTER_DATE: old(days).toISOString(), GIT_AUTHOR_DATE: old(days).toISOString() });
  if (push) sh(wt, ['push', '-q', 'origin', `wip/${name}`]);
  if (dirty) fs.writeFileSync(path.join(wt, 'a.txt'), 'changed');
  if (untracked) fs.writeFileSync(path.join(wt, 'new.txt'), 'u');
  if (ignoredFile) { fs.writeFileSync(path.join(wt, '.gitignore'), '.env\n'); fs.writeFileSync(path.join(wt, '.env'), 'secret'); sh(wt, ['add', '.gitignore']); sh(wt, ['commit', '-q', '-m', 'ign'], { GIT_COMMITTER_DATE: old(days).toISOString(), GIT_AUTHOR_DATE: old(days).toISOString() }); if (push) sh(wt, ['push', '-q', 'origin', `wip/${name}`]); }
  const t = old(days);
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.name === '.git' && e.isDirectory()) continue; if (e.isDirectory()) walk(p); fs.utimesSync(p, t, t); } };
  walk(wt); fs.utimesSync(path.join(wt, '.git'), t, t);
  return wt;
}
async function runSweep(r, { remove = false, pruneBranches = false, mergedAtTip = null, owners = {}, notify = null, state = {}, idleDays = 3, nowMs = Date.now(), git = r.git, writeRecovery, confirm = 'auto', settleFs } = {}) {
  let saved = null;
  const recoveries = [];
  // t/1847: a live run needs --confirm. 'auto' (the default here) does what the operator does: a report-only run first (same repo, same clock), its candidate-list sha256 passed back.
  // Pass confirm: null for 'no --confirm given', or a hex string for a stale/wrong one.
  if (confirm === 'auto') {
    confirm = null;
    if (remove || pruneBranches) {
      const pre = await sweep({ remove: false, pruneBranches: false, mergedAtTip, notify: null, idleDays, git, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs, ownerOf: (wt) => owners[path.basename(wt.path)] ?? '', readState: () => state, writeState: () => {}, writeRecovery: null });
      confirm = pre.listSha;
    }
  }
  const res = await sweep({
    settleFs, confirm, remove, pruneBranches, mergedAtTip, notify, idleDays, git, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs,
    ownerOf: (wt) => owners[path.basename(wt.path)] ?? '', readState: () => state, writeState: (s) => { saved = s; },
    // t/1807: a live run needs a recovery writer; the default one records the entries in memory.
    writeRecovery: writeRecovery === undefined ? (entries) => { recoveries.push(entries); return 'memory:recovery'; } : (writeRecovery === 'none' ? null : writeRecovery),
  });
  return { res, saved, recoveries };
}
const text = (res) => res.lines.join('\n');
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });

test('whole sweep, report-only (the default): lists what it WOULD remove and removes nothing', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const { res } = await runSweep(r);
    assert.deepEqual(res.wouldRemove.map((p) => path.basename(p)), ['idle']);
    assert.deepEqual(res.removed, []);
    assert.ok(fs.existsSync(a), 'the worktree is still there');
    assert.match(text(res), /worktrees=report-only branches=report-only/);
    assert.match(text(res), /WOULD remove .*idle/);
    assert.match(text(res), /branches: 0 would be pruned/);
  } finally { rm(r.base); }
});

test('whole sweep, --remove: removes only the idle, clean, pushed worktree; never forces; keeps dirty, unpushed, fresh and ignored-file worktrees', async () => {
  const r = makeRepo();
  try {
    const idle = addWt(r, 'idle'); const dirty = addWt(r, 'dirty', { dirty: true }); const unpushed = addWt(r, 'unpushed', { push: false });
    const fresh = addWt(r, 'fresh', { days: 0 }); const untr = addWt(r, 'untr', { untracked: true }); const ign = addWt(r, 'ign', { ignoredFile: true });
    const { res } = await runSweep(r, { remove: true });
    assert.deepEqual(res.removed.map((p) => path.basename(p)), ['idle']);
    assert.ok(!fs.existsSync(idle));
    for (const p of [dirty, unpushed, fresh, untr, ign]) assert.ok(fs.existsSync(p), `${path.basename(p)} kept`);
    assert.deepEqual(res.reports.map((x) => [path.basename(x.path), x.kind]).sort(), [['dirty', 'dirty'], ['ign', 'blocked'], ['unpushed', 'unpushed'], ['untr', 'dirty']]);
    assert.match(text(res), /worktrees=LIVE .--remove. branches=report-only/);
    assert.ok(text(res).endsWith(DONE_LINE));
    assert.ok(fs.existsSync(path.join(r.repo, 'a.txt')), 'the shared checkout is untouched');
  } finally { rm(r.base); }
});

test('whole sweep: a protected worktree and the shared checkout are never touched, however idle', async () => {
  const r = makeRepo();
  try {
    const prot = addWt(r, 'main-tools');
    const { res } = await runSweep(r, { remove: true });
    assert.deepEqual(res.removed, []);
    assert.ok(fs.existsSync(prot));
    assert.match(text(res), /skip .*main-tools.*protected list/);
    assert.ok(fs.existsSync(r.repo));
  } finally { rm(r.base); }
});

test('whole sweep: an out-of-tree worktree is covered', async () => {
  const r = makeRepo();
  try {
    const out = path.join(r.base, 'elsewhere');
    r.git(['worktree', 'add', '-q', '-b', 'wip/out', out, 'origin/main']);
    fs.writeFileSync(path.join(out, 'o.txt'), 'o'); sh(out, ['add', '-A']);
    sh(out, ['commit', '-q', '-m', 'o'], { GIT_COMMITTER_DATE: old(10).toISOString() }); sh(out, ['push', '-q', 'origin', 'wip/out']);
    const t = old(10); for (const f of ['a.txt', 'o.txt', '.git']) fs.utimesSync(path.join(out, f), t, t);
    const { res } = await runSweep(r, { remove: true });
    assert.deepEqual(res.removed.map((p) => path.basename(p)), ['elsewhere']);
  } finally { rm(r.base); }
});

test('whole sweep: a detached worktree needs HEAD in origin/main; a detached one on an unpushed commit is reported', async () => {
  const r = makeRepo();
  try {
    const det = path.join(r.repo, '.worktrees', 'det');
    r.git(['worktree', 'add', '-q', '--detach', det, 'origin/main']);
    const det2 = path.join(r.repo, '.worktrees', 'det2');
    r.git(['worktree', 'add', '-q', '--detach', det2, 'origin/main']);
    fs.writeFileSync(path.join(det2, 'x.txt'), 'x'); sh(det2, ['add', '-A']); sh(det2, ['commit', '-q', '-m', 'x'], { GIT_COMMITTER_DATE: old(10).toISOString() });
    for (const w of [det, det2]) { const t = old(10); for (const f of fs.readdirSync(w)) if (f !== '.git' || true) fs.utimesSync(path.join(w, f), t, t); }
    const { res } = await runSweep(r, { remove: true });
    assert.deepEqual(res.removed.map((p) => path.basename(p)), ['det']);
    assert.deepEqual(res.reports.map((x) => [path.basename(x.path), x.kind]), [['det2', 'unpushed']]);
  } finally { rm(r.base); }
});

test('report arm (t/1597): an agent with 3 worktrees is reported to the owner and the TL once; nothing is deleted for it', async () => {
  const r = makeRepo();
  try {
    const owners = { w1: 'agent-a', w2: 'agent-a', w3: 'agent-a', w4: 'agent-b' };
    for (const n of Object.keys(owners)) addWt(r, n, { days: 0 });
    const sent = [];
    const notify = async (to, body) => { sent.push({ to, body }); return true; };
    const first = await runSweep(r, { owners, notify });
    assert.deepEqual(first.res.over.map((o) => [o.owner, o.paths.length]), [['agent-a', 3]]);
    assert.deepEqual(sent.map((s) => s.to).sort(), ['agent-a', TECH_LEAD].sort());
    assert.match(sent[0].body, /more than 2 worktrees/);
    assert.deepEqual(first.res.removed, []);
    sent.length = 0;
    await runSweep(r, { owners, notify, state: first.saved });
    assert.equal(sent.length, 0, 'no repeat on the same state');
    const noNotify = await runSweep(r, { owners });
    assert.equal(noNotify.res.over.length, 1);
    assert.match(text(noNotify.res), /WARN agent agent-a has more than 2 worktrees/);
  } finally { rm(r.base); }
});

test('reports to the owner go out once per state change, only with a notify, and an unconfirmed send is retried', async () => {
  const r = makeRepo();
  try {
    addWt(r, 'dirty', { dirty: true });
    const sent = []; let ok = false;
    const notify = async (to, body) => { sent.push({ to, body }); return ok; };
    const a = await runSweep(r, { owners: { dirty: 'agent-d' }, notify });
    assert.equal(sent.length, 1); assert.equal(sent[0].to, 'agent-d');
    assert.match(sent[0].body, /dirty/);
    assert.equal(a.saved[Object.keys(a.saved).find((k) => k.includes('dirty'))], undefined, 'unconfirmed: not recorded');
    ok = true; sent.length = 0;
    const b = await runSweep(r, { owners: { dirty: 'agent-d' }, notify, state: a.saved });
    assert.equal(sent.length, 1, 'retried');
    sent.length = 0;
    await runSweep(r, { owners: { dirty: 'agent-d' }, notify, state: b.saved });
    assert.equal(sent.length, 0, 'same state: no repeat');
    const none = await runSweep(r, { owners: { dirty: 'agent-d' } });
    assert.match(text(none.res), /no --notify/);
    const noOwner = await runSweep(r, { owners: {}, notify });
    assert.match(text(noOwner.res), /no recorded owner, so nothing was sent/);
  } finally { rm(r.base); }
});

test('branch prune: report-only lists, --prune-branches deletes a merged branch, keeps a checked-out and an unpushed one', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'merged-b', 'origin/main']);
    r.git(['checkout', '-q', '-b', 'unpushed-b']); fs.writeFileSync(path.join(r.repo, 'u.txt'), 'u'); r.git(['add', '-A']); r.git(['commit', '-q', '-m', 'u']); r.git(['checkout', '-q', 'main']);
    const later = Date.now() + 7 * DAY_MS;   // merged-b was created just now: a week on it is old enough
    const a = await runSweep(r, { nowMs: later });
    assert.deepEqual(a.res.wouldPrune, ['merged-b']);
    assert.ok(r.git(['branch', '--list', 'merged-b']).includes('merged-b'));
    const noFlag = await runSweep(r, { remove: true, nowMs: later });   // before any extra worktree exists, so --remove has nothing to remove
    assert.deepEqual(noFlag.res.pruned, [], '--remove alone prunes no branch');
    assert.ok(r.git(['branch', '--list', 'merged-b']).includes('merged-b'));
    const held = addWt(r, 'held', { days: 0 });
    const b = await runSweep(r, { pruneBranches: true, nowMs: later });
    assert.deepEqual(b.res.pruned, ['merged-b']);
    assert.deepEqual(b.res.removed, [], '--prune-branches alone removes no worktree');
    const left = r.git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(Boolean);
    assert.ok(left.includes('unpushed-b') && left.includes('wip/held') && left.includes('main') && !left.includes('merged-b'));
    assert.ok(fs.existsSync(held));
    assert.match(text(b.res), /WARN branch unpushed-b kept: no upstream and not merged/);
  } finally { rm(r.base); }
});

test('scanTree: newest mtime, nested repos and links; a spent deadline is partial (fail closed)', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 't1594-scan-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 't1594-out-'));
  try {
    fs.mkdirSync(path.join(d, 'sub', 'inner'), { recursive: true });
    fs.writeFileSync(path.join(d, 'sub', 'f.txt'), 'f');
    fs.writeFileSync(path.join(d, '.git'), 'gitdir: x');
    fs.mkdirSync(path.join(d, 'node_modules')); fs.writeFileSync(path.join(d, 'node_modules', 'n.txt'), 'n');
    const t = new Date(Date.now() - 5 * DAY_MS); fs.utimesSync(path.join(d, 'sub', 'f.txt'), t, t);
    const r1 = scanTree(d);
    assert.ok(Math.abs(r1.newestMs - t.getTime()) < 2000);
    assert.deepEqual([r1.nested, r1.links, r1.partial, r1.error], [[], [], false, null]);
    fs.writeFileSync(path.join(d, 'sub', 'inner', '.git'), 'gitdir: y');
    assert.equal(scanTree(d).nested.length, 1);
    fs.symlinkSync(outside, path.join(d, 'sub', 'lnk'), 'junction');
    assert.equal(scanTree(d).links.length, 1);
    const late = scanTree(d, { deadlineMs: Date.now() - 1000 });
    assert.equal(late.partial, true); assert.equal(late.newestMs, null);
  } finally { rm(d); rm(outside); }
});

test('adminName reads the worktree .git file; an unreadable one is null', () => {
  assert.equal(adminName('/w', () => 'gitdir: C:/repo/.git/worktrees/t1594\n'), 't1594');
  assert.equal(adminName('/w', () => { throw new Error('x'); }), null);
  assert.equal(adminName('/w', () => 'nonsense'), null);
});

test('main: refuses when the running copy is not origin/main\'s, and when the fetch fails; removes nothing', async () => {
  const out = []; const err = [];
  const bad = await main([], { currency: () => ({ ok: false, reason: 'differs', detail: 'x' }), log: (l) => out.push(l), errLog: (l) => err.push(l) });
  assert.equal(bad, 1); assert.match(out.join('\n'), /"refused":"differs"/);
  const noFetch = await main([], {
    currency: () => ({ ok: true, mainSha: 'abc1234', paths: [] }),
    makeGit: () => () => { const e = new Error('no network'); e.stderr = 'no network'; throw e; },
    log: (l) => out.push(l), errLog: (l) => err.push(l),
  });
  assert.equal(noFetch, 1); assert.match(err.join('\n'), /fetch of origin failed/); assert.match(out.join('\n'), /"fetch_failed"/);
  assert.equal(await main(['--force'], { log: () => {}, errLog: () => {} }), 1);
});

test('removal is plain `git worktree remove <path>`: never --force, and no other destructive git call is made', async () => {
  const r = makeRepo();
  try {
    const idle = addWt(r, 'idle');
    const calls = [];
    const git = (args) => { calls.push(args.join(' ')); return r.git(args); };
    const pre = await sweep({ remove: false, idleDays: 3, git: r.git, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs: Date.now(), ownerOf: () => '', readState: () => ({}), writeState: () => {} });
    await sweep({ confirm: pre.listSha, remove: true, idleDays: 3, git, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs: Date.now(), ownerOf: () => '', readState: () => ({}), writeState: () => {}, writeRecovery: () => 'memory:recovery' });
    const slash = (s) => s.replace(/\\/g, '/').toLowerCase();
    assert.ok(calls.some((c) => slash(c) === slash(`worktree remove ${idle}`)), calls.join('\n'));
    assert.ok(!calls.some((c) => /--force|\s-f(\s|$)|reset|clean|stash|checkout/.test(c)), 'no force or other destructive call');
  } finally { rm(r.base); }
});

test('the scan budget is per worktree (counted from the scan, not from the sweep start), and a scan failure is named as such', () => {
  const r = makeRepo();
  try {
    const wt = addWt(r, 'budget');
    const seen = [];
    const scan = (p, { deadlineMs }) => { seen.push(deadlineMs); return { newestMs: Date.now(), nested: [], links: [], partial: false, error: null }; };
    const entry = parseWorktrees(r.git(['worktree', 'list', '--porcelain'])).find((w) => w.path.replace(/\\/g, '/').endsWith('/budget'));
    gatherFacts(entry, { git: r.git, mainRoot: r.repo, scan });
    gatherFacts(entry, { git: r.git, mainRoot: r.repo, scan });
    assert.ok(seen.every((d) => d > Date.now() + SCAN_BUDGET_MS - 60_000), 'each scan gets a fresh budget');
    void wt;
  } finally { rm(r.base); }
  assert.match(ev({ scanError: 'EACCES', newestMs: null }).reason, /file scan failed \(EACCES\)/);
  assert.match(ev({ scanPartial: true, newestMs: null }).reason, /time budget/);
});

// A branch whose upstream is gone: push it, then delete the remote branch and prune the tracking ref.
function goneBranch(r, name) {
  r.git(['checkout', '-q', '-b', name]); fs.writeFileSync(path.join(r.repo, `${name}.txt`), name); r.git(['add', '-A']); r.git(['commit', '-q', '-m', name]);
  r.git(['push', '-q', '-u', 'origin', name]); r.git(['checkout', '-q', 'main']);
  sh(r.origin, ['branch', '-D', name]); r.git(['fetch', '-q', '--prune', 'origin']);
  return r.git(['rev-parse', name]).trim();
}

test('gone-upstream branches: deleted only when a PR at the exact tip is MERGED; otherwise kept and reported ONCE; a failed read fails closed', async () => {
  const r = makeRepo();
  try {
    const shaMerged = goneBranch(r, 'gone-merged'); goneBranch(r, 'gone-lost'); goneBranch(r, 'gone-unread');
    const sent = [];
    const notify = async (to, body) => { sent.push({ to, body }); return true; };
    const mergedAtTip = (branch, sha) => (branch === 'gone-merged' ? sha === shaMerged : branch === 'gone-lost' ? false : null);
    const live = await runSweep(r, { pruneBranches: true, mergedAtTip, notify });
    assert.deepEqual(live.res.pruned, ['gone-merged']);
    const left = r.git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(Boolean);
    assert.ok(left.includes('gone-lost') && left.includes('gone-unread') && !left.includes('gone-merged'));
    assert.match(text(live.res), /WARN branch gone-lost \(\w+\) kept: .*only copy of the work/);
    assert.match(text(live.res), /WARN branch gone-unread kept: .*merged-PR check could not be read/);
    const tl = sent.filter((s) => s.to === TECH_LEAD);
    assert.equal(tl.length, 1); assert.match(tl[0].body, /gone-lost/); assert.doesNotMatch(tl[0].body, /gone-unread/);
    sent.length = 0;
    const again = await runSweep(r, { pruneBranches: true, mergedAtTip, notify, state: live.saved });
    assert.equal(sent.filter((s) => /gone-lost/.test(s.body)).length, 0, 'reported once');
    assert.match(text(again.res), /branch gone-lost kept \(reported earlier\)/);
    assert.doesNotMatch(text(again.res), /WARN branch gone-lost/);
    const dry = await runSweep(r, { mergedAtTip });
    assert.deepEqual(dry.res.pruned, []);
  } finally { rm(r.base); }
});

test('a squash-merged branch\'s false "unpushed": a MERGED PR at its exact HEAD makes it pushed (removable when clean and idle); dirty is still only reported; a failed read keeps it with a WARN, no owner ping', async () => {
  const r = makeRepo();
  try {
    const clean = addWt(r, 'sq-clean', { push: false }); const dirty = addWt(r, 'sq-dirty', { push: false, dirty: true }); const unk = addWt(r, 'sq-unk', { push: false });
    const real = addWt(r, 'sq-real', { push: false });
    const mergedAtTip = (branch) => (branch === 'wip/sq-clean' || branch === 'wip/sq-dirty' ? true : branch === 'wip/sq-real' ? false : null);
    const sent = [];
    const notify = async (to, body) => { sent.push({ to, body }); return true; };
    const owners = { 'sq-clean': 'o1', 'sq-dirty': 'o2', 'sq-unk': 'o3', 'sq-real': 'o4' };
    const { res } = await runSweep(r, { remove: true, mergedAtTip, notify, owners });
    assert.deepEqual(res.removed.map((p) => path.basename(p)), ['sq-clean']);
    assert.match(text(res), /removed .*sq-clean.*a PR at its HEAD is MERGED/);
    assert.ok(fs.existsSync(dirty) && fs.existsSync(unk) && fs.existsSync(real) && !fs.existsSync(clean));
    assert.deepEqual(res.reports.map((x) => [path.basename(x.path), x.kind]).sort(), [['sq-dirty', 'dirty'], ['sq-real', 'unpushed']]);
    assert.deepEqual(sent.filter((s) => s.to !== TECH_LEAD).map((s) => s.to).sort(), ['o2', 'o4'], 'no owner ping for the merged one or the unreadable one');
    assert.match(text(res), /WARN skip .*sq-unk.*whether HEAD is on origin could not be read/);
  } finally { rm(r.base); }
});

test('worktrees with no recorded owner are reported to the TL by name, once per state change (no owner is guessed)', async () => {
  const r = makeRepo();
  try {
    addWt(r, 'noown-b', { days: 0 }); addWt(r, 'noown-a', { days: 0 }); addWt(r, 'owned', { days: 0 });
    const sent = [];
    const notify = async (to, body) => { sent.push({ to, body }); return true; };
    const owners = { owned: 'someone' };
    const first = await runSweep(r, { owners, notify });
    assert.equal(sent.length, 1); assert.equal(sent[0].to, TECH_LEAD);
    assert.match(sent[0].body, /2 worktree\(s\) have NO recorded owner.*noown-a, noown-b/);
    assert.doesNotMatch(sent[0].body, /owned\b(?!,)/);
    sent.length = 0;
    await runSweep(r, { owners, notify, state: first.saved });
    assert.equal(sent.length, 0, 'same set: no repeat');
    addWt(r, 'noown-c', { days: 0 });
    await runSweep(r, { owners, notify, state: first.saved });
    assert.equal(sent.length, 1, 'a changed set reports again'); assert.match(sent[0].body, /noown-c/);
    sent.length = 0;
    const none = await runSweep(r, { owners });
    assert.equal(sent.length, 0); assert.match(text(none.res), /no recorded owner.*noown-a/);
    const unconfirmed = await runSweep(r, { owners, notify: async () => false });
    assert.equal(unconfirmed.saved.unowned, undefined, 'an unconfirmed report is not recorded');
    assert.match(text(unconfirmed.res), /WARN the unowned-worktree report to the TL was not confirmed/);
  } finally { rm(r.base); }
});

test('mergedAtTipFn: true only for a merged PR whose head is exactly the sha; false otherwise; a gh failure or junk is null; cached', () => {
  let calls = 0; const argsSeen = [];
  const ok = mergedAtTipFn(null, { ghRun: (args) => { calls++; argsSeen.push(args); return JSON.stringify([{ headRefOid: 'aaa' }, { headRefOid: 'bbb' }]); } });
  assert.equal(ok('b1', 'bbb'), true);
  assert.equal(ok('b1', 'bbb'), true); assert.equal(calls, 1, 'cached');
  assert.equal(ok('b1', 'ccc'), false);
  assert.deepEqual(argsSeen[0].slice(0, 6), ['pr', 'list', '--head', 'b1', '--state', 'merged']);
  assert.equal(mergedAtTipFn(null, { ghRun: () => { throw new Error('gh: not logged in'); } })('b', 'x'), null);
  assert.equal(mergedAtTipFn(null, { ghRun: () => 'not json' })('b', 'x'), null);
  assert.equal(mergedAtTipFn(null, { ghRun: () => '{}' })('b', 'x'), null);
});

test('the branch summary says "pruned" only for --prune-branches and "would be pruned" otherwise (--remove does not change it)', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'merged-s', 'origin/main']);
    const later = Date.now() + 7 * DAY_MS;   // merged-s was created just now: a week on it is old enough to prune
    assert.match(text((await runSweep(r, { nowMs: later })).res), /branches: 1 would be pruned/);
    assert.match(text((await runSweep(r, { remove: true, nowMs: later })).res), /branches: 1 would be pruned/);
    assert.match(text((await runSweep(r, { pruneBranches: true, nowMs: later })).res), /branches: 1 pruned/);
  } finally { rm(r.base); }
});

test('an unconfirmed gone-branch report to the TL is not recorded, so it is sent again next run', async () => {
  const r = makeRepo();
  try {
    goneBranch(r, 'gone-lost');
    const sent = [];
    let ok = false;
    const notify = async (to, body) => { sent.push({ to, body }); return ok; };
    const first = await runSweep(r, { mergedAtTip: () => false, notify });
    assert.equal(first.saved['branch:gone-lost'], undefined, 'not recorded');
    assert.match(text(first.res), /WARN the gone-branch report to the TL was not confirmed/);
    ok = true; sent.length = 0;
    const second = await runSweep(r, { mergedAtTip: () => false, notify, state: first.saved });
    assert.equal(sent.filter((s) => /gone-lost/.test(s.body)).length, 1, 'retried');
    assert.ok(second.saved['branch:gone-lost']);
  } finally { rm(r.base); }
});

test('the unowned-worktree names are reported sorted, whatever order git lists them in', async () => {
  const r = makeRepo();
  try {
    addWt(r, 'zeta', { days: 0 }); addWt(r, 'alpha', { days: 0 }); addWt(r, 'mid', { days: 0 });
    const reversing = (args) => {
      const out = r.git(args);
      if (args[0] === 'worktree' && args[1] === 'list') return out.trim().split(/\n\n/).reverse().join('\n\n') + '\n\n';
      return out;
    };
    const sent = [];
    const res = await sweep({ remove: false, notify: async (to, body) => { sent.push(body); return true; }, idleDays: 3, git: reversing, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs: Date.now(), ownerOf: () => '', readState: () => ({}), writeState: () => {} });
    void res;
    assert.match(sent[0], /alpha, mid, zeta/);
  } finally { rm(r.base); }
});

// The shared checkout is moved off main and a worktree takes main: the 2026-12-08 drift shape.
function strayMain(r, { ahead = 0 } = {}) {
  r.git(['checkout', '-q', '-b', 'shared-stray']);
  const wt = path.join(r.repo, '.worktrees', 'holds-main');
  r.git(['worktree', 'add', '-q', wt, 'main']);
  for (let i = 0; i < ahead; i++) { fs.writeFileSync(path.join(wt, `ahead${i}.txt`), 'x'); sh(wt, ['add', '-A']); sh(wt, ['commit', '-q', '-m', `ahead ${i}`]); }
  return wt;
}

test('main holder (TL p/9#1501): a worktree other than the shared checkout on the branch main is reported with its commits ahead, to the owner and the DevOps Lead once per state change; nothing is changed', async () => {
  const r = makeRepo();
  try {
    const wt = strayMain(r, { ahead: 2 });
    const sent = [];
    const notify = async (to, body) => { sent.push({ to, body }); return true; };
    const first = await runSweep(r, { owners: { 'holds-main': 'owner-1' }, notify, remove: true });
    assert.deepEqual(first.res.mainHolders.map((m) => [path.basename(m.path), m.ahead, m.owner]), [['holds-main', 2, 'owner-1']]);
    assert.match(text(first.res), /WARN .*holds-main holds the branch main but is not the shared checkout \(2 commit\(s\) ahead of origin\/main\)/);
    assert.deepEqual(sent.map((s) => s.to).sort(), ['owner-1', DEVOPS_LEAD].sort());
    assert.match(sent[0].body, /2 commit\(s\) ahead of origin\/main/);
    assert.ok(fs.existsSync(wt), 'nothing is removed or moved');
    assert.equal(r.git(['-C', wt, 'rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'main');
    sent.length = 0;
    await runSweep(r, { owners: { 'holds-main': 'owner-1' }, notify, state: first.saved });
    assert.equal(sent.length, 0, 'same state: not repeated');
    sh(wt, ['commit', '-q', '--allow-empty', '-m', 'one more']);
    const third = await runSweep(r, { owners: { 'holds-main': 'owner-1' }, notify, state: first.saved });
    assert.equal(sent.length, 2, 'a changed HEAD is a state change');
    assert.match(sent[0].body, /3 commit\(s\) ahead/);
    assert.equal(third.res.mainHolders[0].ahead, 3);
  } finally { rm(r.base); }
});

test('main holder: no owner means only the Lead is pinged; an unconfirmed report is retried; without --notify it is a WARN line only; the shared checkout on main is NOT flagged', async () => {
  const r = makeRepo();
  try {
    const clean = await runSweep(r, { notify: async () => true });
    assert.deepEqual(clean.res.mainHolders, [], 'the shared checkout itself on main is fine');
    assert.doesNotMatch(text(clean.res), /holds the branch main/);
    strayMain(r);
    const sent = [];
    const none = await runSweep(r, { owners: {}, notify: async (to, body) => { if (/holds the branch MAIN/.test(body)) sent.push(to); return true; } });
    assert.deepEqual(sent, [DEVOPS_LEAD], 'no owner: only the Lead (the TL gets the separate unowned-worktrees report)');
    const noPing = await runSweep(r, { owners: {} });
    assert.equal(noPing.res.mainHolders.length, 1);
    assert.match(text(noPing.res), /WARN .*holds the branch main/);
    const bad = await runSweep(r, { owners: { 'holds-main': 'o' }, notify: async () => false });
    assert.equal(bad.saved[Object.keys(bad.saved).find((k) => k.startsWith('mainholder:'))], undefined, 'unconfirmed: not recorded');
    assert.match(text(bad.res), /main-holder report for .* was not confirmed/);
    void none;
  } finally { rm(r.base); }
});

test('main holder: no --notify means no send attempt and no failure noise; an unreadable ahead count is said so; once the worktree is off main the state clears and a return pings again', async () => {
  const r = makeRepo();
  try {
    const wt = strayMain(r, { ahead: 1 });
    const quiet = await runSweep(r, { owners: { 'holds-main': 'o' } });
    assert.doesNotMatch(text(quiet.res), /notify .* failed|not confirmed/, 'no notify function: nothing is attempted');
    const unreadable = await sweep({
      remove: false, notify: null, idleDays: 3, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs: Date.now(), ownerOf: () => '', readState: () => ({}), writeState: () => {},
      git: (args) => { if (args[0] === 'rev-list' && args[1] === '--count') throw new Error('bad object'); return r.git(args); },
    });
    assert.equal(unreadable.mainHolders[0].ahead, null);
    assert.match(unreadable.lines.join('\n'), /its commits ahead of origin\/main could not be read/);
    const sent = [];
    const notify = async (to, body) => { sent.push(body); return true; };
    const first = await runSweep(r, { owners: { 'holds-main': 'o' }, notify });
    assert.ok(Object.keys(first.saved).some((k) => k.startsWith('mainholder:')));
    sh(wt, ['switch', '--detach', 'origin/main']);   // the owner moves it off main
    const fixed = await runSweep(r, { owners: { 'holds-main': 'o' }, notify, state: first.saved });
    assert.ok(!Object.keys(fixed.saved).some((k) => k.startsWith('mainholder:')), 'the state clears once it is off main');
    assert.equal(fixed.res.mainHolders.length, 0);
    sent.length = 0;
    sh(wt, ['switch', 'main']);   // it goes back on main with the SAME head: a new episode
    await runSweep(r, { owners: { 'holds-main': 'o' }, notify, state: fixed.saved });
    assert.equal(sent.length, 2, 'a return to main pings again, even at the same head');
  } finally { rm(r.base); }
});

test('t/1594#7 whole sweep: a brand-new commit-less branch at origin/main is NOT pruned (live flag), and is a week later', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'fresh-b', 'origin/main']);
    const now = await runSweep(r, { pruneBranches: true });
    assert.deepEqual(now.res.pruned, [], 'nothing is deleted: the branch was just created');
    assert.ok(r.git(['branch', '--list', 'fresh-b']).includes('fresh-b'));
    assert.deepEqual(now.res.wouldPrune, []);
    const week = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS });
    assert.deepEqual(week.res.pruned, ['fresh-b']);
  } finally { rm(r.base); }
});

test('t/1594#8 whole sweep: when git cannot say which branches are merged, the whole branch pass stops: NOTHING is pruned even with --prune-branches, and it says so', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'would-be-pruned', 'origin/main']);
    const failing = (args) => { if (args.includes('--merged')) throw Object.assign(new Error('x'), { stderr: 'fatal: malformed object name' }); return r.git(args); };
    const out = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, git: failing });
    assert.deepEqual(out.res.pruned, []);
    assert.deepEqual(out.res.wouldPrune, []);
    assert.match(text(out.res), /WARN the branch pass could not run \(fatal: malformed object name\); no branch was touched/);
    assert.ok(r.git(['branch', '--list', 'would-be-pruned']).includes('would-be-pruned'));
    const control = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS });
    assert.deepEqual(control.res.pruned, ['would-be-pruned'], 'control: with a working git the same branch goes');
  } finally { rm(r.base); }
});

test('t/1594#7 whole sweep: a merged branch whose reflog cannot be read is kept with a WARN, never pruned', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'no-reflog-b', 'origin/main']);
    const noReflog = (args) => { if (args[0] === 'reflog') throw new Error('fatal: no reflog'); return r.git(args); };
    const out = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, git: noReflog });
    assert.deepEqual(out.res.pruned, []);
    assert.match(text(out.res), /WARN branch no-reflog-b kept: merged into origin\/main, but the branch's age could not be read/);
  } finally { rm(r.base); }
});

test('t/1594#7 branchBornMs reads the OLDEST of several reflog entries, not the newest', () => {
  const r = makeRepo();
  try {
    sh(r.repo, ['branch', 'moved-b', 'origin/main'], { GIT_COMMITTER_DATE: new Date(ago(30)).toISOString() });
    const other = sh(r.repo, ['commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'x']).trim();   // a different commit, so the move is really logged
    sh(r.repo, ['update-ref', '-m', 'moved later', 'refs/heads/moved-b', other], { GIT_COMMITTER_DATE: new Date(ago(1)).toISOString() });
    const log = r.git(['reflog', 'show', '--date=unix', '--format=%gd', 'refs/heads/moved-b']).trim().split('\n');
    assert.ok(log.length >= 2, `two reflog entries: ${log.join(' | ')}`);
    assert.equal(branchBornMs(r.git, 'moved-b'), Math.floor(ago(30) / 1000) * 1000, 'the creation entry (30 days ago), not the move (1 day ago)');
  } finally { rm(r.base); }
});

test('t/1594#7 whole sweep: the idle days decide the branch age rule too: a branch a week old is pruned at 3 idle days and kept at 10', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'week-old', 'origin/main']);
    const week = Date.now() + 7 * DAY_MS;
    const kept = await runSweep(r, { pruneBranches: true, nowMs: week, idleDays: 10 });
    assert.deepEqual(kept.res.pruned, [], 'under 10 days old');
    assert.match(text(kept.res), /branches: 0 pruned/);
    const gone = await runSweep(r, { pruneBranches: true, nowMs: week, idleDays: 3 });
    assert.deepEqual(gone.res.pruned, ['week-old']);
  } finally { rm(r.base); }
});

// ---------------- t/1807 (Security, t/1594 condition 1): the recovery list is written, flushed and read back BEFORE any deletion; if it cannot be, nothing is deleted ----------------

const branchesOf = (r) => r.git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(Boolean);

test('t/1807 makeRecoveryWriter: a NEW file next to the log, a header, one tab line per entry, read back; it never overwrites', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1807-'));
  try {
    const w = makeRecoveryWriter({ commonDir: dir, nowMs: Date.UTC(2026, 11, 10, 12, 35, 22, 500) });
    const sha = 'a'.repeat(40);
    const p = w(['branch\tfeat/x\t' + sha, 'worktree\tC:/wt/a\twip/a\t' + 'b'.repeat(40)]);
    assert.equal(path.dirname(p), path.join(dir, 'worktree-sweep'));
    assert.match(path.basename(p), /^idle-2026-12-10T12-35-22-500Z-recovery\.txt$/);
    const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
    assert.match(lines[0], /^# t\/1807 recovery list, written BEFORE any deletion/);
    assert.deepEqual(lines.slice(1), ['branch\tfeat/x\t' + sha, 'worktree\tC:/wt/a\twip/a\t' + 'b'.repeat(40)]);
    assert.throws(() => w(['branch\ty\t' + sha]), /EEXIST|exists/i, 'the same run time never overwrites an earlier recovery file');
    assert.deepEqual(fs.readFileSync(p, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).length, 2, 'the first file is untouched');
  } finally { rm(dir); }
});

test('t/1807 makeRecoveryWriter: a failed write, a failed flush, a failed read-back and a read-back that differs all THROW', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1807-'));
  try {
    const entries = ['branch\ta\t' + 'c'.repeat(40), 'branch\tb\t' + 'd'.repeat(40)];
    const mk = (over) => makeRecoveryWriter({ commonDir: dir, nowMs: Date.now() + Math.floor(Math.random() * 1e6), fsx: { ...fs, ...over } });
    assert.throws(() => mk({ writeSync: () => { throw new Error('disk full'); } })(entries), /disk full/);
    assert.throws(() => mk({ fsyncSync: () => { throw new Error('flush failed'); } })(entries), /flush failed/);
    assert.throws(() => mk({ readSync: () => { throw new Error('read failed'); } })(entries), /read failed/);
    const reads = (text) => ({ fstatSync: () => ({ size: 4096 }), readSync: (fd, buf) => { buf.write(text); return Buffer.byteLength(text); } });
    assert.throws(() => mk(reads('# h\nbranch\ta\t' + 'c'.repeat(40) + '\n'))(entries), /read back with 1 line\(s\), expected 2/);
    assert.throws(() => mk(reads('# h\nbranch\ta\t' + 'c'.repeat(40) + '\nbranch\tb\t' + 'e'.repeat(40) + '\n'))(entries), /different text/);
  } finally { rm(dir); }
});

test('t/1807 a live --prune-branches: the recovery list holds the planned branch with its FULL sha, and it is written BEFORE the first deletion', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'merged-b', 'origin/main']);
    const fullSha = r.git(['rev-parse', 'merged-b']).trim();
    const calls = [];
    const git = (args) => { calls.push(args.join(' ')); return r.git(args); };
    let deletedAtWrite = null; let written = null;
    const writeRecovery = (entries) => { written = entries; deletedAtWrite = calls.filter((c) => /^branch -D|^worktree remove/.test(c)).length; return 'memory:recovery'; };
    const out = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, git, writeRecovery });
    assert.deepEqual(written, ['branch\tmerged-b\t' + fullSha]);
    assert.match(fullSha, /^[0-9a-f]{40}$/);
    assert.equal(deletedAtWrite, 0, 'nothing was deleted when the list was written');
    assert.deepEqual(out.res.pruned, ['merged-b']);
    assert.ok(calls.some((c) => c === 'branch -D merged-b'));
    assert.equal(out.res.recovery, 'memory:recovery');
    assert.match(text(out.res), /recovery list written before any deletion: memory:recovery \(0 worktree\(s\), 1 branch\(es\)\)/);
    assert.match(text(out.res), /branches: 1 pruned, /);
    assert.ok(!branchesOf(r).includes('merged-b'));
  } finally { rm(r.base); }
});

test('t/1807 a live --remove: the recovery list names the worktree, its branch and HEAD sha, BEFORE it is removed; the order is worktrees then branches in one list', async () => {
  const r = makeRepo();
  try {
    const wt = addWt(r, 'idle', { days: 10 });
    r.git(['branch', 'merged-b', 'origin/main']);
    const calls = [];
    const git = (args) => { calls.push(args.join(' ')); return r.git(args); };
    let removedAtWrite = null; let written = null;
    const writeRecovery = (entries) => { written = entries; removedAtWrite = calls.filter((c) => /^branch -D|^worktree remove/.test(c)).length; return 'memory:recovery'; };
    const out = await runSweep(r, { remove: true, pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, git, writeRecovery });
    assert.equal(written.length, 2, JSON.stringify(written));
    assert.match(written[0], /^worktree\t.*[\\/]idle\twip\/idle\t[0-9a-f]{40}$/);
    assert.match(written[1], /^branch\tmerged-b\t[0-9a-f]{40}$/);
    assert.equal(removedAtWrite, 0);
    assert.equal(out.res.removed.length, 1);
    assert.ok(!fs.existsSync(wt));
  } finally { rm(r.base); }
});

test('t/1807 a recovery list that CANNOT be written refuses the whole live run: no worktree removed, no branch deleted, refused set, a REFUSED warning and a summary that says 0 pruned', async () => {
  const r = makeRepo();
  try {
    const wt = addWt(r, 'idle', { days: 10 });
    r.git(['branch', 'merged-b', 'origin/main']);
    const calls = [];
    const git = (args) => { calls.push(args.join(' ')); return r.git(args); };
    const out = await runSweep(r, { remove: true, pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, git, writeRecovery: () => { throw new Error('disk full'); } });
    assert.match(out.res.refused, /^recovery_list_failed: disk full$/);
    assert.deepEqual(out.res.removed, []);
    assert.deepEqual(out.res.pruned, []);
    assert.ok(fs.existsSync(wt), 'the worktree is still there');
    assert.ok(branchesOf(r).includes('merged-b'), 'the branch is still there');
    assert.ok(!calls.some((c) => /^branch -D|^worktree remove/.test(c)), 'no destructive git call was made: ' + calls.join(' | '));
    assert.match(text(out.res), /WARN REFUSED: the recovery list could not be written and read back \(disk full\); NOTHING was deleted \(1 worktree\(s\) and 1 branch\(es\) were planned\)/);
    assert.match(text(out.res), /branches: 0 pruned \(REFUSED: 1 planned\), /);
  } finally { rm(r.base); }
});

test('t/1807 a live run with NO recovery writer, or one that returns no path, is refused the same way (fail closed)', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'merged-b', 'origin/main']);
    const none = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, writeRecovery: 'none' });
    assert.match(none.res.refused, /no recovery writer was given/);
    const empty = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, writeRecovery: () => '' });
    assert.match(empty.res.refused, /returned no path/);
    assert.deepEqual([none.res.pruned, empty.res.pruned], [[], []]);
    assert.ok(branchesOf(r).includes('merged-b'));
  } finally { rm(r.base); }
});

test('t/1807 report-only never calls the recovery writer and is never refused; a live run with nothing to delete writes no (empty) recovery file', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'merged-b', 'origin/main']);
    let calls = 0;
    const writeRecovery = () => { calls += 1; return 'x'; };
    const rep = await runSweep(r, { nowMs: Date.now() + 7 * DAY_MS, writeRecovery });
    assert.equal(calls, 0);
    assert.equal(rep.res.refused, null);
    assert.deepEqual(rep.res.wouldPrune, ['merged-b']);
    const nothing = await runSweep(r, { pruneBranches: true, nowMs: Date.now(), writeRecovery });   // the branch is brand new at this clock: nothing qualifies
    assert.equal(calls, 0, 'nothing planned: no recovery file');
    assert.equal(nothing.res.refused, null);
    assert.deepEqual(nothing.res.pruned, []);
  } finally { rm(r.base); }
});

test('t/1807 (Security condition 3) the only-copy keep rule is not widened: an unpushed branch, a gone-upstream branch with no merged PR, and a branch ahead of its upstream are NEVER in the recovery list of a live run', async () => {
  const r = makeRepo();
  try {
    r.git(['checkout', '-q', '-b', 'unpushed-b']); fs.writeFileSync(path.join(r.repo, 'u.txt'), 'u'); r.git(['add', '-A']); r.git(['commit', '-q', '-m', 'u']); r.git(['checkout', '-q', 'main']);
    r.git(['checkout', '-q', '-b', 'gone-b']); fs.writeFileSync(path.join(r.repo, 'g.txt'), 'g'); r.git(['add', '-A']); r.git(['commit', '-q', '-m', 'g']); r.git(['push', '-q', '-u', 'origin', 'gone-b']); r.git(['checkout', '-q', 'main']);
    r.git(['push', '-q', 'origin', '--delete', 'gone-b']); r.git(['fetch', '-q', '--prune', 'origin']);
    r.git(['branch', 'merged-b', 'origin/main']);
    const out = await runSweep(r, { pruneBranches: true, nowMs: Date.now() + 7 * DAY_MS, mergedAtTip: async () => false });
    assert.deepEqual(out.recoveries.flat().map((l) => l.split('\t')[1]), ['merged-b'], 'only the merged branch is planned');
    const left = branchesOf(r);
    assert.ok(left.includes('unpushed-b') && left.includes('gone-b'), 'both only-copy branches survive: ' + left.join(','));
    assert.ok(!left.includes('merged-b'));
  } finally { rm(r.base); }
});

test('t/1807 main() wires the real writer and exits non-zero when the run was refused (source pins: the writer is made from the common dir and the clock; refused returns 1)', () => {
  const src = fs.readFileSync(new URL('./sweep-idle-worktrees.mjs', import.meta.url), 'utf8');
  assert.match(src, /writeRecovery: makeRecoveryWriter\(\{ commonDir, nowMs: now \}\)/);
  assert.match(src, /if \(res\.refused\) \{ errLog\([^\n]*REFUSED[^\n]*\); return 1; \}/);
});

// ---- t/1807, Lead on #6594: a planned deletion without a FULL sha refuses the WHOLE run (a recovery line without one restores nothing) ----

const SHA = (c) => c.repeat(40);
/** A scripted git for sweep(): a main worktree and one idle worktree (optionally with NO HEAD line), and the given branch rows. */
function scriptedGit({ idleHead, rows = '', merged = '' }) {
  const calls = [];
  const porcelain = 'worktree C:/x/main\nHEAD ' + SHA('a') + '\nbranch refs/heads/main\n\nworktree C:/x/.worktrees/idle\n' + (idleHead ? 'HEAD ' + idleHead + '\n' : '') + 'branch refs/heads/wip/idle\n\n';
  const git = (args) => {
    const line = args.join(' '); calls.push(line);
    if (line === 'worktree list --porcelain') return porcelain;
    if (args[0] === 'worktree' && args[1] === 'remove') return '';
    if (args[0] === 'branch' && args[1] === '-D') return '';
    if (args[0] === 'for-each-ref' && line.includes('--merged')) return merged;
    if (args[0] === 'for-each-ref') return rows;
    if (args[0] === 'rev-list') return '0';
    throw new Error('unexpected git call: ' + line);
  };
  return { git, calls };
}
const facts = (wt) => (wt.path.endsWith('/main') ? { ...good(), isMain: true } : { ...good(), branch: 'wip/idle' });
async function sweepScripted({ idleHead, rows, writeRecovery, remove = true, pruneBranches = true }) {
  const g = scriptedGit({ idleHead, rows });
  const pre = await sweep({ remove: false, pruneBranches: false, idleDays: 3, git: scriptedGit({ idleHead, rows }).git, mainRoot: 'C:/x', commonDir: 'C:/x/.git', nowMs: NOW, ownerOf: () => '', factsOf: facts, readState: () => ({}), writeState: () => {}, mergedAtTip: async () => true });
  const res = await sweep({ confirm: pre.listSha, remove, pruneBranches, idleDays: 3, git: g.git, mainRoot: 'C:/x', commonDir: 'C:/x/.git', nowMs: NOW, ownerOf: () => '', factsOf: facts, readState: () => ({}), writeState: () => {}, writeRecovery, mergedAtTip: async () => true });
  return { res, calls: g.calls };
}
const destructive = (calls) => calls.filter((c) => /^worktree remove|^branch -D/.test(c));

test('t/1807 (Lead on #6594) a worktree whose HEAD is empty refuses the WHOLE run before the writer is called: nothing is deleted, no "unknown" line is ever written', async () => {
  let writes = 0;
  const { res, calls } = await sweepScripted({ idleHead: null, writeRecovery: () => { writes += 1; return 'x'; } });
  assert.match(res.refused, /^recovery_list_incomplete: 1 planned deletion\(s\) have no full 40-hex sha, so a recovery line could not restore them: worktree C:\/x\/\.worktrees\/idle$/);
  assert.equal(writes, 0, 'the writer was never called');
  assert.deepEqual(destructive(calls), [], 'nothing was deleted');
  assert.deepEqual(res.removed, []);
  assert.match(text(res), /WARN REFUSED: the recovery list could not be written and read back \(1 planned deletion\(s\) have no full 40-hex sha/);
});

test('t/1807 (Lead on #6594) a branch whose sha is undefined or short refuses the WHOLE run, and a good worktree planned in the same run is NOT removed either', async () => {
  const ct = String(Math.floor((NOW - 10 * DAY_MS) / 1000));
  for (const bad of ['', 'abc1234', 'z'.repeat(40), SHA('b').toUpperCase(), SHA('b') + 'f', 'sha:' + SHA('b'), ' ' + SHA('b')]) {
    let writes = 0;
    const rows = 'feat/x\t' + bad + '\t[gone]\torigin/feat/x\t' + ct;
    const { res, calls } = await sweepScripted({ idleHead: SHA('c'), rows, writeRecovery: () => { writes += 1; return 'x'; } });
    assert.match(res.refused, /^recovery_list_incomplete: 1 planned deletion\(s\) have no full 40-hex sha.*branch feat\/x$/, JSON.stringify(bad) + ' -> ' + res.refused);
    assert.equal(writes, 0);
    assert.deepEqual(destructive(calls), [], 'neither the branch nor the (good) worktree was deleted: ' + calls.join(' | '));
  }
});

test('t/1807 (Lead on #6594) the control: a full lower-case 40-hex sha on both goes through: the writer gets the real shas and the deletions follow', async () => {
  const ct = String(Math.floor((NOW - 10 * DAY_MS) / 1000));
  let got = null;
  const rows = 'feat/x\t' + SHA('d') + '\t[gone]\torigin/feat/x\t' + ct;
  const { res, calls } = await sweepScripted({ idleHead: SHA('c'), rows, writeRecovery: (e) => { got = e; return 'mem'; } });
  assert.equal(res.refused, null);
  assert.deepEqual(got, ['worktree\tC:/x/.worktrees/idle\twip/idle\t' + SHA('c'), 'branch\tfeat/x\t' + SHA('d')]);
  assert.ok(!got.join('\n').includes('unknown'));
  assert.deepEqual(destructive(calls), ['worktree remove C:/x/.worktrees/idle', 'branch -D feat/x']);
});

test('t/1807 (Lead on #6594) several bad entries are all named (up to five) in the refusal, and report-only is never refused for a missing sha', async () => {
  const ct = String(Math.floor((NOW - 10 * DAY_MS) / 1000));
  const rows = ['a', 'b', 'c'].map((n) => n + '/x\t\t[gone]\torigin/' + n + '/x\t' + ct).join('\n');
  const live = await sweepScripted({ idleHead: null, rows, writeRecovery: () => 'x' });
  assert.match(live.res.refused, /^recovery_list_incomplete: 4 planned deletion\(s\) have no full 40-hex sha.*worktree C:\/x\/\.worktrees\/idle; branch a\/x; branch b\/x; branch c\/x$/);
  const rep = await sweepScripted({ idleHead: null, rows, remove: false, pruneBranches: false, writeRecovery: () => { throw new Error('must not be called'); } });
  assert.equal(rep.res.refused, null);
  assert.equal(rep.res.wouldRemove.length, 1);
  assert.equal(rep.res.wouldPrune.length, 3);
});

test('t/1807 (Lead on #6594) the refusal names at most five bad entries and then says "..."', async () => {
  const ct = String(Math.floor((NOW - 10 * DAY_MS) / 1000));
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n) => n + '/x\t\t[gone]\torigin/' + n + '/x\t' + ct).join('\n');
  const { res } = await sweepScripted({ idleHead: SHA('c'), rows, writeRecovery: () => 'x' });
  assert.match(res.refused, /^recovery_list_incomplete: 7 planned deletion\(s\) have no full 40-hex sha, so a recovery line could not restore them: branch a\/x; branch b\/x; branch c\/x; branch d\/x; branch e\/x; \.\.\.$/);
  assert.ok(!/branch f\/x|branch g\/x/.test(res.refused), 'only the first five are named');
  const exactlyFive = await sweepScripted({ idleHead: SHA('c'), rows: ['a', 'b', 'c', 'd', 'e'].map((n) => n + '/x\t\t[gone]\torigin/' + n + '/x\t' + ct).join('\n'), writeRecovery: () => 'x' });
  assert.ok(!/\.\.\.$/.test(exactlyFive.res.refused), 'five is not truncated: ' + exactlyFive.res.refused);
});

test('t/1807 (CodeQL js/file-system-race) the recovery list is read back through the SAME descriptor that wrote it, never again by path: readFileSync is never called, and a file swapped in at the path after the write is not what is verified', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1807-fd-'));
  try {
    const entries = ['branch\ta\t' + 'c'.repeat(40)];
    const calls = [];
    const fsx = { ...fs, readFileSync: (...a) => { calls.push('readFileSync'); return fs.readFileSync(...a); }, readSync: (...a) => { calls.push('readSync'); return fs.readSync(...a); },
      closeSync: (fd) => { calls.push('closeSync'); fs.closeSync(fd); } };
    const p = makeRecoveryWriter({ commonDir: dir, nowMs: Date.UTC(2026, 11, 10, 15, 0, 0), fsx })(entries);
    assert.ok(!calls.includes('readFileSync'), 'no read by path: ' + calls.join(','));
    assert.ok(calls.indexOf('readSync') >= 0 && calls.indexOf('readSync') < calls.indexOf('closeSync'), 'the read happens on the open descriptor, before it is closed');
    assert.match(fs.readFileSync(p, 'utf8'), /branch\ta\t/);
    // a swap at the path after the write must not change what was verified: the writer returns a path whose file is the one it wrote
    const swapped = { ...fs, fsyncSync: (fd) => { fs.fsyncSync(fd); } };
    const q = makeRecoveryWriter({ commonDir: dir, nowMs: Date.UTC(2026, 11, 10, 15, 0, 1), fsx: swapped })(entries);
    assert.equal(fs.readFileSync(q, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).join('|'), entries.join('|'));
  } finally { rm(dir); }
});

// ---------------- t/1847 (TL p/9#1573, Lead p/233#990): the --confirm gate. A live run deletes only a candidate list whose sha256 a person read. ----------------

const LIVE_SHA = /candidate list sha256: ([0-9a-f]{64}) \((\d+) deletion\(s\)/;

test('t/1847 every run prints the candidate list sha256; the report-only and the live run over the same candidates print the SAME one, in any order of discovery', async () => {
  const r = makeRepo();
  try {
    addWt(r, 'idle');
    const rep = await runSweep(r, { confirm: null });
    const m = LIVE_SHA.exec(text(rep.res));
    assert.ok(m, text(rep.res));
    assert.equal(rep.res.listSha, m[1]);
    assert.equal(m[2], '1');
    const live = await runSweep(r, { remove: true, confirm: rep.res.listSha });
    assert.equal(live.res.listSha, rep.res.listSha, 'the live run computed the same list');
    assert.equal(live.res.refused, null);
    assert.equal(live.res.removed.length, 1);
  } finally { rm(r.base); }
});

test('t/1847 a live --remove with NO --confirm refuses: nothing is deleted and no recovery list is written', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const { res, recoveries } = await runSweep(r, { remove: true, confirm: null });
    assert.equal(res.refused, 'confirm_missing');
    assert.deepEqual(res.removed, []);
    assert.ok(fs.existsSync(a), 'the worktree is still there');
    assert.deepEqual(recoveries, [], 'no recovery list was written for a refused run');
    assert.match(text(res), /REFUSED \(confirm_missing\)/);
    assert.match(text(res), new RegExp('candidate list sha256: ' + res.listSha));
  } finally { rm(r.base); }
});

test('t/1847 a live --prune-branches with NO --confirm, and with a stale one, refuses: the branch is not deleted', async () => {
  const r = makeRepo();
  try {
    r.git(['branch', 'merged-b', 'origin/main']);
    const later = Date.now() + 7 * DAY_MS;
    const read = await runSweep(r, { nowMs: later, confirm: null });
    assert.deepEqual(read.res.wouldPrune, ['merged-b']);
    const none = await runSweep(r, { pruneBranches: true, nowMs: later, confirm: null });
    assert.equal(none.res.refused, 'confirm_missing');
    assert.deepEqual(none.res.pruned, []);
    assert.deepEqual(none.recoveries, []);
    const stale = await runSweep(r, { pruneBranches: true, nowMs: later, confirm: '1'.repeat(64) });
    assert.equal(stale.res.refused, 'confirm_mismatch');
    assert.deepEqual(stale.res.pruned, []);
    assert.ok(r.git(['branch', '--list', 'merged-b']).includes('merged-b'), 'the branch is still there');
    const good = await runSweep(r, { pruneBranches: true, nowMs: later, confirm: read.res.listSha });
    assert.equal(good.res.refused, null);
    assert.deepEqual(good.res.pruned, ['merged-b']);
  } finally { rm(r.base); }
});

test('t/1847 a live run whose --confirm is for a DIFFERENT list refuses: a candidate that appeared since the read changes the hash', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const read = await runSweep(r, { confirm: null });          // the list a person read: one candidate
    const b = addWt(r, 'idle2');                                 // a second candidate appears afterwards
    const { res, recoveries } = await runSweep(r, { remove: true, confirm: read.res.listSha });
    assert.equal(res.refused, 'confirm_mismatch');
    assert.deepEqual(res.removed, []);
    assert.ok(fs.existsSync(a) && fs.existsSync(b), 'neither worktree was removed');
    assert.deepEqual(recoveries, []);
    assert.notEqual(res.listSha, read.res.listSha);
    assert.match(text(res), /REFUSED \(confirm_mismatch\).*got /);
  } finally { rm(r.base); }
});

test('t/1847 a candidate that VANISHED since the read also refuses (the hash covers the exact set, not a superset)', async () => {
  const r = makeRepo();
  try {
    addWt(r, 'idle'); const b = addWt(r, 'idle2');
    const read = await runSweep(r, { confirm: null });
    rm(b); r.git(['worktree', 'prune']);
    const { res } = await runSweep(r, { remove: true, confirm: read.res.listSha });
    assert.equal(res.refused, 'confirm_mismatch');
    assert.deepEqual(res.removed, []);
  } finally { rm(r.base); }
});

test('t/1847 a wrong-looking value and an all-zero hash both refuse; the correct one is accepted', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const zero = await runSweep(r, { remove: true, confirm: '0'.repeat(64) });
    assert.equal(zero.res.refused, 'confirm_mismatch');
    assert.ok(fs.existsSync(a));
    const ok = await runSweep(r, { remove: true });   // runSweep's default does the operator's report-only-then-confirm
    assert.equal(ok.res.refused, null);
    assert.equal(ok.res.removed.length, 1);
  } finally { rm(r.base); }
});

test('t/1847 the report-only default never refuses and never needs --confirm; a --confirm given to it is harmless', async () => {
  const r = makeRepo();
  try {
    addWt(r, 'idle');
    const plain = await runSweep(r, { confirm: null });
    assert.equal(plain.res.refused, null);
    const withConfirm = await runSweep(r, { confirm: '0'.repeat(64) });
    assert.equal(withConfirm.res.refused, null, 'report-only deletes nothing, so a stale --confirm has nothing to guard');
    assert.deepEqual(withConfirm.res.removed, []);
  } finally { rm(r.base); }
});

test('t/1847 a live run with zero candidates and no --confirm is not refused (nothing to delete)', async () => {
  const r = makeRepo();
  try {
    const { res } = await runSweep(r, { remove: true, confirm: null });
    assert.equal(res.refused, null);
    assert.equal(res.candidates, 0);
  } finally { rm(r.base); }
});

test('t/1847 candidateListSha: order does not matter, one changed sha or path does, and worktree and branch lines are both covered', () => {
  const a = worktreeEntry({ path: 'C:/x/a', branch: 'b', head: 'a'.repeat(40) });
  const b = branchEntry({ name: 'old', sha: 'b'.repeat(40) });
  assert.equal(candidateListSha([a, b]), candidateListSha([b, a]));
  assert.notEqual(candidateListSha([a, b]), candidateListSha([a]));
  assert.notEqual(candidateListSha([a, b]), candidateListSha([a, branchEntry({ name: 'old', sha: 'c'.repeat(40) })]));
  assert.notEqual(candidateListSha([a, b]), candidateListSha([worktreeEntry({ path: 'C:/x/a2', branch: 'b', head: 'a'.repeat(40) }), b]));
  assert.match(candidateListSha([]), /^[0-9a-f]{64}$/);
});

test('t/1847 cliOptions: --confirm takes exactly a 64-hex sha256; a missing, short, upper-case or flag-looking value is an error', () => {
  const h = 'ab'.repeat(32);
  assert.equal(cliOptions(['--remove', '--confirm', h], {}).confirm, h);
  assert.ok(cliOptions(['--confirm'], {}).error);
  assert.ok(cliOptions(['--confirm', 'abc'], {}).error);
  assert.ok(cliOptions(['--confirm', h.toUpperCase()], {}).error);
  assert.ok(cliOptions(['--confirm', '--remove'], {}).error);
  assert.equal(cliOptions(['--remove'], {}).confirm, null);
});

test('t/1847 main passes --confirm to the sweep: a live run with a wrong --confirm exits 1 as confirm_mismatch even with zero candidates, and the same run without --remove exits 0', async () => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 't1847-main-'));
  try {
    fs.mkdirSync(path.join(T, '.git'));
    const sha = 'a'.repeat(40);
    const makeGit = () => (args) => {
      if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) return path.join(T, '.git');
      if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${T.split(path.sep).join('/')}\nHEAD ${sha}\nbranch refs/heads/main\n\n`;
      return '';
    };
    const run = async (args) => { const out = []; const err = []; const code = await main(args, { currency: () => ({ ok: true, mainSha: 'abc1234', paths: [] }), makeGit, log: (l) => out.push(l), errLog: (l) => err.push(l), now: Date.UTC(2026, 11, 10, 12, 0, 0) }); return { code, out: out.join('\n'), err: err.join('\n') }; };
    const wrong = await run(['--remove', '--confirm', 'f'.repeat(64)]);
    assert.equal(wrong.code, 1, wrong.out + wrong.err);
    assert.match(wrong.err, /REFUSED \(confirm_mismatch\)/);
    const plain = await run([]);
    assert.equal(plain.code, 0, plain.out + plain.err);
    assert.match(plain.out, /candidate list sha256: [0-9a-f]{64} \(0 deletion\(s\)/);
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
});

test('t/1847 the WHOLE hash must match: a --confirm that differs from the real one only in its LAST (or only its middle) character refuses (Quality p/262#130)', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const read = await runSweep(r, { confirm: null });
    const real = read.res.listSha;
    const flip = (s, i) => s.slice(0, i) + (s[i] === '0' ? '1' : '0') + s.slice(i + 1);
    for (const bad of [flip(real, 63), flip(real, 32), flip(real, 8), flip(real, 7)]) {
      const { res } = await runSweep(r, { remove: true, confirm: bad });
      assert.equal(res.refused, 'confirm_mismatch', 'a hash that differs at one position was accepted: ' + bad);
      assert.deepEqual(res.removed, []);
      assert.ok(fs.existsSync(a));
    }
    const ok = await runSweep(r, { remove: true, confirm: real });
    assert.equal(ok.res.refused, null);
    assert.equal(ok.res.removed.length, 1);
  } finally { rm(r.base); }
});

// ---------------- t/1904 (TL p/9#1586, Lead p/233#1023): a removal leaves NO directory behind inside the shared tree. ----------------

import { isUnderWorktreesDir, removeTreeNoFollow, settleRemoval, strayWorktreeDirs } from './sweep-idle-worktrees.mjs';

const mkLink = (target, link) => fs.symlinkSync(target, link, 'junction');

test('t/1904 isUnderWorktreesDir: only a direct child of a .worktrees folder inside the shared tree; outside, deeper, the folder itself and .. escapes are all refused', () => {
  const root = path.join(os.tmpdir(), 'shared-x');
  assert.equal(isUnderWorktreesDir(path.join(root, '.worktrees', 'a'), root), true);
  assert.equal(isUnderWorktreesDir(path.join(root, 'refactorer', '.worktrees', 'b'), root), true, 'a nested .worktrees under the tree counts');
  assert.equal(isUnderWorktreesDir(path.join(root, '.worktrees'), root), false, 'the .worktrees folder itself');
  assert.equal(isUnderWorktreesDir(path.join(root, '.worktrees', 'a', 'deep'), root), false, 'deeper');
  assert.equal(isUnderWorktreesDir(path.join(root, 'src', 'a'), root), false, 'not under a .worktrees folder');
  assert.equal(isUnderWorktreesDir(path.join(os.tmpdir(), 'other', '.worktrees', 'a'), root), false, 'a .worktrees folder OUTSIDE the shared tree');
  assert.equal(isUnderWorktreesDir(path.join(root, '.worktrees', '..', '..', 'escape', '.worktrees', 'a'), root), false, 'a .. escape');
  assert.equal(isUnderWorktreesDir(root + '-sibling/.worktrees/a', root), false, 'a sibling folder that merely starts with the same text');
});

test('t/1904 removeTreeNoFollow: removes files, nested folders and read-only files, and UNLINKS a junction without entering it: the target and its files survive', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rm1904-'));
  try {
    const outside = path.join(base, 'outside'); fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep'); fs.writeFileSync(path.join(outside, 'sub', 'deep.txt'), 'deep');
    const tree = path.join(base, 'tree'); fs.mkdirSync(path.join(tree, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'top.txt'), 't'); fs.writeFileSync(path.join(tree, 'a', 'b', 'f.txt'), 'f');
    fs.writeFileSync(path.join(tree, 'ro.txt'), 'r'); fs.chmodSync(path.join(tree, 'ro.txt'), 0o444);
    mkLink(outside, path.join(tree, 'node_modules'));
    mkLink(path.join(outside, 'sub'), path.join(tree, 'a', 'link2'));
    const n = removeTreeNoFollow(tree);
    assert.ok(n >= 7, 'entries removed: ' + n);
    assert.equal(fs.existsSync(tree), false);
    assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep', 'the junction target was NOT followed');
    assert.equal(fs.readFileSync(path.join(outside, 'sub', 'deep.txt'), 'utf8'), 'deep', 'nor the second link target');
  } finally { rm(base); }
});

test('t/1904 settleRemoval: gone, still a worktree (has .git: git refused, never touched), cleaned, refused outside .worktrees/, failed (named, what is left stays)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'settle1904-'));
  try {
    const mainRoot = path.join(base, 'shared');
    const wtDir = path.join(mainRoot, '.worktrees');
    fs.mkdirSync(wtDir, { recursive: true });
    assert.deepEqual(settleRemoval(path.join(wtDir, 'nope'), { mainRoot }), { state: 'gone' });
    // a folder that still has its .git entry is a worktree git refused to remove: NOT touched
    const live = path.join(wtDir, 'live'); fs.mkdirSync(live); fs.writeFileSync(path.join(live, '.git'), 'gitdir: x'); fs.writeFileSync(path.join(live, 'work.txt'), 'wip');
    assert.deepEqual(settleRemoval(live, { mainRoot }), { state: 'still_a_worktree' });
    assert.equal(fs.readFileSync(path.join(live, 'work.txt'), 'utf8'), 'wip');
    // a leftover inside .worktrees/: cleaned
    const left = path.join(wtDir, 'left'); fs.mkdirSync(path.join(left, 'x'), { recursive: true }); fs.writeFileSync(path.join(left, 'x', 'f'), '1');
    const c = settleRemoval(left, { mainRoot });
    assert.equal(c.state, 'cleaned'); assert.ok(c.removedEntries >= 3); assert.equal(fs.existsSync(left), false);
    // a leftover OUTSIDE .worktrees/: refused and untouched
    const outside = path.join(base, 'elsewhere', 'left2'); fs.mkdirSync(outside, { recursive: true }); fs.writeFileSync(path.join(outside, 'f'), '1');
    const o = settleRemoval(outside, { mainRoot });
    assert.equal(o.state, 'refused'); assert.match(o.why, /outside <shared tree>\/\.worktrees\//); assert.ok(fs.existsSync(path.join(outside, 'f')));
    // a leftover inside the shared tree but not under a .worktrees folder: refused
    const inTree = path.join(mainRoot, 'src', 'left3'); fs.mkdirSync(inTree, { recursive: true });
    assert.equal(settleRemoval(inTree, { mainRoot }).state, 'refused'); assert.ok(fs.existsSync(inTree));
    // a leftover that cannot be removed: failed, named; the folder is still there
    const stuck = path.join(wtDir, 'stuck'); fs.mkdirSync(stuck); fs.writeFileSync(path.join(stuck, 'f'), '1');
    const f = settleRemoval(stuck, { mainRoot, remover: () => { throw new Error('EBUSY: resource busy'); } });
    assert.equal(f.state, 'failed'); assert.match(f.why, /could not remove the remainder of .*stuck.*EBUSY.*what is left stays/);
    assert.ok(fs.existsSync(path.join(stuck, 'f')));
    // a remover that reports success but leaves the folder: failed, not trusted
    const liar = settleRemoval(stuck, { mainRoot, remover: () => 3 });
    assert.equal(liar.state, 'failed'); assert.match(liar.why, /still exists after removing 3 entries/);
    // a link in place of the folder: refused, never entered
    const target = path.join(base, 'tgt'); fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'k'), 'k');
    const lk = path.join(wtDir, 'lnk'); mkLink(target, lk);
    assert.equal(settleRemoval(lk, { mainRoot }).state, 'refused');
    assert.equal(fs.readFileSync(path.join(target, 'k'), 'utf8'), 'k');
  } finally { rm(base); }
});

test('t/1904 whole sweep, live: git removes the worktree but LEAVES a remainder (files, a nested folder and a node_modules junction): the remainder is cleaned, the junction target survives, the item is logged, nothing is left', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const outside = path.join(r.base, 'outside-target'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
    const git = (args) => {
      const out = r.git(args);
      if (args[0] === 'worktree' && args[1] === 'remove') {   // git removed it, but left a remainder behind (what Windows does with open handles and junctions)
        fs.mkdirSync(path.join(a, 'left', 'deep'), { recursive: true }); fs.writeFileSync(path.join(a, 'left', 'deep', 'f.txt'), 'x'); fs.writeFileSync(path.join(a, 'top.txt'), 't');
        mkLink(outside, path.join(a, 'node_modules'));
      }
      return out;
    };
    const { res } = await runSweep(r, { remove: true, git });
    assert.deepEqual(res.removed.map((p) => path.basename(p)), ['idle']);
    assert.equal(fs.existsSync(a), false, 'nothing is left behind in the shared tree');
    assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep', 'the junction target was not followed');
    assert.deepEqual(res.leftovers, []);
    assert.match(text(res), /cleaned the remainder git left of .*idle.*: \d+ entries removed, links not followed/);
  } finally { rm(r.base); }
});

test('t/1904 whole sweep, live: a remainder that cannot be removed FAILS LOUDLY: a LEFTOVER warning, res.leftovers names it, and the folder is not claimed as clean', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const git = (args) => { const out = r.git(args); if (args[0] === 'worktree' && args[1] === 'remove') { fs.mkdirSync(a, { recursive: true }); fs.writeFileSync(path.join(a, 'f.txt'), 'x'); } return out; };
    const stubborn = { ...fs, rmdirSync: (p, ...rest) => { if (path.resolve(String(p)) === path.resolve(a)) { const e = new Error('EBUSY: resource busy or locked'); e.code = 'EBUSY'; throw e; } return fs.rmdirSync(p, ...rest); } };
    const { res } = await runSweep(r, { remove: true, git, settleFs: stubborn });
    assert.equal(res.leftovers.length, 1); assert.equal(res.leftovers[0].state, 'failed'); assert.match(res.leftovers[0].why, /EBUSY/);
    assert.match(text(res), /WARN LEFTOVER failed: could not remove the remainder of .*idle/);
    assert.doesNotMatch(text(res), /cleaned the remainder/);
  } finally { rm(r.base); }
});

test('t/1904 whole sweep, report-only: directories under .worktrees/ that are NOT in git worktree list are LISTED (a stray folder, a link), listed worktrees are not, files are ignored, and NOTHING is deleted', async () => {
  const r = makeRepo();
  try {
    const keep = addWt(r, 'idle', { days: 0 });   // a real, listed, active worktree
    const stray = path.join(r.repo, '.worktrees', 'stray'); fs.mkdirSync(path.join(stray, 'sub'), { recursive: true }); fs.writeFileSync(path.join(stray, 'sub', 'f.txt'), 'x');
    const target = path.join(r.base, 'tgt'); fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'k'), 'k');
    const lk = path.join(r.repo, '.worktrees', 'linky'); mkLink(target, lk);
    fs.writeFileSync(path.join(r.repo, '.worktrees', 'a-file.txt'), 'not a folder');
    const { res } = await runSweep(r, { confirm: null });
    assert.deepEqual(res.strays.map((s) => path.basename(s.path)), ['linky', 'stray']);
    assert.equal(res.strays.find((s) => path.basename(s.path) === 'linky').isLink, true);
    assert.match(text(res), /WARN STRAY directory under \.worktrees\/ that is not in git worktree list: .*stray; not deleted by this tool/);
    assert.match(text(res), /WARN STRAY .*linky \(a link\)/);
    assert.doesNotMatch(text(res), /STRAY .*idle/);
    assert.ok(fs.existsSync(path.join(stray, 'sub', 'f.txt')) && fs.existsSync(keep) && fs.existsSync(path.join(target, 'k')) && fs.existsSync(path.join(r.repo, '.worktrees', 'a-file.txt')), 'nothing was deleted');
    // a LIVE run does not delete strays either (only the remainder of a worktree it just removed)
    const live = await runSweep(r, { remove: true });
    assert.ok(fs.existsSync(path.join(stray, 'sub', 'f.txt')), 'a stray folder is never deleted by this tool');
    assert.equal(live.res.strays.length, 2);
  } finally { rm(r.base); }
});

test('t/1904 strayWorktreeDirs: no .worktrees folder is an empty list; the comparison ignores slash style and case', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stray1904-'));
  try {
    assert.deepEqual(strayWorktreeDirs(base, []), []);
    fs.mkdirSync(path.join(base, '.worktrees', 'Listed'), { recursive: true }); fs.mkdirSync(path.join(base, '.worktrees', 'other'));
    const listedAsGitPrintsIt = path.join(base, '.worktrees', 'listed').replace(/\\/g, '/');
    const names = strayWorktreeDirs(base, [listedAsGitPrintsIt]).map((s) => path.basename(s.path));
    assert.deepEqual(names, process.platform === 'win32' ? ['other'] : ['Listed', 'other']);
  } finally { rm(base); }
});

test('t/1904 isUnderWorktreesDir: a folder NAMED .worktrees inside a .worktrees folder is not a worktree folder', () => {
  const root = path.join(os.tmpdir(), 'shared-y');
  assert.equal(isUnderWorktreesDir(path.join(root, '.worktrees', '.worktrees'), root), false);
});

test('t/1904 removeTreeNoFollow with a fake fs: a link whose unlink is refused (a directory junction) is removed with rmdir, never entered; a read-only file gets ONE chmod then the unlink', () => {
  const calls = [];
  const linkStat = { isSymbolicLink: () => true, isDirectory: () => false };
  const fsx = {
    lstatSync: () => linkStat,
    unlinkSync: (p) => { calls.push('unlink ' + p); const e = new Error('EPERM'); e.code = 'EPERM'; throw e; },
    rmdirSync: (p) => { calls.push('rmdir ' + p); },
    readdirSync: () => { calls.push('READDIR (must not happen)'); return []; },
  };
  assert.equal(removeTreeNoFollow('X:/link', fsx), 1);
  assert.deepEqual(calls, ['unlink X:/link', 'rmdir X:/link']);
  const log = [];
  let first = true;
  const fileFs = {
    lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => false }),
    unlinkSync: (p) => { log.push('unlink'); if (first) { first = false; const e = new Error('EPERM'); e.code = 'EPERM'; throw e; } },
    chmodSync: (p, m) => { log.push('chmod ' + m.toString(8)); },
  };
  assert.equal(removeTreeNoFollow('X:/ro.txt', fileFs), 1);
  assert.deepEqual(log, ['unlink', 'chmod 666', 'unlink']);
});

test('t/1904 settleRemoval: a folder that cannot even be looked at (not ENOENT) is a FAILURE, never reported as gone', () => {
  const fsx = { lstatSync: () => { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; } };
  const r = settleRemoval('X:/shared/.worktrees/a', { mainRoot: 'X:/shared', fsx });
  assert.equal(r.state, 'failed'); assert.match(r.why, /cannot look at .*EACCES/);
});

test('t/1904 main exits 1 when the sweep reports a LEFTOVER (a remainder that could not be removed or is outside .worktrees/), and says which; no leftovers exits 0', async () => {
  const res = (leftovers) => ({ lines: ['x'], removed: [], wouldRemove: [], reports: [], over: [], mainHolders: [], pruned: [], wouldPrune: [], warns: 0, refused: null, leftovers, strays: [] });
  const run = async (leftovers) => {
    const T = fs.mkdtempSync(path.join(os.tmpdir(), 't1904-main-')); const out = []; const err = [];
    try {
      fs.mkdirSync(path.join(T, '.git'));
      const makeGit = () => (args) => (args[0] === 'rev-parse' ? path.join(T, '.git') : '');
      const code = await main([], { currency: () => ({ ok: true, mainSha: 'abc1234', paths: [] }), makeGit, sweepFn: async () => res(leftovers), log: (l) => out.push(l), errLog: (l) => err.push(l) });
      return { code, err: err.join('\n') };
    } finally { fs.rmSync(T, { recursive: true, force: true }); }
  };
  const bad = await run([{ path: 'C:/x/.worktrees/stuck', state: 'failed', why: 'EBUSY' }]);
  assert.equal(bad.code, 1); assert.match(bad.err, /1 LEFTOVER folder\(s\) could not be removed or are outside \.worktrees\/: C:\/x\/\.worktrees\/stuck/);
  assert.equal((await run([])).code, 0);
});

test('t/1904 Security p/275#131 (1): a leftover under a .worktrees that is a JUNCTION to somewhere else is REFUSED and its real target is untouched', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'junc1904-'));
  try {
    const mainRoot = path.join(base, 'shared'); fs.mkdirSync(mainRoot, { recursive: true });
    const elsewhere = path.join(base, 'elsewhere', '.worktrees'); fs.mkdirSync(path.join(elsewhere, 'left', 'sub'), { recursive: true }); fs.writeFileSync(path.join(elsewhere, 'left', 'sub', 'f.txt'), 'precious');
    mkLink(elsewhere, path.join(mainRoot, '.worktrees'));            // <shared>/.worktrees is a junction to a folder outside the shared tree
    const r = settleRemoval(path.join(mainRoot, '.worktrees', 'left'), { mainRoot });
    assert.equal(r.state, 'refused'); assert.match(r.why, /is under a link: its parent resolves to .*elsewhere/);
    assert.equal(fs.readFileSync(path.join(elsewhere, 'left', 'sub', 'f.txt'), 'utf8'), 'precious', 'the junction target was not deleted');
    // a parent that cannot be resolved is refused, not guessed
    const noParent = settleRemoval(path.join(mainRoot, '.worktrees', 'left'), { mainRoot, fsx: { ...fs, realpathSync: () => { throw new Error('EPERM: cannot resolve'); } } });
    assert.equal(noParent.state, 'refused'); assert.match(noParent.why, /parent folder cannot be resolved/);
  } finally { rm(base); }
});

test('t/1904 Security p/275#131 (2): a .git marker that is a DANGLING link (lstat sees it, exists says no) still means "a worktree": nothing is touched; any lookup error other than ENOENT is the same', () => {
  const calls = [];
  const fsx = { ...fs,
    lstatSync: (p, ...a) => { if (String(p).endsWith('.git')) { calls.push('lstat .git'); return { isSymbolicLink: () => true }; } return { isSymbolicLink: () => false, isDirectory: () => true }; },
    existsSync: (p) => { if (String(p).endsWith('.git')) return false; return true; } };   // exists says "no .git": the dangling-link case
  const r = settleRemoval('X:/shared/.worktrees/a', { mainRoot: 'X:/shared', fsx, remover: () => { throw new Error('must not remove'); } });
  assert.equal(r.state, 'still_a_worktree'); assert.deepEqual(calls, ['lstat .git']);
  const eacces = { ...fsx, lstatSync: (p) => { if (String(p).endsWith('.git')) { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; } return { isSymbolicLink: () => false }; } };
  assert.equal(settleRemoval('X:/shared/.worktrees/a', { mainRoot: 'X:/shared', fsx: eacces, remover: () => { throw new Error('must not remove'); } }).state, 'still_a_worktree');
});

test('t/1904 a .worktrees that is a junction to ANOTHER folder INSIDE the shared tree is refused too (the real parent must itself be a .worktrees folder)', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'junc2-1904-'));
  try {
    const mainRoot = path.join(base, 'shared'); const realDir = path.join(mainRoot, 'src', 'stuff');
    fs.mkdirSync(path.join(realDir, 'left'), { recursive: true }); fs.writeFileSync(path.join(realDir, 'left', 'f.txt'), 'source code');
    mkLink(realDir, path.join(mainRoot, '.worktrees'));
    const r = settleRemoval(path.join(mainRoot, '.worktrees', 'left'), { mainRoot });
    assert.equal(r.state, 'refused'); assert.match(r.why, /is under a link/);
    assert.equal(fs.readFileSync(path.join(realDir, 'left', 'f.txt'), 'utf8'), 'source code');
  } finally { rm(base); }
});

// ---- Quality p/262#166: pins for the survivors of the 49-mutant pass on #6765 ----

const fakeRealpath = (map) => ({ ...fs, realpathSync: (p) => { const k = path.resolve(String(p)); if (!(k in map)) throw Object.assign(new Error('ENOENT: no such file ' + k), { code: 'ENOENT' }); return map[k]; } });
const neverRemove = () => { throw new Error('the remover must NOT be called'); };

test('t/1904 Q166 (1): a .worktrees that resolves to a SIBLING whose name merely STARTS with the root (<root>-evil/.worktrees) is refused, and the remover is never called', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sib1904-'));
  try {
    const mainRoot = path.join(base, 'shared'); const leftover = path.join(mainRoot, '.worktrees', 'left');
    fs.mkdirSync(leftover, { recursive: true }); fs.writeFileSync(path.join(leftover, 'f.txt'), 'x');
    const evilParent = path.join(base, 'shared-evil', '.worktrees');
    const fsx = fakeRealpath({ [path.resolve(path.dirname(leftover))]: evilParent, [path.resolve(mainRoot)]: mainRoot });
    const r = settleRemoval(leftover, { mainRoot, fsx, remover: neverRemove });
    assert.equal(r.state, 'refused'); assert.match(r.why, /under a link: its parent resolves to .*shared-evil/);
    assert.ok(fs.existsSync(path.join(leftover, 'f.txt')));
  } finally { rm(base); }
});

test('t/1904 Q166 (2): the shared root is RESOLVED too: a root that is itself a link still cleans a leftover under its real folder; an unresolved root would refuse it', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rootlink1904-'));
  try {
    const real = path.join(base, 'real'); fs.mkdirSync(path.join(real, '.worktrees', 'left', 'sub'), { recursive: true }); fs.writeFileSync(path.join(real, '.worktrees', 'left', 'sub', 'f.txt'), 'x');
    const linkRoot = path.join(base, 'lnk'); mkLink(real, linkRoot);
    const r = settleRemoval(path.join(linkRoot, '.worktrees', 'left'), { mainRoot: linkRoot });
    assert.equal(r.state, 'cleaned', JSON.stringify(r));
    assert.equal(fs.existsSync(path.join(real, '.worktrees', 'left')), false);
    assert.ok(fs.existsSync(path.join(real, '.worktrees')), 'only the leftover went, not the .worktrees folder');
  } finally { rm(base); }
});

test('t/1904 Q166 (3): a REFUSED leftover lands in res.leftovers (warned as LEFTOVER refused) and main exits 1 for it; the folder is not touched', async () => {
  const r = makeRepo();
  try {
    const a = addWt(r, 'idle');
    const git = (args) => { const out = r.git(args); if (args[0] === 'worktree' && args[1] === 'remove') { fs.mkdirSync(path.join(a, 'left'), { recursive: true }); fs.writeFileSync(path.join(a, 'top.txt'), 't'); } return out; };
    const refusing = { ...fs, realpathSync: (p) => (path.resolve(String(p)) === path.resolve(r.repo) ? r.repo : path.join(r.base, 'elsewhere', '.worktrees')) };
    const { res } = await runSweep(r, { remove: true, git, settleFs: refusing });
    assert.equal(res.leftovers.length, 1); assert.equal(res.leftovers[0].state, 'refused'); assert.match(res.leftovers[0].why, /under a link/);
    assert.match(text(res), /WARN LEFTOVER refused: /);
    assert.ok(fs.existsSync(path.join(a, 'top.txt')), 'a refused leftover is not touched');
  } finally { rm(r.base); }
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 't1904-main2-')); const err = [];
  try {
    fs.mkdirSync(path.join(T, '.git'));
    const sweepFn = async () => ({ lines: ['x'], removed: [], wouldRemove: [], reports: [], over: [], mainHolders: [], pruned: [], wouldPrune: [], warns: 0, refused: null, strays: [], leftovers: [{ path: 'C:/x/.worktrees/left', state: 'refused', why: 'under a link' }] });
    const code = await main([], { currency: () => ({ ok: true, mainSha: 'abc1234', paths: [] }), makeGit: () => (args) => (args[0] === 'rev-parse' ? path.join(T, '.git') : ''), sweepFn, log: () => {}, errLog: (l) => err.push(l) });
    assert.equal(code, 1); assert.match(err.join('\n'), /1 LEFTOVER folder\(s\) could not be removed or are outside \.worktrees\/: C:\/x\/\.worktrees\/left/);
  } finally { fs.rmSync(T, { recursive: true, force: true }); }
});

test('t/1904 Q166 (4): a parent that cannot be resolved (realpath throws) is REFUSED with the reason, and the remover is never called', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'unres1904-'));
  try {
    const mainRoot = path.join(base, 'shared'); const leftover = path.join(mainRoot, '.worktrees', 'left');
    fs.mkdirSync(leftover, { recursive: true }); fs.writeFileSync(path.join(leftover, 'f.txt'), 'x');
    const fsx = { ...fs, realpathSync: () => { throw new Error('EPERM: cannot resolve\nsecond line'); } };
    const r = settleRemoval(leftover, { mainRoot, fsx, remover: neverRemove });
    assert.equal(r.state, 'refused'); assert.match(r.why, /: its parent folder cannot be resolved \(EPERM: cannot resolve\); not touched$/);
    assert.ok(fs.existsSync(path.join(leftover, 'f.txt')));
  } finally { rm(base); }
});

test('t/1904 Q166 minor: on Windows the real-parent comparison ignores case (realpath may differ in case from the root); elsewhere a different case is a different folder', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'case1904-'));
  try {
    const mainRoot = path.join(base, 'shared'); const leftover = path.join(mainRoot, '.worktrees', 'left');
    fs.mkdirSync(leftover, { recursive: true });
    const upperRoot = path.join(base, 'SHARED');
    const fsx = { ...fakeRealpath({ [path.resolve(path.dirname(leftover))]: path.join(upperRoot, '.worktrees'), [path.resolve(mainRoot)]: mainRoot }), existsSync: () => false };
    const r = settleRemoval(leftover, { mainRoot, fsx, remover: () => 1 });
    assert.equal(r.state, process.platform === 'win32' ? 'cleaned' : 'refused');
  } finally { rm(base); }
});

test('t/1904 Q166 minor: strayWorktreeDirs lists in SORTED order whatever order the folder is read in', () => {
  const dirStat = { isDirectory: () => true, isSymbolicLink: () => false };
  const fsx = { readdirSync: () => ['zeta', 'alpha', 'mid'], lstatSync: () => dirStat };
  assert.deepEqual(strayWorktreeDirs('X:/shared', [], fsx).map((s) => path.basename(s.path)), ['alpha', 'mid', 'zeta']);
});
