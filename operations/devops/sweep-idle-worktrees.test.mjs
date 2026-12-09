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
  gatherFacts, SCAN_BUDGET_MS, mergedAtTipFn, parseWorktrees, evaluateWorktree, groupOverTwo, planBranchPrune, branchBornMs, ignoredOutsideCache, isProtected, adminName, scanTree, cliOptions, sweep, main,
  PROTECTED_NAMES, TECH_LEAD, DEVOPS_LEAD, DONE_LINE, DAY_MS,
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
  assert.deepEqual(cliOptions([], {}), { remove: false, pruneBranches: false, notify: false, idleDays: 3 });
  assert.deepEqual(cliOptions(['--remove'], {}), { remove: true, pruneBranches: false, notify: false, idleDays: 3 }, '--remove does not prune branches');
  assert.deepEqual(cliOptions(['--prune-branches'], {}), { remove: false, pruneBranches: true, notify: false, idleDays: 3 }, '--prune-branches does not remove worktrees');
  assert.deepEqual(cliOptions(['--remove', '--prune-branches', '--notify', '--idle-days', '5'], {}), { remove: true, pruneBranches: true, notify: true, idleDays: 5 });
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
async function runSweep(r, { remove = false, pruneBranches = false, mergedAtTip = null, owners = {}, notify = null, state = {}, idleDays = 3, nowMs = Date.now(), git = r.git } = {}) {
  let saved = null;
  const res = await sweep({
    remove, pruneBranches, mergedAtTip, notify, idleDays, git, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs,
    ownerOf: (wt) => owners[path.basename(wt.path)] ?? '', readState: () => state, writeState: (s) => { saved = s; },
  });
  return { res, saved };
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
    await sweep({ remove: true, idleDays: 3, git, mainRoot: r.repo, commonDir: path.join(r.repo, '.git'), nowMs: Date.now(), ownerOf: () => '', readState: () => ({}), writeState: () => {} });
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
