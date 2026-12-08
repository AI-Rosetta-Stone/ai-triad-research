// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1545: the pre-push pass marker. A retry after a lost push race on a shared feat/* branch ran the full lock wait plus a full
// `vitest related` again. After a GREEN vitest step the hook writes a marker (outside the repo); the next push of that branch in
// that worktree runs `vitest related` on the DELTA only. TL conditions (t/1545#3), each tested here against the REAL script in a scratch
// repo with a stub pnpm that records every vitest call:
//   1. the marker is bound to the tested TREE hash + the hook version + a config hash: a changed lockfile or a changed hook forces a FULL run;
//   2. the delta is every differing file, including another owner's rebased-in one, and a file dropped from the run fails a test;
//   3. the marker is outside the repo and each use logs 'delta run: N files, M tests'.
// Plus a scripted 5-producer scenario: five clones push to one feature branch, four lose the race, and every one lands on attempt 1 or 2
// with no bypass, the retry running only the files the others pushed.
// Run: node --test operations/devops/pre-push-marker.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CHECKS = path.join(here, 'pre-push-checks.sh');
const SH = ['sh', 'C:\\Program Files\\Git\\bin\\sh.exe'].find((c) => spawnSync(c, ['-c', 'exit 0']).status === 0);
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const skip = !SH && 'needs sh';

// Stub pnpm: one "vitest|<args>" line per vitest call, a vitest-like summary, and a failure when an argument contains FAILME.
const STUB = `#!/bin/sh
case " $* " in
  *" vitest "*) kind=vitest ;;
  *" eslint "*) kind=eslint ;;
  *) exit 0 ;;
esac
printf '%s|%s\\n' "$kind" "$*" >> "$STUB_LOG"
if [ "$kind" = vitest ]; then
  n=0; for a in "$@"; do case "$a" in *.ts) n=$((n+1)) ;; esac; done
  echo " Tests  $n passed ($n)"
fi
case "$*" in *FAILME*) exit 1 ;; esac
exit 0
`;

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: cleanEnv }).trim();
const ts = (rel) => `taxonomy-editor/src/renderer/${rel}`;

