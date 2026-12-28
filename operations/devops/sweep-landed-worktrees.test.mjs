// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/9 (PI rule p/4#32; TL p/12#242): end-to-end arms for operations/devops/sweep-landed-worktrees.sh.
// Each test builds a throwaway origin + clone with real linked worktrees, and points SWEEP_GH at a fake
// `gh` that answers `gh pr view <branch> ...` from a map. Rule under test: remove a worktree only when its
// PR has MERGED (at its head, or with HEAD on origin/main) AND its tree is clean; WARN and skip a merged
// tree that is not clean; never touch an unmerged, PR-less, detached or locked worktree; never --force.
//
// Run: node --test operations/devops/sweep-landed-worktrees.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, writeFileSync, existsSync, chmodSync, readdirSync, utimesSync, mkdirSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, 'sweep-landed-worktrees.sh');
const bash = process.platform === 'win32' ? 'bash.exe' : 'bash';
const haveBash = spawnSync(bash, ['-c', 'true']).status === 0;
const posix = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

function sh(cwd, cmd) {
  const r = spawnSync(bash, ['-c', cmd], { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (r.status !== 0) throw new Error(`${cmd}\n${r.stderr}`);
  return r.stdout.trim();
}

/** origin (bare) + clone `repo` with one commit on main; returns paths and helpers. */
function setup() {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'sweep-'));
  const origin = path.join(tmp, 'origin.git');
  const repo = path.join(tmp, 'repo');
  sh(tmp, `git init -q --bare -b main "${posix(origin)}"`);
  sh(tmp, `git clone -q "${posix(origin)}" "${posix(repo)}" 2>/dev/null; cd "${posix(repo)}" && git config user.email t@t && git config user.name t && git config core.hooksPath /nonexistent && echo a > a.txt && git add a.txt && git commit -qm base && git push -q origin HEAD:main`);
  const prMap = path.join(tmp, 'prs.txt');
  writeFileSync(prMap, '');
  const fakeGh = path.join(tmp, 'gh');
  // gh pr view <branch> --json ... -q ...  ->  "STATE HEADSHA" from prs.txt (branch|STATE|sha), else exit 1.
  writeFileSync(fakeGh, `#!/bin/bash\nline=$(grep "^$3|" "${posix(prMap)}" | head -1)\n[ -z "$line" ] && exit 1\nIFS='|' read -r b s h <<< "$line"\necho "$s $h"\n`);
  chmodSync(fakeGh, 0o755);
  const wt = (name, { commit = false, push = false } = {}) => {
    const p = path.join(tmp, 'wt', name);
    sh(repo, `git worktree add -q -b ${name} "${posix(p)}" origin/main 2>/dev/null || git worktree add -q -b ${name} "${posix(p)}" main`);
    if (commit) sh(p, `echo ${name} > ${name}.txt && git add ${name}.txt && git commit -qm ${name}`);
    if (push) sh(p, 'git push -q origin HEAD:main');
    return { path: p, head: sh(p, 'git rev-parse HEAD') };
  };
  const pr = (branch, state, sha) => sh(tmp, `echo "${branch}|${state}|${sha}" >> "${posix(prMap)}"`);
  // recentMinutes 0 = no idle window, and minAgeHours 0 = no age floor (t/1559), so a worktree made seconds ago can be swept in a test.
  const run = ({ recentMinutes = 0, minAgeHours = 0, env = {}, script = SCRIPT } = {}) => {
    const r = spawnSync(bash, [posix(script)], { cwd: repo, encoding: 'utf8', env: { ...process.env, SWEEP_GH: posix(fakeGh), SWEEP_RECENT_MINUTES: String(recentMinutes), SWEEP_MIN_AGE_HOURS: String(minAgeHours), ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const branchExists = (b) => spawnSync(bash, ['-c', `git rev-parse -q --verify refs/heads/${b}`], { cwd: repo }).status === 0;
  return { repo, wt, pr, run, branchExists };
}

const opts = { skip: !haveBash && 'bash not available' };

// t/3549: the keep list and the marker. The list here is a temp file (SWEEP_KEEP_FILE); relative paths in it start at the main checkout.
function keepFixture(contents) {
  const s = setup();
  const listed = s.wt('listed', { commit: true, push: true });
  const other = s.wt('other', { commit: true, push: true });
  s.pr('listed', 'MERGED', listed.head);
  s.pr('other', 'MERGED', other.head);
  const file = path.join(path.dirname(s.repo), 'keep.json');
  writeFileSync(file, contents ?? JSON.stringify({ version: 1, keep: [{ path: '../wt/listed', why: 'mine' }] }));
  return { s, listed, other, run: () => s.run({ env: { SWEEP_KEEP_FILE: file } }) };
}

test('t/3549: a worktree on the keep list stays; an unlisted one beside it is still removed', opts, () => {
  const { listed, other, run } = keepFixture();
  const r = run();
  assert.match(r.out, /skip .*listed \(listed\): kept \(worktree-keep\.json\)|skip .*listed: kept \(worktree-keep\.json\)/);
  assert.equal(existsSync(listed.path), true, r.out);
  assert.equal(existsSync(other.path), false, r.out);
});

test('t/3549: a worktree carrying the .keep-worktree marker stays', opts, () => {
  const { s, listed, other, run } = keepFixture(JSON.stringify({ version: 1, keep: [] }));
  ignore(s, '.keep-worktree');
  writeFileSync(path.join(listed.path, '.keep-worktree'), '');
  const r = run();
  assert.match(r.out, /listed.*: kept \(\.keep-worktree\)/);
  assert.equal(existsSync(listed.path), true, r.out);
  assert.equal(existsSync(other.path), false, r.out);
});

test('t/3549: an unreadable keep list removes NOTHING, warns, and does not print the completion line', opts, () => {
  const { listed, other, run } = keepFixture('{ not json');
  const r = run();
  assert.match(r.out, /WARN the keep list could not be read/);
  assert.doesNotMatch(r.out, /sweep-landed-worktrees: done/);
  assert.equal(existsSync(listed.path), true, r.out);
  assert.equal(existsSync(other.path), true, r.out);
});

test('t/3549: a keep-list reader that exits 0 and prints nothing removes NOTHING', opts, () => {
  const { s, listed, other } = keepFixture();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sweep-silent-'));
  copyFileSync(SCRIPT, path.join(dir, 'sweep-landed-worktrees.sh'));
  writeFileSync(path.join(dir, 'worktree-keep.mjs'), '');
  const r = s.run({ script: path.join(dir, 'sweep-landed-worktrees.sh') });
  assert.match(r.out, /WARN the keep list could not be read/);
  assert.doesNotMatch(r.out, /sweep-landed-worktrees: done/);
  assert.equal(existsSync(listed.path), true, r.out);
  assert.equal(existsSync(other.path), true, r.out);
});

test('merged PR at its head + clean tree -> removed, local branch deleted', opts, () => {
  const s = setup();
  const w = s.wt('done1', { commit: true });
  s.pr('done1', 'MERGED', w.head);
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /removed .*done1 \(done1, PR MERGED at its head\)/);
  assert.equal(existsSync(w.path), false);
  assert.equal(s.branchExists('done1'), false);
});

test('merged PR, local HEAD BEHIND the PR head (more was pushed from elsewhere) + clean -> removed', opts, () => {
  const s = setup();
  const w = s.wt('behind', { commit: true });
  const prHead = sh(w.path, 'echo two > two.txt && git add two.txt && git commit -qm two && git rev-parse HEAD');
  sh(w.path, 'git reset -q --hard HEAD~1');
  s.pr('behind', 'MERGED', prHead);
  const r = s.run();
  assert.match(r.out, /removed .*behind \(behind, PR MERGED, HEAD within the PR\)/);
  assert.equal(existsSync(w.path), false);
});

// Quality p/119#112: a reused branch name, reset to main with no new commits, must not be swept on the
// strength of its OLD merged PR.
test('a REUSED branch name reset to main (old PR merged, HEAD on main, clean) is NOT swept', opts, () => {
  const s = setup();
  const w = s.wt('reused', { commit: true });
  s.pr('reused', 'MERGED', w.head);
  // The PR lands as a SQUASH commit on main (not the branch's own commit), then the branch name is reused.
  sh(s.repo, 'git checkout -q main && echo squashed > reused.txt && git add reused.txt && git commit -qm "squash of reused" && git push -q origin HEAD:main');
  sh(w.path, 'git fetch -q origin && git reset -q --hard origin/main');
  const r = s.run();
  assert.match(r.out, /skip .*reused \(reused\): HEAD [0-9a-f]+ is neither the PR head/);
  assert.equal(existsSync(w.path), true);
});

test('merged PR but an UNTRACKED file -> WARN naming it, left in place', opts, () => {
  const s = setup();
  const w = s.wt('dirty1', { commit: true });
  s.pr('dirty1', 'MERGED', w.head);
  writeFileSync(path.join(w.path, 'notes.txt'), 'keep me');
  const r = s.run();
  assert.match(r.out, /WARN .*dirty1 \(dirty1\) has merged .* not clean: 0 modified\/staged, 1 untracked/);
  assert.equal(existsSync(path.join(w.path, 'notes.txt')), true);
  assert.equal(s.branchExists('dirty1'), true);
});

test('merged PR but a MODIFIED tracked file -> WARN, left in place', opts, () => {
  const s = setup();
  const w = s.wt('dirty2', { commit: true });
  s.pr('dirty2', 'MERGED', w.head);
  writeFileSync(path.join(w.path, 'a.txt'), 'changed');
  const r = s.run();
  assert.match(r.out, /WARN .*dirty2 .* not clean: 1 modified\/staged, 0 untracked/);
  assert.equal(existsSync(w.path), true);
});

test('a fresh worktree cut from main with NO PR (on origin/main, clean) is never swept', opts, () => {
  const s = setup();
  const w = s.wt('fresh');
  const r = s.run();
  assert.match(r.out, /skip .*fresh \(fresh\): no PR/, 'the skip is logged with its reason (Security p/278#9)');
  assert.doesNotMatch(r.out, /(removed|WOULD remove) .*fresh/);
  assert.equal(existsSync(w.path), true);
});

test('an OPEN PR is left alone, with the skip logged', opts, () => {
  const s = setup();
  const w = s.wt('wip', { commit: true });
  s.pr('wip', 'OPEN', w.head);
  const r = s.run();
  assert.match(r.out, /skip .*wip \(wip\): PR OPEN, not merged/);
  assert.equal(existsSync(w.path), true);
});

test('merged PR but HEAD has a commit that never reached main -> skip with the reason, left in place', opts, () => {
  const s = setup();
  const w = s.wt('extra', { commit: true });
  s.pr('extra', 'MERGED', w.head);
  sh(w.path, 'echo more > more.txt && git add more.txt && git commit -qm more');
  const r = s.run();
  assert.match(r.out, /skip .*extra \(extra\): HEAD [0-9a-f]+ is neither the PR head/);
  assert.equal(existsSync(w.path), true);
});

test('a detached worktree is left alone', opts, () => {
  const s = setup();
  const p = path.join(path.dirname(s.repo), 'wt', 'det');
  sh(s.repo, `git worktree add -q --detach "${posix(p)}" main`);
  const r = s.run();
  assert.equal(r.code, 0);
  assert.equal(existsSync(p), true);
});

test('--dry-run reports WOULD remove and removes nothing', opts, () => {
  const s = setup();
  const w = s.wt('dry', { commit: true });
  s.pr('dry', 'MERGED', w.head);
  const r = spawnSync(bash, [posix(SCRIPT), '--dry-run'], { cwd: s.repo, encoding: 'utf8', env: { ...process.env, SWEEP_GH: posix(path.join(path.dirname(s.repo), 'gh')), SWEEP_RECENT_MINUTES: '0', SWEEP_MIN_AGE_HOURS: '0' } });
  assert.match(`${r.stdout}${r.stderr}`, /WOULD remove .*dry/);
  assert.equal(existsSync(w.path), true);
});

// Security p/278#9 condition 1: an agent mid-work is never swept.
test('merged + clean but a file modified within the idle window (2h default) -> skipped, with the file named', opts, () => {
  const s = setup();
  const w = s.wt('busy', { commit: true });
  s.pr('busy', 'MERGED', w.head);
  const r = s.run({ recentMinutes: 120 });
  assert.match(r.out, /skip .*busy \(busy\): a file was modified in the last 120 minutes/);
  assert.equal(existsSync(w.path), true);
});

test('the shared (main) checkout itself is never a candidate', opts, () => {
  const s = setup();
  const r = s.run();
  // The main checkout's path, followed by a separator, must appear in no skip/removed/WARN line.
  const lines = r.out.split('\n').filter((l) => /sweep-landed-worktrees: (skip|removed|WOULD remove|WARN) /.test(l));
  const mainPath = posix(s.repo);
  assert.ok(lines.every((l) => !l.includes(`${mainPath} `) && !l.includes(`${mainPath}:`)), `main checkout listed:\n${lines.join('\n')}`);
});

// SO p/44#123: a non-forced `git worktree remove` still deletes IGNORED files, including a whole nested
// worktree under an ignored .worktrees/ with its uncommitted WIP. Both arms below delete data on 6d569749e.
const ignore = (s, ...pats) => sh(s.repo, `printf '%s\n' ${pats.map((p) => `'${p}'`).join(' ')} >> "$(git rev-parse --git-common-dir)/info/exclude"`);

test('a merged + clean worktree that CONTAINS another worktree (ignored .worktrees/) is skipped; the inner WIP survives', opts, () => {
  const s = setup();
  ignore(s, '.worktrees/');
  const w = s.wt('outer', { commit: true });
  s.pr('outer', 'MERGED', w.head);
  const inner = path.join(w.path, '.worktrees', 'inner');
  sh(s.repo, `git worktree add -q -b inner "${posix(inner)}" main`);
  writeFileSync(path.join(inner, 'wip.txt'), 'uncommitted work');
  const r = s.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /WARN .*outer \(outer\) has merged but contains another worktree or repo/);
  assert.equal(existsSync(w.path), true);
  assert.equal(existsSync(path.join(inner, 'wip.txt')), true, 'the inner worktree\'s WIP must survive');
});

test('a merged + clean worktree holding an ignored file OUTSIDE the cache allowlist (.env) is skipped; the file survives', opts, () => {
  const s = setup();
  ignore(s, '.env');
  const w = s.wt('secret', { commit: true });
  s.pr('secret', 'MERGED', w.head);
  writeFileSync(path.join(w.path, '.env'), 'X=1');
  const r = s.run();
  assert.match(r.out, /WARN .*secret \(secret\) has merged but holds 1 ignored path\(s\) outside the cache allowlist \(first: \.env\)/);
  assert.equal(existsSync(path.join(w.path, '.env')), true);
});

// t/3544: one exact path, not a file name or a folder. lib/debate is tracked, as in the real repo, so git lists the file itself.
function calibrationWorktree(name, extra) {
  const s = setup();
  ignore(s, 'calibration-config.local.json');
  const w = s.wt(name, { commit: true });
  const head = sh(w.path, 'mkdir -p lib/debate lib/other && echo 1 > lib/debate/k.txt && echo 1 > lib/other/k.txt && git add lib && git commit -qm lib && git rev-parse HEAD');
  s.pr(name, 'MERGED', head);
  sh(w.path, `echo '{}' > lib/debate/calibration-config.local.json && ${extra}`);
  return { s, w, r: s.run() };
}

test('t/3544: the debate engine\'s local calibration file does not block removal', opts, () => {
  const { w, r } = calibrationWorktree('calib', 'true');
  assert.match(r.out, /removed .*calib \(calib, PR MERGED at its head\)/);
  assert.equal(existsSync(w.path), false);
});

test('t/3544: the same file name anywhere else still blocks, and both files survive', opts, () => {
  const { w, r } = calibrationWorktree('calib2', "echo '{}' > lib/other/calibration-config.local.json");
  assert.match(r.out, /WARN .*calib2 \(calib2\) has merged but holds 1 ignored path\(s\) outside the cache allowlist \(first: lib\/other\/calibration-config\.local\.json\)/);
  assert.equal(existsSync(path.join(w.path, 'lib/debate/calibration-config.local.json')), true);
});

test('a merged + clean worktree whose ignored files are ALL cache (node_modules, dist, nested build, *.tsbuildinfo) is removed', opts, () => {
  const s = setup();
  ignore(s, 'node_modules/', 'dist/', 'build/', '*.tsbuildinfo');
  const w = s.wt('cache', { commit: true });
  // lib/ is tracked (as in the real repo), so git reports lib/build/ itself, not a collapsed lib/.
  const head = sh(w.path, 'mkdir -p lib && echo 1 > lib/k.txt && git add lib/k.txt && git commit -qm lib && git rev-parse HEAD');
  s.pr('cache', 'MERGED', head);
  sh(w.path, 'mkdir -p node_modules/x dist lib/build && echo 1 > node_modules/x/i.js && echo 1 > dist/o.js && echo 1 > lib/build/b.js && echo 1 > r.tsbuildinfo');
  const r = s.run();
  assert.match(r.out, /removed .*cache \(cache, PR MERGED at its head\)/);
  assert.equal(existsSync(w.path), false);
});

test('an UNTRACKED dir holding only cache is reported collapsed (lib/) and blocks removal: conservative, never deletes', opts, () => {
  const s = setup();
  ignore(s, 'build/');
  const w = s.wt('collapsed', { commit: true });
  s.pr('collapsed', 'MERGED', w.head);
  sh(w.path, 'mkdir -p lib/build && echo 1 > lib/build/b.js');
  const r = s.run();
  assert.match(r.out, /WARN .*collapsed \(collapsed\) has merged but holds 1 ignored path\(s\) outside the cache allowlist \(first: lib\/\)/);
  assert.equal(existsSync(path.join(w.path, 'lib', 'build', 'b.js')), true);
});

// ---- t/1559: the 24 h age floor (Lead p/233#724; evidence: .worktrees/ps-aph2 removed ~5 h after its owner's last push) ----
const HOUR = 3600;
/** Makes a merged, clean worktree whose tip commit, creation (.git file) and files are all `hoursOld` hours old. */
function agedWorktree(s, name, hoursOld, { fileHours = hoursOld, tipHours = hoursOld, bornHours = hoursOld } = {}) {
  const w = s.wt(name, { commit: false });
  const tipDate = `${Math.floor(Date.now() / 1000) - tipHours * HOUR} +0000`;
  sh(w.path, `echo ${name} > ${name}.txt && git add ${name}.txt && GIT_AUTHOR_DATE="${tipDate}" GIT_COMMITTER_DATE="${tipDate}" git commit -qm ${name}`);
  const head = sh(w.path, 'git rev-parse HEAD');
  s.pr(name, 'MERGED', head);
  const at = (h) => new Date(Date.now() - h * HOUR * 1000);
  for (const f of readdirSync(w.path)) if (f !== '.git') utimesSync(path.join(w.path, f), at(fileHours), at(fileHours));
  utimesSync(path.join(w.path, '.git'), at(bornHours), at(bornHours));
  return { ...w, head };
}

test('t/1559: a merged, clean worktree whose tip is 5 h old is KEPT by the 24 h floor (the ps-aph2 case)', opts, () => {
  const s = setup();
  const w = agedWorktree(s, 'young', 5);
  const r = s.run({ recentMinutes: 120, minAgeHours: 24 });
  assert.match(r.out, /skip .*young \(young\): the branch tip is newer than 24 h \(5 h old; age floor, t\/1559\)/);
  assert.equal(existsSync(w.path), true);
  assert.equal(s.branchExists('young'), true);
});

test('t/1559: the same worktree at 25 h old (tip, creation and files) IS removed', opts, () => {
  const s = setup();
  const w = agedWorktree(s, 'old', 25);
  const r = s.run({ recentMinutes: 120, minAgeHours: 24 });
  assert.match(r.out, /removed .*old \(old, PR MERGED at its head\)/);
  assert.equal(existsSync(w.path), false);
});

test('t/1559: the floor is MORE than N hours on each of the three clocks: tip, creation, files', opts, () => {
  const s = setup();
  const tip = agedWorktree(s, 'tipnew', 25, { tipHours: 5 });
  const born = agedWorktree(s, 'bornnew', 25, { bornHours: 5 });
  const file = agedWorktree(s, 'filenew', 25, { fileHours: 5 });
  const r = s.run({ recentMinutes: 120, minAgeHours: 24 });
  assert.match(r.out, /skip .*tipnew \(tipnew\): the branch tip is newer than 24 h/);
  assert.match(r.out, /skip .*bornnew \(bornnew\): the worktree is newer than 24 h/);
  assert.match(r.out, /skip .*filenew \(filenew\): a file was modified in the last 24 h/);
  for (const w of [tip, born, file]) assert.equal(existsSync(w.path), true);
});

test('t/1559: an unreadable time is a skip (fail closed): a failing stat keeps the worktree', opts, () => {
  const s = setup();
  const w = agedWorktree(s, 'nostat', 25);
  const bin = mkdtempSync(path.join(os.tmpdir(), 'sweep-nostat-'));
  writeFileSync(path.join(bin, 'stat'), '#!/bin/sh\nexit 1\n'); chmodSync(path.join(bin, 'stat'), 0o755);
  const r = s.run({ recentMinutes: 120, minAgeHours: 24, env: { PATH: `${posix(bin)}:${process.env.PATH}` } });
  assert.match(r.out, /skip .*nostat \(nostat\): the worktree's creation time is unreadable; fail closed/);
  assert.equal(existsSync(w.path), true);
});

test('t/1559: the default floor is 24 h when SWEEP_MIN_AGE_HOURS is unset or not a number; 0 turns it off', opts, () => {
  const s = setup();
  const w = agedWorktree(s, 'dflt', 5);
  const unsetEnv = { ...process.env, SWEEP_GH: posix(path.join(path.dirname(s.repo), 'gh')), SWEEP_RECENT_MINUTES: '120' }; delete unsetEnv.SWEEP_MIN_AGE_HOURS;
  const unset = spawnSync(bash, [posix(SCRIPT)], { cwd: s.repo, encoding: 'utf8', env: unsetEnv });
  assert.match(`${unset.stdout}${unset.stderr}`, /skip .*dflt \(dflt\): the branch tip is newer than 24 h/);
  const junk = s.run({ recentMinutes: 120, env: { SWEEP_MIN_AGE_HOURS: 'abc' } });
  assert.match(junk.out, /skip .*dflt \(dflt\): the branch tip is newer than 24 h/);
  assert.equal(existsSync(w.path), true);
  const off = s.run({ recentMinutes: 120, minAgeHours: 0 });
  assert.match(off.out, /removed .*dflt/);
});

test('t/1559: an unreadable tip commit time is a skip (fail closed): a git that cannot read the tip date keeps the worktree', opts, () => {
  const s = setup();
  const w = agedWorktree(s, 'nodate', 25);
  const realGit = sh(s.repo, 'command -v git');
  const bin = mkdtempSync(path.join(os.tmpdir(), 'sweep-nodate-'));
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" log -1 --format=%ct "*) exit 1 ;; esac\nexec "${realGit}" "$@"\n`);
  chmodSync(path.join(bin, 'git'), 0o755);
  const r = s.run({ recentMinutes: 120, minAgeHours: 24, env: { PATH: `${posix(bin)}:${process.env.PATH}` } });
  assert.match(r.out, /skip .*nodate \(nodate\): the branch tip's commit time is unreadable; fail closed/);
  assert.equal(existsSync(w.path), true);
});

// ---- t/2310 (Lead p/233#1534): `poviewer/` = a top-level dir that is untracked/ignored and holds ONLY node_modules (the leftover of a workspace package that no longer exists on main) ----
test('t/2310: a collapsed ignored dir whose ONLY content is node_modules (any depth) does not block removal (the poviewer/ case)', opts, () => {
  const s = setup();
  ignore(s, 'node_modules/');
  const w = s.wt('poviewer-leftover', { commit: true });
  s.pr('poviewer-leftover', 'MERGED', w.head);
  sh(w.path, 'mkdir -p poviewer/node_modules/x/node_modules/y && echo 1 > poviewer/node_modules/x/i.js && echo 1 > poviewer/node_modules/x/node_modules/y/j.js');
  const r = s.run();
  assert.match(r.out, /removed .*poviewer-leftover \(poviewer-leftover, PR MERGED at its head\)/, r.out);
  assert.equal(existsSync(w.path), false);
});

test('t/2310: a collapsed dir holding node_modules AND any other ignored file (a .env, a scratch file) still BLOCKS, and the file survives', opts, () => {
  const s = setup();
  ignore(s, 'node_modules/', '*.secret');
  const w = s.wt('poviewer-secret', { commit: true });
  s.pr('poviewer-secret', 'MERGED', w.head);
  sh(w.path, 'mkdir -p poviewer/node_modules/x && echo 1 > poviewer/node_modules/x/i.js && echo K=1 > poviewer/keep.secret');
  const r = s.run();
  assert.match(r.out, /WARN .*poviewer-secret \(poviewer-secret\) has merged but holds \d+ ignored path\(s\) outside the cache allowlist \(first: poviewer\/\)/, r.out);
  assert.equal(existsSync(path.join(w.path, 'poviewer', 'keep.secret')), true);
});

test('t/2310: the dir must be ENTIRELY node_modules: a sibling of node_modules at depth (poviewer/sub/keep.secret) blocks too', opts, () => {
  const s = setup();
  ignore(s, 'node_modules/', '*.secret');
  const w = s.wt('poviewer-deep', { commit: true });
  s.pr('poviewer-deep', 'MERGED', w.head);
  sh(w.path, 'mkdir -p poviewer/node_modules/x poviewer/sub && echo 1 > poviewer/node_modules/x/i.js && echo K=1 > poviewer/sub/keep.secret');
  const r = s.run();
  assert.match(r.out, /WARN .*poviewer-deep .*outside the cache allowlist \(first: poviewer\/\)/, r.out);
  assert.equal(existsSync(path.join(w.path, 'poviewer', 'sub', 'keep.secret')), true);
});

test('t/2310: a collapsed dir holding only a build/ (not node_modules) stays blocking: the existing conservative rule is unchanged', opts, () => {
  const s = setup();
  ignore(s, 'build/', 'node_modules/');
  const w = s.wt('collapsed-build', { commit: true });
  s.pr('collapsed-build', 'MERGED', w.head);
  sh(w.path, 'mkdir -p lib/build lib/node_modules/q && echo 1 > lib/build/b.js && echo 1 > lib/node_modules/q/i.js');
  const r = s.run();
  assert.match(r.out, /WARN .*collapsed-build .*outside the cache allowlist \(first: lib\/\)/, r.out);
  assert.equal(existsSync(path.join(w.path, 'lib', 'build', 'b.js')), true);
});

test('t/2310: --dry-run reports WOULD remove for the poviewer/ case and removes nothing', opts, () => {
  const s = setup();
  ignore(s, 'node_modules/');
  const w = s.wt('poviewer-dry', { commit: true });
  s.pr('poviewer-dry', 'MERGED', w.head);
  sh(w.path, 'mkdir -p poviewer/node_modules/x && echo 1 > poviewer/node_modules/x/i.js');
  const dry =spawnSync(bash, [posix(SCRIPT), '--dry-run'], { cwd: s.repo, encoding: 'utf8', env: { ...process.env, SWEEP_GH: posix(path.join(path.dirname(s.repo), 'gh')), SWEEP_RECENT_MINUTES: '0', SWEEP_MIN_AGE_HOURS: '0' } });
  assert.match(`${dry.stdout}${dry.stderr}`, /WOULD remove .*poviewer-dry/);
  assert.equal(existsSync(w.path), true);
});

test('t/2310: FAIL CLOSED: if looking inside the collapsed dir fails, it stays listed and blocks (a find that errors for that call only)', opts, () => {
  const s = setup();
  ignore(s, 'node_modules/');
  const w = s.wt('poviewer-failclosed', { commit: true });
  s.pr('poviewer-failclosed', 'MERGED', w.head);
  sh(w.path, 'mkdir -p poviewer/node_modules/x && echo 1 > poviewer/node_modules/x/i.js');
  // A `find` that fails ONLY for the new call (the only one using -mindepth); every other find is the real one.
  const bin = mkdtempSync(path.join(os.tmpdir(), 'sweepfind-'));
  writeFileSync(path.join(bin, 'find'), '#!/bin/sh\nfor a in "$@"; do [ "$a" = -mindepth ] && exit 1; done\nexec /usr/bin/find "$@"\n');
  chmodSync(path.join(bin, 'find'), 0o755);
  const r = s.run({ env: { PATH: `${posix(bin)}:${process.env.PATH}` } });
  assert.match(r.out, /WARN .*poviewer-failclosed .*outside the cache allowlist \(first: poviewer\/\)/, r.out);
  assert.equal(existsSync(w.path), true);
});

// ---- t/2986: time budget, half-removed worktrees, junctions, and a run killed mid-removal ----

test('t/2986: with too little of the budget left no removal is started; it is deferred and reported', opts, () => {
  const s = setup();
  const w = s.wt('late', { commit: true });
  s.pr('late', 'MERGED', w.head);
  const r = s.run({ env: { SWEEP_BUDGET_SECONDS: '100', SWEEP_REMOVAL_SECONDS: '300' } });
  assert.match(r.out, /skip .*late \(late\): deferred to the next run/);
  assert.equal(existsSync(w.path), true);
  assert.equal(s.branchExists('late'), true);
  assert.match(r.out, /sweep-landed-worktrees: done/);
});

test('t/2986: a junction that points OUTSIDE the worktree is not followed by the removal', opts, () => {
  const s = setup();
  writeFileSync(path.join(s.repo, '.git', 'info', 'exclude'), 'node_modules\n', { flag: 'a' });
  const w = s.wt('linked', { commit: true });
  s.pr('linked', 'MERGED', w.head);
  const outside = mkdtempSync(path.join(os.tmpdir(), 'sweep-outside-'));
  writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  mkdirSync(path.join(w.path, 'node_modules'));
  symlinkSync(outside, path.join(w.path, 'node_modules', 'out'), 'junction');
  const r = s.run();
  assert.match(r.out, /removed .*linked \(linked/);
  assert.equal(existsSync(path.join(outside, 'keep.txt')), true);
});

test('t/2986: a run KILLED mid-removal has named the worktree, and the next run reports it as half-removed and leaves it', opts, () => {
  const s = setup();
  const w = s.wt('torn', { commit: true });
  s.pr('torn', 'MERGED', w.head);
  // git() stands in for a removal the task limit cuts off: the .git file is gone, the files are still there, the script dies.
  const hook = path.join(mkdtempSync(path.join(os.tmpdir(), 'sweep-kill-')), 'env.sh');
  writeFileSync(hook, 'git() { if [ "$1 $2" = "worktree remove" ]; then rm -f "$3/.git"; kill -9 $$ $BASHPID; fi; command git "$@"; }\n');
  const killed = s.run({ env: { BASH_ENV: posix(hook) } });
  assert.notEqual(killed.code, 0);
  assert.match(killed.out, /removing .*torn \(torn\)/);
  assert.doesNotMatch(killed.out, /sweep-landed-worktrees: done/);
  const next = s.run();
  assert.match(next.out, /WARN .*torn \(torn\) is half-removed/);
  assert.equal(existsSync(path.join(w.path, 'torn.txt')), true);
  assert.equal(s.branchExists('torn'), true);
});

test('t/2986: a removal that leaves its folder behind is logged "removed, folder left", with nothing more deleted', opts, () => {
  const s = setup();
  const w = s.wt('done9', { commit: true });
  s.pr('done9', 'MERGED', w.head);
  // A git that succeeds at `worktree remove` and leaves empty directories, as on 12-24 (ps-slot).
  const shim = path.join(s.repo, '..', 'leave-folder.sh');
  writeFileSync(shim, 'git() { command git "$@"; local rc=$?; if [ "$1 $2" = "worktree remove" ]; then mkdir -p "$3/lib"; fi; return $rc; }\n');
  const r = s.run({ env: { BASH_ENV: posix(shim) } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /removed .*done9 \(done9, PR MERGED at its head\)/);
  assert.match(r.out, /removed, folder left: .*done9/);
  assert.equal(existsSync(path.join(w.path, 'lib')), true);
});

// t/3544: links under node_modules, git's own error, and folders git no longer lists.
function linkedWorktree(name, target) {
  const s = setup();
  ignore(s, 'node_modules/');
  const w = s.wt(name, { commit: true, push: true });
  s.pr(name, 'MERGED', w.head);
  const nm = path.join(w.path, 'node_modules');
  mkdirSync(path.join(nm, '.pnpm', 'pkg'), { recursive: true });
  writeFileSync(path.join(nm, '.pnpm', 'pkg', 'a.js'), '1');
  symlinkSync(target ?? path.join(nm, '.pnpm', 'pkg'), path.join(nm, 'pkg'), 'junction');
  return { s, w };
}

test('t/3544: links inside node_modules are cleared first, so the whole folder goes', opts, () => {
  const { s, w } = linkedWorktree('linkin');
  const r = s.run();
  assert.match(r.out, /removed .*linkin \(linkin/);
  assert.doesNotMatch(r.out, /folder left/);
  assert.equal(existsSync(w.path), false, r.out);
});

test('t/3544: junctions pointing OUTSIDE, node_modules itself included, are cleared and their targets survive', opts, () => {
  const outside = mkdtempSync(path.join(os.tmpdir(), 'sweep-outside-'));
  mkdirSync(path.join(outside, 'pkg'));
  writeFileSync(path.join(outside, 'pkg', 'keep.txt'), 'keep');
  const s = setup();
  ignore(s, 'node_modules');
  const w = s.wt('linkout', { commit: true, push: true });
  s.pr('linkout', 'MERGED', w.head);
  mkdirSync(path.join(w.path, 'lib'));
  symlinkSync(outside, path.join(w.path, 'node_modules'), 'junction');
  symlinkSync(path.join(outside, 'pkg'), path.join(w.path, 'lib', 'node_modules'), 'junction');
  const r = s.run();
  assert.doesNotMatch(r.out, /folder left/);
  assert.equal(existsSync(w.path), false, r.out);
  assert.equal(existsSync(path.join(outside, 'pkg', 'keep.txt')), true, r.out);
});

test('t/3544: a failed removal prints git\'s own words and what is true of the folder', opts, () => {
  const s = setup();
  const w = s.wt('refused', { commit: true });
  s.pr('refused', 'MERGED', w.head);
  const shim = path.join(s.repo, '..', 'fail-remove.sh');
  writeFileSync(shim, 'git() { if [ "$1 $2" = "worktree remove" ]; then echo "error: failed to delete: Function not implemented" >&2; return 255; fi; command git "$@"; }\n');
  const intact = s.run({ env: { BASH_ENV: posix(shim) } });
  assert.match(intact.out, /WARN could not remove .*refused; still a worktree, tracked files intact.*git: error: failed to delete: Function not implemented/);
  writeFileSync(shim, 'git() { if [ "$1 $2" = "worktree remove" ]; then rm -f "$3/.git"; echo "error: boom" >&2; return 255; fi; command git "$@"; }\n');
  const torn = s.run({ env: { BASH_ENV: posix(shim) } });
  assert.match(torn.out, /WARN could not remove .*refused; PARTLY DELETED: it has no \.git.*git: error: boom/);
  assert.equal(s.branchExists('refused'), true);
});

test('t/3544: a folder under .worktrees/ that git does not list is named once and left alone', opts, () => {
  const s = setup();
  sh(s.repo, 'git worktree add -q -b live .worktrees/live main');
  mkdirSync(path.join(s.repo, '.worktrees', 'leftover', 'lib'), { recursive: true });
  const r = s.run();
  assert.match(r.out, /WARN folder\(s\) under \.worktrees\/ that are not git worktrees[^\n]*: leftover$/m);
  assert.equal(existsSync(path.join(s.repo, '.worktrees', 'leftover', 'lib')), true);
});

test('t/2986: an ordinary removal logs no folder left', opts, () => {
  const s = setup();
  const w = s.wt('done10', { commit: true });
  s.pr('done10', 'MERGED', w.head);
  assert.doesNotMatch(s.run().out, /folder left/);
});
