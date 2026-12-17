// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2409 (TL p/9#2050): the landed-detached rule of the daily worktree sweep. Pure arms by table, then sweep() with a scripted git (never a real repository).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { evaluateWorktree, sweep, prAtHeadFn, cliOptions, isWipTree, loadKeepList, main, KEEP_FILE, MAX_REMOVALS, DAY_MS } from './sweep-idle-worktrees.mjs';

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const ago = (d) => NOW - d * DAY_MS;
const SHA = (c) => c.repeat(40);
// a YOUNG (1 day) clean detached worktree that the landed rule applies to
const young = () => ({ isMain: false, protectedName: false, locked: false, folderMissing: false, branch: null, detached: true, modified: 0, untracked: 0, pushed: true, tipMs: ago(1), bornMs: ago(1), newestMs: ago(1), nested: [], links: [], ignoredOutside: [], scanPartial: false, scanError: null, landedRule: 2, landedWhy: 'HEAD is in origin/main', stashed: 0 });
const ev = (over = {}) => evaluateWorktree({ ...young(), ...over }, { nowMs: NOW, idleDays: 3 });

test('landed rule: a young clean detached worktree is removed at any age, with the rule in the reason', () => {
  const r = ev();
  assert.equal(r.action, 'remove');
  assert.match(r.reason, /^rule 2: HEAD is in origin\/main; detached, clean, no stash/);
  assert.match(ev({ landedRule: 1, landedWhy: 'PR #7 at its HEAD is MERGED' }).reason, /^rule 1: PR #7 at its HEAD is MERGED/);
});

test('landed rule: each refusal keeps the worktree', () => {
  const keeps = {
    'dirty (modified)': { modified: 1 },
    'dirty (untracked)': { untracked: 2 },
    'a stash is based on its HEAD': { stashed: 1 },
    'stash list unreadable': { stashed: null },
    'locked': { locked: true },
    'the shared checkout': { isMain: true },
    'protected': { protectedName: true },
    'a junction or link inside': { links: ['/x/node_modules'] },
    'a nested repo': { nested: ['/x/sub/.git'] },
    'an ignored file outside the cache allowlist': { ignoredOutside: ['.env'] },
    'scan error': { scanError: 'EACCES' },
    'file time unreadable': { newestMs: null },
  };
  for (const [name, over] of Object.entries(keeps)) assert.notEqual(ev(over).action, 'remove', name);
  assert.match(ev({ stashed: 1 }).reason, /stash/);
});

test('landed rule: a BRANCH worktree keeps the 3-day rule, and a detached one with no rule does too', () => {
  assert.equal(ev({ detached: false, branch: 'train/x', landedRule: null }).action, 'keep');
  assert.equal(ev({ landedRule: null }).action, 'keep');
  assert.equal(ev({ detached: false, branch: 'train/x', landedRule: 2 }).action, 'keep', 'the rule needs a detached HEAD');
});

test('isWipTree: wip/* branches and tNNNN folders', () => {
  assert.equal(isWipTree({ branch: 'wip/x', path: 'C:/r/.worktrees/a' }), true);
  assert.equal(isWipTree({ branch: null, path: 'C:/r/.worktrees/t1594-sweep' }), true);
  assert.equal(isWipTree({ branch: null, path: 'C:/r/.worktrees/qtl-7700' }), false);
});

test('cliOptions: --max-removals', () => {
  assert.equal(cliOptions([]).maxRemovals, MAX_REMOVALS);
  assert.equal(cliOptions(['--max-removals', '3']).maxRemovals, 3);
  assert.ok(cliOptions(['--max-removals', '0']).error);
});

test('prAtHeadFn: merged, closed, open, none, and an unreadable read', () => {
  const h = SHA('a');
  const mk = (rows) => prAtHeadFn({ ghRun: () => JSON.stringify(rows) });
  assert.deepEqual(mk([{ number: 5, state: 'closed', merged: true, sha: h }])(h), { closed: true, number: 5, merged: true });
  assert.deepEqual(mk([{ number: 6, state: 'closed', merged: false, sha: h }])(h), { closed: true, number: 6, merged: false });
  assert.deepEqual(mk([{ number: 6, state: 'closed', merged: true, sha: h }, { number: 9, state: 'open', merged: false, sha: h }])(h), { closed: false }, 'an open PR at the HEAD wins');
  assert.deepEqual(mk([{ number: 6, state: 'closed', merged: true, sha: SHA('b') }])(h), { closed: false }, 'a PR whose head is a different commit does not count');
  assert.deepEqual(mk([])(h), { closed: false });
  assert.equal(prAtHeadFn({ ghRun: () => { throw new Error('boom'); } })(h), null);
  assert.equal(prAtHeadFn({ ghRun: () => 'not json' })(h), null);
});

/** A scripted sweep: worktrees = [{ name, head, branch|null, ... }]; facts are injected per name. */
function scripted(wts, { stashParents = '', prs = {}, maxRemovals, factsOver = {}, remove = false, confirm = null } = {}) {
  const porcelain = ['worktree C:/x/main\nHEAD ' + SHA('0') + '\nbranch refs/heads/main\n',
    ...wts.map((w) => `worktree C:/x/.worktrees/${w.name}\nHEAD ${w.head}\n${w.branch ? `branch refs/heads/${w.branch}` : 'detached'}\n`)].join('\n') + '\n';
  const calls = [];
  const git = (args) => {
    const line = args.join(' '); calls.push(line);
    if (line === 'worktree list --porcelain') return porcelain;
    if (line === 'stash list --format=%P') return stashParents;
    if (args[0] === 'worktree' && args[1] === 'remove') return '';
    if (args[0] === 'for-each-ref') return '';
    if (args[0] === 'rev-list') return '0';
    if (args[0] === '-C' && args.includes('--format=%an')) return 'Some Person\n';
    throw new Error('unexpected git call: ' + line);
  };
  const factsOf = (wt) => {
    const name = wt.path.split('/').pop();
    if (name === 'main') return { ...young(), isMain: true, landedRule: undefined };
    const w = wts.find((x) => x.name === name);
    return { ...young(), landedRule: undefined, landedWhy: undefined, stashed: undefined, branch: w.branch, detached: !w.branch, pushed: w.pushed ?? true, ...factsOver[name] };
  };
  const prAtHead = async (sha) => (sha in prs ? prs[sha] : { closed: false });
  const opts = { remove, confirm, idleDays: 3, git, mainRoot: 'C:/x', commonDir: 'C:/x/.git', nowMs: NOW, ownerOf: () => '', factsOf, readState: () => ({}), writeState: () => {}, prAtHead, ...(maxRemovals ? { maxRemovals } : {}), writeRecovery: () => 'memory:recovery' };
  return { run: () => sweep(opts), calls, opts };
}
const text = (r) => r.lines.join('\n');

test('sweep dry-run: rule 2 and rule 1 candidates, a branch worktree and a wip tree are not removed, each with its reason', async () => {
  const s = scripted([
    { name: 'qtl-1', head: SHA('1'), branch: null },                       // rule 2 (pushed true = in origin/main)
    { name: 'qtl-2', head: SHA('2'), branch: null, pushed: false },         // rule 1: PR merged
    { name: 'qtl-3', head: SHA('3'), branch: null, pushed: false },         // no PR: unpushed, not removed
    { name: 'br-4', head: SHA('4'), branch: 'train/x' },                    // a branch worktree, 1 day old: keeps the 3-day rule
    { name: 't1999-w', head: SHA('5'), branch: null },                      // wip folder: listed, never removed
  ], { prs: { [SHA('2')]: { closed: true, number: 42, merged: true } } });
  const r = await s.run();
  assert.deepEqual(r.wouldRemove.sort(), ['C:/x/.worktrees/qtl-1', 'C:/x/.worktrees/qtl-2']);
  assert.match(text(r), /WOULD remove C:\/x\/\.worktrees\/qtl-1 \(detached\): rule 2: HEAD is in origin\/main/);
  assert.match(text(r), /WOULD remove C:\/x\/\.worktrees\/qtl-2 \(detached\): rule 1: PR #42 at its HEAD is MERGED/);
  assert.match(text(r), /removals by rule: landed rule 1 \(PR merged\/closed\) 1, landed rule 2 \(HEAD in origin\/main\) 1, idle-days rule 0, deferred by the cap 0/);
  assert.match(text(r), /skip C:\/x\/\.worktrees\/br-4 \(train\/x\): active/);
  assert.deepEqual(r.wip.map((w) => w.path), ['C:/x/.worktrees/t1999-w']);
  assert.match(text(r), /WIP C:\/x\/\.worktrees\/t1999-w \(detached\): owner last committer Some Person; not removed by the landed rule/);
  assert.equal(s.calls.filter((c) => /^worktree remove/.test(c)).length, 0, 'a dry run removes nothing');
});

test('sweep: a stash based on the HEAD keeps the worktree; an unreadable stash list keeps it with a WARN', async () => {
  const withStash = scripted([{ name: 'qtl-1', head: SHA('1'), branch: null }], { stashParents: SHA('1') + '\n' });
  const a = await withStash.run();
  assert.deepEqual(a.wouldRemove, []);
  assert.match(text(a), /WARN skip C:\/x\/\.worktrees\/qtl-1 \(detached\): 1 stash\(es\) are based on its HEAD/);
  const unread = scripted([{ name: 'qtl-1', head: SHA('1'), branch: null }]);
  const g = unread.opts.git;
  unread.opts.git = (args) => { if (args[0] === 'stash') throw new Error('no'); return g(args); };
  const b = await sweep(unread.opts);
  assert.deepEqual(b.wouldRemove, []);
  assert.match(text(b), /stash list could not be read; fail closed/);
});

test('sweep: the PR read failing keeps the worktree and says so (rule 1 not applied)', async () => {
  const s = scripted([{ name: 'qtl-2', head: SHA('2'), branch: null, pushed: false }]);
  s.opts.prAtHead = async () => null;
  const r = await sweep(s.opts);
  assert.deepEqual(r.wouldRemove, []);
  assert.match(text(r), /the PR at its HEAD could not be read; rule 1 not applied \(fail closed\)/);
});

test('sweep: an OPEN PR at the HEAD is not rule 1', async () => {
  const s = scripted([{ name: 'qtl-2', head: SHA('2'), branch: null, pushed: false }], { prs: { [SHA('2')]: { closed: false } } });
  const r = await s.run();
  assert.deepEqual(r.wouldRemove, []);
});

test('sweep: the per-run cap defers the rest, the same capped list is hashed on the dry run and the live run, and only the capped ones are removed', async () => {
  const wts = ['a', 'b', 'c', 'd'].map((n, i) => ({ name: `qtl-${n}`, head: SHA(String(i + 1)), branch: null }));
  const dry = await scripted(wts, { maxRemovals: 2 }).run();
  assert.equal(dry.wouldRemove.length, 2);
  assert.equal(dry.deferred, 2);
  assert.match(text(dry), /DEFERRED C:\/x\/\.worktrees\/qtl-c \(detached\): over the cap of 2/);
  const live = scripted(wts, { maxRemovals: 2, remove: true, confirm: dry.listSha });
  const r = await live.run();
  assert.deepEqual(r.removed, ['C:/x/.worktrees/qtl-a', 'C:/x/.worktrees/qtl-b']);
  assert.equal(live.calls.filter((c) => /^worktree remove/.test(c) && !c.includes('--force')).length, 2, 'plain git worktree remove, never --force');
  assert.equal(live.calls.some((c) => c.includes('--force')), false);
});

test('sweep: a live run without the confirm hash removes nothing (the t/1847 gate still holds for the landed rule)', async () => {
  const s = scripted([{ name: 'qtl-1', head: SHA('1'), branch: null }], { remove: true });
  const r = await s.run();
  assert.equal(r.refused, 'confirm_missing');
  assert.equal(s.calls.filter((c) => /^worktree remove/.test(c)).length, 0);
});

test('sweep: the safety floor keeps a worktree born or touched within 24 hours, one outside .worktrees/, and the drift-check task worktree', async () => {
  const fresh = scripted([{ name: 'qtl-1', head: SHA('1'), branch: null }], { factsOver: { 'qtl-1': { bornMs: ago(0.1), newestMs: ago(0.1) } } });
  assert.deepEqual((await fresh.run()).wouldRemove, []);
  const drift = scripted([{ name: 'drift-check', head: SHA('1'), branch: null, protectedName: true }], { factsOver: { 'drift-check': { protectedName: true } } });
  assert.deepEqual((await drift.run()).wouldRemove, []);
  const { isProtected, LANDED_MIN_AGE_HOURS } = await import('./sweep-idle-worktrees.mjs');
  assert.equal(isProtected('C:/r/.worktrees/drift-check'), true);
  assert.equal(LANDED_MIN_AGE_HOURS, 24);
  const outside = scripted([{ name: 'qtl-1', head: SHA('1'), branch: null }]);
  outside.opts.mainRoot = 'C:/elsewhere';
  assert.deepEqual((await sweep(outside.opts)).wouldRemove, [], 'not under <shared tree>/.worktrees');
});

test('--only-landed: the idle-days removals and the branch prune are neither candidates nor hashed; the landed ones are', async () => {
  const wts = [
    { name: 'qtl-1', head: SHA('1'), branch: null },                       // landed rule 2
    { name: 'old-branch', head: SHA('2'), branch: 'train/old' },           // idle-days rule (10 days old branch worktree)
  ];
  const old = { bornMs: ago(10), newestMs: ago(10), tipMs: ago(10) };
  const wide = scripted(wts, { factsOver: { 'old-branch': old } });
  const w = await wide.run();
  assert.deepEqual(w.wouldRemove.sort(), ['C:/x/.worktrees/old-branch', 'C:/x/.worktrees/qtl-1']);
  const narrow = scripted(wts, { factsOver: { 'old-branch': old } });
  narrow.opts.onlyLanded = true;
  const n = await sweep(narrow.opts);
  assert.deepEqual(n.wouldRemove, ['C:/x/.worktrees/qtl-1']);
  assert.match(text(n), /skip C:\/x\/\.worktrees\/old-branch \(train\/old\): --only-landed/);
  assert.match(text(n), /branch prune skipped: --only-landed/);
  assert.notEqual(n.listSha, w.listSha, 'the hash covers only the landed list');
  assert.equal(n.candidates, 1);
});

test('--only-landed: the flag, and it cannot be combined with --prune-branches', () => {
  assert.equal(cliOptions(['--only-landed']).onlyLanded, true);
  assert.equal(cliOptions([]).onlyLanded, false);
  assert.match(cliOptions(['--only-landed', '--prune-branches']).error, /cannot be combined/);
});

// ---- the keep list (TL p/9#2053) ----
import fs from 'node:fs';
import { gatherFacts } from './sweep-idle-worktrees.mjs';

test('loadKeepList: a valid file, and every invalid shape is an error (never an empty list)', () => {
  const ok = loadKeepList('k.json', 'C:/x', { readFile: () => JSON.stringify({ version: 1, keep: [{ path: '.worktrees/a', why: 'w' }, { path: 'C:/abs/b', why: 'w', owner: 'o' }] }) });
  assert.equal(ok.error, undefined);
  assert.equal(ok.paths.size, 2);
  const bad = (text) => loadKeepList('k.json', 'C:/x', { readFile: () => { if (text instanceof Error) throw text; return text; } });
  for (const t of [new Error('ENOENT'), 'not json', '{}', '{"version":2,"keep":[]}', '{"version":1}', '{"version":1,"keep":[{"path":".worktrees/a"}]}', '{"version":1,"keep":[{"path":"","why":"w"}]}', '{"version":1,"keep":[null]}']) {
    assert.ok(bad(t).error, `error for ${t}`);
    assert.equal(bad(t).paths, undefined);
  }
});

test('the committed worktree-keep.json is valid and seeds main-tools, tech-lead and qtl-review', () => {
  const root = path.resolve('keep-root');
  const k = loadKeepList(KEEP_FILE, root);
  assert.equal(k.error, undefined);
  const key = (p) => path.resolve(root, p).split(path.sep).join('/').replace(/\/+$/, '').toLowerCase();
  for (const n of ['main-tools', 'tech-lead', 'qtl-review', 'lead-tools', 'lead-review']) assert.ok(k.paths.has(key(`.worktrees/${n}`)), n);
});

test('sweep: a kept tree (by file or by marker) is skipped by the landed rules AND the idle rule, with the WARN; a tree not kept still goes', async () => {
  const old = { bornMs: ago(10), newestMs: ago(10), tipMs: ago(10) };
  const wts = [
    { name: 'landed-kept', head: SHA('1'), branch: null, },                  // would be landed rule 2
    { name: 'idle-kept', head: SHA('2'), branch: 'train/k' },                // would be the idle rule
    { name: 'marker-kept', head: SHA('3'), branch: null },                   // kept by the marker
    { name: 'free', head: SHA('4'), branch: null },
  ];
  const s = scripted(wts, { factsOver: { 'landed-kept': old, 'idle-kept': old, 'marker-kept': old, free: old } });
  s.opts.keep = loadKeepList('k.json', 'C:/x', { readFile: () => JSON.stringify({ version: 1, keep: [{ path: '.worktrees/landed-kept', why: 'a' }, { path: '.worktrees/idle-kept', why: 'b' }] }) });
  s.opts.markerExists = (p) => p.endsWith('/marker-kept');
  const r = await sweep(s.opts);
  assert.deepEqual(r.wouldRemove, ['C:/x/.worktrees/free']);
  assert.match(text(r), /WARN kept: C:\/x\/\.worktrees\/landed-kept \(worktree-keep\.json\)/);
  assert.match(text(r), /WARN kept: C:\/x\/\.worktrees\/idle-kept \(worktree-keep\.json\)/);
  assert.match(text(r), /WARN kept: C:\/x\/\.worktrees\/marker-kept \(\.keep-worktree\)/);
  assert.equal(r.keptPaths.length, 3);
  const both = scripted([wts[0]], { factsOver: { 'landed-kept': old } });
  both.opts.keep = s.opts.keep; both.opts.markerExists = () => true;
  assert.match(text(await sweep(both.opts)), /kept: C:\/x\/\.worktrees\/landed-kept \(worktree-keep\.json\)/, 'the file is named when both keep it');
});

test('main: a missing or invalid keep file REFUSES the run (exit 1, the sweep is never called, nothing deleted)', async () => {
  let swept = 0; const errs = []; const logs = [];
  const base = { currency: () => ({ ok: true, mainSha: 'm', paths: [] }), makeGit: () => (args) => (args[0] === 'rev-parse' ? 'C:/x/.git\n' : ''), sweepFn: async () => { swept += 1; return {}; }, log: (l) => logs.push(l), errLog: (l) => errs.push(l) };
  for (const keepFile of ['C:/definitely/not/there.json', new URL('./sweep-idle-worktrees.mjs', import.meta.url).pathname.replace(/^\//, '')]) {
    assert.equal(await main(['--remove'], { ...base, keepFile }), 1);
  }
  assert.equal(swept, 0);
  assert.match(errs.join('\n'), /REFUSED \(keep_list_invalid\)/);
  assert.match(errs.join('\n'), /never read as 'keep nothing'/);
  assert.ok(logs.some((l) => l.includes('"refused":"keep_list_invalid"')));
  assert.ok(fs.existsSync(KEEP_FILE));
});

test('idle rule (Lead p/233#1721): a CLEAN branch worktree with a local-only commit, or with no upstream, is reported unpushed and never removed', () => {
  const wt = { path: process.cwd(), head: SHA('c'), branch: 'storage/t2244-fixes', detached: false, locked: false };
  const exit = (status) => Object.assign(new Error('exit'), { status });
  const mk = (originBranch) => (args) => {
    const line = args.join(' ');
    if (line.includes('--format=%ct')) return String(Math.floor(ago(10) / 1000));
    if (args.includes('status')) return '';           // a clean tree
    if (args.includes('ls-files')) return '';
    if (args[0] === 'merge-base') { if (args[3] === 'origin/main') throw exit(1); throw exit(originBranch); }
    throw new Error('unexpected git call: ' + line);
  };
  for (const [why, status] of [['origin/<branch> exists but lacks the local commit (merge-base exit 1)', 1], ['no origin/<branch> at all (exit 128)', 128]]) {
    const f = gatherFacts(wt, { git: mk(status), mainRoot: 'C:/elsewhere-main', scan: () => ({ newestMs: ago(10), nested: [], links: [], partial: false, error: null }) });
    assert.equal(f.modified, 0); assert.equal(f.untracked, 0);
    assert.equal(f.pushed, false, why);
    const r = evaluateWorktree({ ...f, bornMs: ago(10) }, { nowMs: NOW, idleDays: 3 });
    assert.equal(r.action, 'report', why);
    assert.equal(r.report, 'unpushed', why);
  }
});

// ---- mutation survivors of the first PR-diff run (t/2409): the wip list and --only-landed with a real prunable branch ----
test('wip list: a recorded owner is printed instead of the last committer; a non-wip tree and the main checkout are never listed; a REMOVED tree is not listed', async () => {
  const old = { bornMs: ago(10), newestMs: ago(10), tipMs: ago(10) };
  const s = scripted([
    { name: 't1999-w', head: SHA('1'), branch: null },                     // wip folder, detached
    { name: 'plain', head: SHA('2'), branch: 'train/x' },                  // not wip, not removed (young)
    { name: 'gone-wip', head: SHA('3'), branch: 'wip/gone' },              // wip branch, idle: the idle rule removes it, so it is NOT listed
  ], { factsOver: { 'gone-wip': old } });
  s.opts.ownerOf = (wt) => (wt.path.endsWith('t1999-w') ? 'owner-id-1' : '');
  const r = await sweep(s.opts);
  assert.deepEqual(r.wip.map((w) => [w.path.split('/').pop(), w.owner]), [['t1999-w', 'owner-id-1']]);
  assert.deepEqual(r.wouldRemove, ['C:/x/.worktrees/gone-wip']);
  assert.doesNotMatch(text(r), /WIP C:\/x\/main/);
  assert.match(text(r), /WIP C:\/x\/\.worktrees\/t1999-w \(detached\): owner owner-id-1;/);
});

test('--only-landed with a real prunable branch: it is not a candidate (not hashed, not deleted); without the flag it is', async () => {
  const wts = [{ name: 'qtl-1', head: SHA('1'), branch: null }];
  const mk = () => {
    const s = scripted(wts);
    const g = s.opts.git;
    const old = String(Math.floor(ago(10) / 1000));
    s.opts.git = (args) => {
      if (args[0] === 'for-each-ref' && args.join(' ').includes('--merged')) return 'train/old\n';
      if (args[0] === 'for-each-ref') return `train/old\t${SHA('9')}\t\torigin/train/old\t${old}\n`;
      if (args[0] === 'reflog') return `train/old@{${old}}\n`;
      return g(args);
    };
    return s;
  };
  const wide = await sweep(mk().opts);
  assert.deepEqual(wide.wouldPrune, ['train/old']);
  const narrowOpts = mk().opts; narrowOpts.onlyLanded = true;
  const narrow = await sweep(narrowOpts);
  assert.deepEqual(narrow.wouldPrune, [], 'no branch candidate under --only-landed');
  assert.equal(narrow.candidates, 1, 'only the landed worktree is hashed');
  assert.equal(wide.candidates, 2);
});