function makeRepo() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1545-'));
  git(r, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['core.autocrlf', 'false'], ['user.email', 't@example.invalid'], ['user.name', 't']]) git(r, 'config', k, v);
  fs.mkdirSync(path.join(r, 'operations', 'devops'), { recursive: true });
  fs.copyFileSync(CHECKS, path.join(r, 'operations', 'devops', 'pre-push-checks.sh'));
  fs.writeFileSync(path.join(r, 'README.md'), 'scratch\n');
  fs.writeFileSync(path.join(r, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'base');
  fs.mkdirSync(path.join(r, 'taxonomy-editor', 'node_modules'), { recursive: true });
  return r;
}
function commitFiles(r, files, msg = 'change') {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(r, rel)), { recursive: true });
    fs.writeFileSync(path.join(r, rel), text);
  }
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', msg);
  return git(r, 'rev-parse', 'HEAD');
}
function newEnv() {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't1545bin-'));
  fs.writeFileSync(path.join(bin, 'pnpm'), STUB, { mode: 0o755 });
  return { bin, marker: path.join(bin, 'marker'), lock: path.join(bin, 'lock') };
}
/** Runs the hook for base..head in repo r. `env` carries this producer's marker dir. */
function hook(r, e, base, head, extra = {}) {
  const log = path.join(e.bin, `calls-${Math.random().toString(36).slice(2)}.txt`);
  const res = spawnSync(SH, [path.join(r, 'operations/devops/pre-push-checks.sh'), base, head], {
    cwd: r, encoding: 'utf8',
    env: { ...cleanEnv, PATH: `${e.bin}${path.delimiter}${process.env.PATH}`, STUB_LOG: log, AITRIAD_PREPUSH_LOCK_DIR: e.lock, AITRIAD_PREPUSH_MARKER_DIR: e.marker, ...extra },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).filter((c) => c.startsWith('vitest|')) : [];
  const files = calls.flatMap((c) => c.split(/\s+/).filter((t) => t.endsWith('.ts'))).map((f) => f.replace(/\\/g, '/').replace(/^.*?\/(taxonomy-editor|lib)\//, '$1/'));
  return { res, out: `${res.stdout}${res.stderr}`, calls, files };
}
const cleanup = (...dirs) => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); };
const markerFiles = (e) => (fs.existsSync(e.marker) ? fs.readdirSync(e.marker) : []);

test('t/1545: the first push is a FULL run and writes a marker outside the repo; nothing is written inside the repo', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const head = commitFiles(r, { [ts('a/A.ts')]: 'export const a = 1;\n', [ts('b/B.ts')]: 'export const b = 1;\n' });
    const x = hook(r, e, base, head);
    assert.equal(x.res.status, 0, x.out.slice(-1500));
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts')]);
    assert.match(x.out, /full run \(no pass marker/);
    assert.equal(markerFiles(e).length, 1, 'one marker written, outside the repo');
    assert.equal(git(r, 'status', '--porcelain', '--untracked-files=all'), '', 'the repo is untouched: no marker file inside it');
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (2): after a pass, a retry whose tree gained ANOTHER OWNER\'s rebased-in file and the pusher\'s own edit runs ONLY those two files, and logs the count', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: 'export const a = 1;\n', [ts('b/B.ts')]: 'export const b = 1;\n', [ts('c/C.ts')]: 'export const c = 1;\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    // another owner's file arrives (a rebase brings it in) and the pusher edits A:
    const h2 = commitFiles(r, { [ts('other/Other.ts')]: 'export const o = 1;\n', [ts('a/A.ts')]: 'export const a = 2;\n' });
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1500));
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('other/Other.ts')], 'every differing file runs, the unchanged B and C do not');
    assert.match(x.out, /delta run: 2 files, 2 tests/);
    // the delta run's pass becomes the new marker: a third push with nothing new differs by nothing
    const h3 = commitFiles(r, { 'README.md': 'changed\n' });
    const y = hook(r, e, base, h3);
    assert.equal(y.res.status, 0, y.out.slice(-1500));
    assert.equal(y.files.length, 0, 'a non-TS change leaves no vitest file');
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (2, mutant guard): EVERY file in the tree delta reaches vitest: the files run equal git\'s own diff of the tested and pushed trees', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: 'export const a = 1;\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const h2 = commitFiles(r, { [ts('x/X1.ts')]: '1\n', [ts('x/X2.ts')]: '2\n', [ts('y/Y1.ts')]: '3\n', [ts('a/A.ts')]: 'export const a = 9;\n' });
    const want = git(r, 'diff', '--name-only', '--no-renames', '--diff-filter=d', `${h1}^{tree}`, `${h2}^{tree}`).split('\n').filter((f) => f.endsWith('.ts')).sort();
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1500));
    assert.deepEqual([...x.files].sort(), want, 'a delta file dropped from the run is a failure of this test');
    assert.equal(want.length, 4);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (1): a marker plus a changed LOCKFILE forces a full run, with a WARN', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', [ts('b/B.ts')]: '2\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const h2 = commitFiles(r, { 'pnpm-lock.yaml': 'lockfileVersion: 9\n# changed\n', [ts('c/C.ts')]: '3\n' });
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1500));
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts'), ts('c/C.ts')], 'the FULL set runs, not the delta');
    assert.match(x.out, /WARN vitest: full run \(a package\.json, lockfile/);
    assert.doesNotMatch(x.out, /delta run:/);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (1): a marker plus a changed HOOK forces a full run, with a WARN', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', [ts('b/B.ts')]: '2\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const hookPath = path.join(r, 'operations', 'devops', 'pre-push-checks.sh');
    fs.appendFileSync(hookPath, '\n# a changed hook\n');
    const h2 = commitFiles(r, { [ts('c/C.ts')]: '3\n' });
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1500));
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts'), ts('c/C.ts')]);
    assert.match(x.out, /WARN vitest: full run \(the pre-push hook changed/);
  } finally { cleanup(r, e.bin); }
});

test('t/1545: a changed vite config, its imports, a setup file, the CHANGELOG or a package.json forces a full run; so does a deleted file under taxonomy-editor/', { skip }, () => {
  for (const [name, change, re] of [
    ['vite.config.ts (the real taxonomy-editor config: its test block, aliases and setup)', () => ({ 'taxonomy-editor/vite.config.ts': 'export default {};\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['vite-asset-inline.ts (imported by vite.config.ts)', () => ({ 'taxonomy-editor/scripts/vite-asset-inline.ts': 'export const assetsInlineLimit = 1;\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['test-setup.ts (setupFiles)', () => ({ 'taxonomy-editor/src/renderer/test-setup.ts': 'export {};\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['future-clock-setup.ts (setupFiles)', () => ({ 'taxonomy-editor/src/renderer/future-clock-setup.ts': 'export {};\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['lib-timeout-setup.ts (setupFiles)', () => ({ 'taxonomy-editor/src/renderer/lib-timeout-setup.ts': 'export {};\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['dataRootGuardGlobalSetup.ts (globalSetup)', () => ({ 'lib/test-support/dataRootGuardGlobalSetup.ts': 'export {};\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['CHANGELOG.md (read by vite.config.ts into __CHANGELOG_MD__)', () => ({ 'CHANGELOG.md': '# changed\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
    ['package.json', () => ({ 'taxonomy-editor/package.json': '{"name":"x"}\n' }), /a package\.json, lockfile, tsconfig, vite\/vitest config/],
  ]) {
    const r = makeRepo(); const e = newEnv();
    fs.mkdirSync(path.join(r, 'lib', 'node_modules'), { recursive: true });   // a lib/ change makes lib's TypeScript checks due
    try {
      const base = git(r, 'rev-parse', 'HEAD');
      const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', [ts('b/B.ts')]: '2\n' });
      assert.equal(hook(r, e, base, h1).res.status, 0, name);
      const h2 = commitFiles(r, { ...change(), [ts('c/C.ts')]: '3\n' });
      const x = hook(r, e, base, h2);
      assert.equal(x.files.length >= 2, true, `${name}: full run, got ${x.files.length} files: ${x.out.slice(-400)}`);
      assert.match(x.out, re, name);
    } finally { cleanup(r, e.bin); }
  }
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', [ts('b/B.ts')]: '2\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    git(r, 'rm', '-q', ts('b/B.ts')); git(r, 'commit', '-q', '-m', 'delete');
    const h2 = commitFiles(r, { [ts('c/C.ts')]: '3\n' });
    const x = hook(r, e, base, h2);
    assert.match(x.out, /WARN vitest: full run \(a file under taxonomy-editor\/ or lib\/ was deleted or renamed/);
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('c/C.ts')]);
  } finally { cleanup(r, e.bin); }
});

test('t/1545: a marker is per worktree AND branch; a dirty working tree neither uses nor writes one; AITRIAD_PREPUSH_MARKER=off disables it', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    git(r, 'checkout', '-q', '-b', 'feat/one');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    assert.equal(markerFiles(e).length, 1);
    // another branch of the same worktree has no marker
    git(r, 'checkout', '-q', '-b', 'feat/two');
    const h2 = commitFiles(r, { [ts('b/B.ts')]: '2\n' });
    const other = hook(r, e, base, h2);
    assert.match(other.out, /full run \(no pass marker/);
    assert.equal(markerFiles(e).length, 2, 'one marker per branch');
    // dirty tree: no marker used even though one exists for this branch
    fs.writeFileSync(path.join(r, ts('b/B.ts')), 'locally edited\n');
    const dirty = hook(r, e, base, h2);
    assert.match(dirty.out, /full run \(the working tree is not exactly the pushed commit/);
    git(r, 'checkout', '-q', '--', ts('b/B.ts'));
    // off switch
    const off = hook(r, e, base, h2, { AITRIAD_PREPUSH_MARKER: 'off' });
    assert.match(off.out, /the pass marker is off/);
  } finally { cleanup(r, e.bin); }
});

test('t/1545: a failing delta run blocks the push and does NOT advance the marker (the next retry still compares to the last GREEN tree)', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const markerPath = path.join(e.marker, markerFiles(e)[0]);
    const before = fs.readFileSync(markerPath, 'utf8');
    const h2 = commitFiles(r, { [ts('FAILME.ts')]: '2\n' });
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 1, x.out.slice(-1500));
    assert.match(x.out, /FAIL\s+taxonomy-editor: vitest related, DELTA only/);
    assert.equal(fs.readFileSync(markerPath, 'utf8'), before, 'the marker still names the last green tree');
  } finally { cleanup(r, e.bin); }
});

test('t/1545 acceptance: five producers push to ONE feature branch; four lose the race; every one lands on attempt 1 or 2, none bypasses the hook, and a retry runs only the files the others pushed', { skip }, () => {
  const origin = fs.mkdtempSync(path.join(os.tmpdir(), 't1545o-'));
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  const seed = makeRepo();
  git(seed, 'remote', 'add', 'origin', origin); git(seed, 'push', '-q', 'origin', 'main');
  const producers = [];
  const dirs = [origin, seed];
  try {
    for (let i = 1; i <= 5; i++) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `t1545p${i}-`));
      execFileSync('git', ['clone', '-q', origin, dir], { env: cleanEnv });
      for (const [k, v] of [['core.autocrlf', 'false'], ['user.email', 't@example.invalid'], ['user.name', `p${i}`]]) git(dir, 'config', k, v);
      fs.mkdirSync(path.join(dir, 'taxonomy-editor', 'node_modules'), { recursive: true });
      git(dir, 'checkout', '-q', '-b', 'feat/x');
      dirs.push(dir);
      producers.push({ i, dir, e: newEnv(), own: ts(`p${i}/P${i}.ts`), attempts: 0, hookRuns: [] });
    }
    const baseOf = (p) => git(p.dir, 'merge-base', 'origin/main', 'HEAD');
    // everyone commits and runs the hook on their own work BEFORE anyone pushes (the 10-20 min window)
    for (const p of producers) {
      const head = commitFiles(p.dir, { [p.own]: `export const p${p.i} = 1;\n` });
      const x = hook(p.dir, p.e, baseOf(p), head);
      assert.equal(x.res.status, 0, x.out.slice(-800));
      assert.deepEqual([...x.files], [p.own], `p${p.i}: the first attempt is a full run of their own file`);
      p.attempts = 1;
    }
    // then they push in turn; whoever finds the branch moved rebases onto it and retries the hook
    for (const p of producers) {
      let landed = false;
      while (!landed) {
        const push = spawnSync('git', ['-C', p.dir, 'push', 'origin', 'HEAD:refs/heads/feat/x'], { encoding: 'utf8', env: cleanEnv });
        if (push.status === 0) { landed = true; break; }
        assert.ok(p.attempts < 2, `p${p.i} lost a second race: the scenario is serial, so this must not happen`);
        git(p.dir, 'fetch', '-q', 'origin');
        git(p.dir, 'rebase', '-q', 'origin/feat/x');
        const head = git(p.dir, 'rev-parse', 'HEAD');
        const x = hook(p.dir, p.e, baseOf(p), head);   // never AITRIAD_PREPUSH=skip, never --no-verify
        assert.equal(x.res.status, 0, x.out.slice(-800));
        p.attempts += 1;
        const others = producers.filter((q) => q.i < p.i).map((q) => q.own).sort();
        assert.deepEqual([...x.files].sort(), others, `p${p.i}: the retry runs ONLY the files the others pushed, not the full set`);
        assert.match(x.out, new RegExp(`delta run: ${others.length} files, ${others.length} tests`));
        p.hookRuns.push(x.files.length);
      }
    }
    for (const p of producers) assert.ok(p.attempts <= 2, `p${p.i} took ${p.attempts} attempts`);
    assert.equal(producers.filter((p) => p.attempts === 2).length, 4, 'four of the five lost the race once');
    assert.equal(git(origin, 'rev-list', '--count', 'main..feat/x'), '5', 'all five commits are on the branch');
  } finally { cleanup(...dirs, ...producers.map((p) => p.e.bin)); }
});

test('t/1545: the source keeps the marker outside the repo and logs the count (the TL conditions are in the script)', () => {
  const src = fs.readFileSync(CHECKS, 'utf8');
  assert.match(src, /MARKER_DIR=\$\{AITRIAD_PREPUSH_MARKER_DIR:-\$\{LOCALAPPDATA:-\$\{XDG_CACHE_HOME:-\$HOME\/\.cache\}\}\/aitriad\/prepush-pass\}/);
  assert.match(src, /delta run: \$dn files, \$\(vitest_test_count\) tests/);
  assert.match(src, /marker_hook_version/);
  assert.match(src, /marker_config_hash/);
  assert.doesNotMatch(src, /\.git\/prepush|\$ROOT\/\.prepush/, 'no marker path inside the repo');
});

test('t/1545: a marker whose recorded worktree is not this one is refused (defence in depth beside the per-worktree file key)', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const mp = path.join(e.marker, markerFiles(e)[0]);
    fs.writeFileSync(mp, fs.readFileSync(mp, 'utf8').replace(/^root=.*$/m, 'root=/some/other/worktree'));
    const h2 = commitFiles(r, { [ts('b/B.ts')]: '2\n' });
    const x = hook(r, e, base, h2);
    assert.match(x.out, /WARN vitest: full run \(the pass marker is from another worktree\)/);
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts')]);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (2, Lead review): a file a rebase brings in FROM MAIN (in the tree diff, not in base..head) is in the delta even though the pusher never touched it', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const shared = ts('shared/Shared.ts');
    commitFiles(r, { [shared]: 'export const s = 1;\n' }, 'main: shared');
    git(r, 'checkout', '-q', '-b', 'feat/x');
    const base1 = git(r, 'merge-base', 'main', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: 'import { s } from "../shared/Shared";\nexport const a = s;\n' });
    assert.equal(hook(r, e, base1, h1).res.status, 0);
    // main changes Shared.ts (a test of the branch imports it); the pusher rebases onto it and touches nothing else
    git(r, 'checkout', '-q', 'main');
    commitFiles(r, { [shared]: 'export const s = 2;\n' }, 'main: shared changed');
    git(r, 'checkout', '-q', 'feat/x');
    git(r, 'rebase', '-q', 'main');
    const h2 = git(r, 'rev-parse', 'HEAD');
    const base2 = git(r, 'merge-base', 'main', 'HEAD');
    const inBranchDiff = git(r, 'diff', '--name-only', base2, h2).split('\n');
    assert.ok(!inBranchDiff.includes(shared), 'precondition: Shared.ts is NOT in base..head after the rebase');
    const x = hook(r, e, base2, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1500));
    assert.ok(x.files.includes(shared), `the main-side file must run; ran: ${x.files.join(', ')}`);
    assert.match(x.out, /delta run: \d+ files/);
  } finally { cleanup(r, e.bin); }
});

// ---- the config inputs, read from the REAL files (Quality p/119#238: do not guess names) ----
const REPO = path.resolve(here, '..', '..');
const configRegex = () => {
  const m = /^MARKER_CONFIG_RE="\$\{TAB\}\(\.\*\/\)\?\((.*)\)\\\$"$/m.exec(fs.readFileSync(CHECKS, 'utf8'));
  assert.ok(m, 'MARKER_CONFIG_RE is in the script');
  return new RegExp(`\\t(.*/)?(${m[1].replace(/\\\\/g, '\\')})$`);
};
const covered = (rel) => configRegex().test(`100644 blob 0000000000000000000000000000000000000000\t${rel}`);

test('t/1545: every file taxonomy-editor/vite.config.ts feeds vitest is covered by the config hash: its own name, its imports, setupFiles, globalSetup and CHANGELOG', () => {
  const cfgPath = path.join(REPO, 'taxonomy-editor', 'vite.config.ts');
  assert.ok(fs.existsSync(cfgPath), 'taxonomy-editor/vite.config.ts exists');
  assert.ok(!fs.existsSync(path.join(REPO, 'taxonomy-editor', 'vitest.config.ts')), 'taxonomy-editor has no vitest.config.ts (the old test assumed one)');
  const src = fs.readFileSync(cfgPath, 'utf8');
  const root = 'taxonomy-editor/src/renderer';
  const inputs = [{ rel: 'taxonomy-editor/vite.config.ts', why: 'the config itself' }];
  for (const m of src.matchAll(/^import .* from '(\.\/[^']+)';/gm)) inputs.push({ rel: path.posix.join('taxonomy-editor', m[1].replace(/^\.\//, '')), why: 'imported by the config' });
  const list = (key) => { const m = new RegExp(key + ":\\s*\\[([^\\]]*)\\]").exec(src); assert.ok(m, key + ' is in vite.config.ts'); return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]); };
  for (const f of list('setupFiles')) inputs.push({ rel: path.posix.normalize(path.posix.join(root, f)), why: 'setupFiles' });
  for (const f of list('globalSetup')) inputs.push({ rel: path.posix.normalize(path.posix.join(root, f)), why: 'globalSetup' });
  assert.match(src, /\.\.\/CHANGELOG\.md/, 'the config reads ../CHANGELOG.md');
  inputs.push({ rel: 'CHANGELOG.md', why: 'read by the config (__CHANGELOG_MD__)' });
  assert.equal(inputs.length, 7, 'the config yields its inputs: ' + inputs.map((i) => i.rel).join(', '));
  for (const i of inputs) {
    assert.ok(fs.existsSync(path.join(REPO, i.rel)), `${i.rel} (${i.why}) exists in the repo`);
    assert.ok(covered(i.rel), `${i.rel} (${i.why}) must be covered by MARKER_CONFIG_RE`);
  }
});

test('t/1545: every package.json, tsconfig, lockfile and vite/vitest config the repo tracks is covered, and a *setup*.test.ts or vite-named SOURCE file is not (it is delta material)', () => {
  const tracked = execFileSync('git', ['-C', REPO, 'ls-files'], { encoding: 'utf8', env: cleanEnv, maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);
  const mustCover = tracked.filter((f) => /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|vite(st)?\.config\.[cm]?[jt]s)$/.test(f));
  assert.ok(mustCover.length > 5);
  for (const f of mustCover) assert.ok(covered(f), `${f} must be covered`);
  for (const f of ['taxonomy-editor/src/renderer/lib-timeout-setup.test.ts', 'taxonomy-editor/src/renderer/lib/vitePreloadRecovery.ts', 'taxonomy-editor/src/renderer/vite-env.d.ts', 'taxonomy-editor/src/renderer/components/Foo.ts']) {
    assert.equal(covered(f), false, `${f} is delta material, not a config input`);
  }
});

test('t/1545: a setup-named TEST file or a vite-named source file changed since the pass runs as a DELTA, not a full run', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', [ts('b/B.ts')]: '2\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const h2 = commitFiles(r, { [ts('lib-timeout-setup.test.ts')]: 't\n', [ts('lib/vitePreloadRecovery.ts')]: 'v\n' });
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1200));
    assert.match(x.out, /delta run: 2 files/);
    assert.deepEqual([...x.files].sort(), [ts('lib-timeout-setup.test.ts'), ts('lib/vitePreloadRecovery.ts')].sort());
  } finally { cleanup(r, e.bin); }
});

// ---- Quality's missing-test list for #6234 (p/262#18): one test per surviving mutant ----

const withLibModules = (r) => fs.mkdirSync(path.join(r, 'lib', 'node_modules'), { recursive: true });   // a lib/ TS change makes lib's checks due
const tamper = (e, edit) => { const p = path.join(e.marker, markerFiles(e)[0]); fs.writeFileSync(p, edit(fs.readFileSync(p, 'utf8'))); };

test('t/1545 (Quality): a changed .githooks/pre-push (the hook wrapper) forces a full run, with the hook WARN', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    fs.mkdirSync(path.join(r, '.githooks'), { recursive: true });
    fs.writeFileSync(path.join(r, '.githooks', 'pre-push'), '#!/bin/sh\nexit 0\n');
    git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'wrapper');
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', [ts('b/B.ts')]: '2\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    fs.writeFileSync(path.join(r, '.githooks', 'pre-push'), '#!/bin/sh\n# changed wrapper\nexit 0\n');
    const h2 = commitFiles(r, { [ts('c/C.ts')]: '3\n' });
    const x = hook(r, e, base, h2);
    assert.match(x.out, /WARN vitest: full run \(the pre-push hook changed/);
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts'), ts('c/C.ts')]);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (Quality): a deleted file under lib/ forces a full run (not only under taxonomy-editor/)', { skip }, () => {
  const r = makeRepo(); const e = newEnv(); withLibModules(r);
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', 'lib/util/U.ts': 'export const u = 1;\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    git(r, 'rm', '-q', 'lib/util/U.ts'); git(r, 'commit', '-q', '-m', 'delete lib file');
    const h2 = commitFiles(r, { [ts('c/C.ts')]: '3\n' });
    const x = hook(r, e, base, h2);
    assert.match(x.out, /WARN vitest: full run \(a file under taxonomy-editor\/ or lib\/ was deleted or renamed since the marker, e\.g\. lib\/util\/U\.ts/);
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('c/C.ts')]);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (Quality): the lib/ arm of the delta: a changed lib/ TS file runs in the delta alongside a taxonomy-editor one', { skip }, () => {
  const r = makeRepo(); const e = newEnv(); withLibModules(r);
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n', 'lib/util/U.ts': 'export const u = 1;\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const h2 = commitFiles(r, { 'lib/util/U.ts': 'export const u = 2;\n', 'lib/other/O.ts': 'export const o = 1;\n', [ts('d/D.ts')]: '4\n' });
    const x = hook(r, e, base, h2);
    assert.equal(x.res.status, 0, x.out.slice(-1200));
    assert.match(x.out, /delta run: 3 files, 3 tests/);
    assert.deepEqual([...x.files].sort(), [ts('d/D.ts'), 'lib/other/O.ts', 'lib/util/U.ts'].sort());
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (Quality): a marker older than the age limit (24 h default, AITRIAD_PREPUSH_MARKER_MAX_AGE) forces a full run', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    const h2 = commitFiles(r, { [ts('b/B.ts')]: '2\n' });
    // fresh: a delta
    assert.match(hook(r, e, base, h2).out, /delta run: 1 files/);
    // 25 h old: full
    tamper(e, (t) => t.replace(/^at=.*$/m, `at=${Math.floor(Date.now() / 1000) - 25 * 3600}`));
    const x = hook(r, e, base, h2);
    assert.match(x.out, /WARN vitest: full run \(the pass marker is older than 86400s\)/);
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts')]);
    // the limit is configurable and exclusive of fresh markers
    tamper(e, (t) => t.replace(/^at=.*$/m, `at=${Math.floor(Date.now() / 1000) - 2 * 3600}`));
    assert.match(hook(r, e, base, h2, { AITRIAD_PREPUSH_MARKER_MAX_AGE: '3600' }).out, /older than 3600s/);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (Quality): a marker whose tested tree is not in this repository forces a full run', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    assert.equal(hook(r, e, base, h1).res.status, 0);
    tamper(e, (t) => t.replace(/^tree=.*$/m, `tree=${'1'.repeat(40)}`));
    const h2 = commitFiles(r, { [ts('b/B.ts')]: '2\n' });
    const x = hook(r, e, base, h2);
    assert.match(x.out, /WARN vitest: full run \(the tested tree 1{40} is not in this repository any more\)/);
    assert.deepEqual([...x.files].sort(), [ts('a/A.ts'), ts('b/B.ts')]);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (Quality): the marker is used and written ONLY when the working tree is exactly the pushed commit: pushing another commit than the checked-out HEAD uses none and writes none', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    const h2 = commitFiles(r, { [ts('b/B.ts')]: '2\n' });   // the checked-out HEAD is h2
    const x = hook(r, e, base, h1);                         // ...but h1 is what is pushed
    assert.equal(x.res.status, 0, x.out.slice(-1200));
    assert.match(x.out, /full run \(the working tree is not exactly the pushed commit/);
    assert.equal(markerFiles(e).length, 0, 'a green run on a tree that is not the pushed commit writes NO marker');
    // and a marker that exists is not used for it
    assert.equal(hook(r, e, base, h2).res.status, 0);
    assert.equal(markerFiles(e).length, 1);
    assert.match(hook(r, e, base, h1).out, /full run \(the working tree is not exactly the pushed commit/);
  } finally { cleanup(r, e.bin); }
});

test('t/1545 (Quality): AITRIAD_PREPUSH_MARKER=off writes no marker, and a dirty tracked file writes none', { skip }, () => {
  const r = makeRepo(); const e = newEnv();
  try {
    const base = git(r, 'rev-parse', 'HEAD');
    const h1 = commitFiles(r, { [ts('a/A.ts')]: '1\n' });
    assert.equal(hook(r, e, base, h1, { AITRIAD_PREPUSH_MARKER: 'off' }).res.status, 0);
    assert.equal(markerFiles(e).length, 0, 'off writes nothing');
    fs.writeFileSync(path.join(r, ts('a/A.ts')), 'edited, not committed\n');
    assert.equal(hook(r, e, base, h1).res.status, 0);
    assert.equal(markerFiles(e).length, 0, 'a dirty tracked file writes nothing');
    git(r, 'checkout', '-q', '--', ts('a/A.ts'));
    assert.equal(hook(r, e, base, h1).res.status, 0);
    assert.equal(markerFiles(e).length, 1, 'clean again: written');
  } finally { cleanup(r, e.bin); }
});
