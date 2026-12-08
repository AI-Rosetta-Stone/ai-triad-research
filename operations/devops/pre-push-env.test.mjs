// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1556 (hook side of the TL's fault list, t/1545#5 and #6): pre-push-checks.sh
//   (1) runs vitest with longer --testTimeout / --hookTimeout (30000 / 60000 ms; AITRIAD_PREPUSH_TEST_TIMEOUT_MS overrides) and logs the values;
//   (2) from a .worktrees/<name> worktree with AI_TRIAD_DATA_ROOT unset, resolves the data root from the MAIN checkout's .aitriad.json (relative to that
//       checkout), exports it for the vitest run and logs it; a missing directory is a WARN naming the cause, never a silent pass.
// The REAL script runs in scratch repos against a stub pnpm that records the vitest arguments and the AI_TRIAD_DATA_ROOT it sees.
// The pass marker is off here (t/1545): a second run of one tree would be an empty delta and call no vitest at all.
// Run: node --test operations/devops/pre-push-env.test.mjs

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
const skip = !SH && 'needs sh';
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|AI_TRIAD_DATA_ROOT$|AITRIAD_PREPUSH)/i.test(k)));

const STUB = `#!/bin/sh
case " $* " in
  *" vitest "*) kind=vitest ;;
  *" eslint "*) kind=eslint ;;
  *) exit 0 ;;
esac
printf '%s|%s\\n' "$kind" "$*" >> "$STUB_LOG"
[ "$kind" = vitest ] && printf 'dataroot|%s\\n' "\${AI_TRIAD_DATA_ROOT-UNSET}" >> "$STUB_LOG"
exit 0
`;

const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: baseEnv }).trim();
const norm = (p) => p.replace(/\\/g, '/');

/** A scratch main checkout (with .aitriad.json), optionally a sibling data dir, and optionally a linked worktree with one changed TS file. */
function setup({ withData = true, worktree = true } = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 't1556-'));
  const main = path.join(parent, 'main');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['core.autocrlf', 'false'], ['user.email', 't@example.invalid'], ['user.name', 't']]) git(main, 'config', k, v);
  fs.mkdirSync(path.join(main, 'operations', 'devops'), { recursive: true });
  fs.copyFileSync(CHECKS, path.join(main, 'operations', 'devops', 'pre-push-checks.sh'));
  fs.writeFileSync(path.join(main, '.aitriad.json'), JSON.stringify({ data_root: '../ai-triad-data' }, null, 2));
  fs.writeFileSync(path.join(main, 'README.md'), 'x\n');
  git(main, 'add', '-A'); git(main, 'commit', '-q', '-m', 'base');
  const base = git(main, 'rev-parse', 'HEAD');
  if (withData) fs.mkdirSync(path.join(parent, 'ai-triad-data'));
  let work = main;
  if (worktree) {
    work = path.join(main, '.worktrees', 'w1');
    git(main, 'worktree', 'add', '-q', '-b', 'feat/x', work);
    git(work, 'config', 'core.autocrlf', 'false');
  }
  fs.mkdirSync(path.join(work, 'taxonomy-editor', 'src', 'renderer'), { recursive: true });
  fs.writeFileSync(path.join(work, 'taxonomy-editor', 'src', 'renderer', 'A.ts'), 'export const a = 1;\n');
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'change');
  fs.mkdirSync(path.join(work, 'taxonomy-editor', 'node_modules'), { recursive: true });
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't1556bin-'));
  fs.writeFileSync(path.join(bin, 'pnpm'), STUB, { mode: 0o755 });
  return { parent, main, work, base, head: git(work, 'rev-parse', 'HEAD'), bin, dataDir: path.join(parent, 'ai-triad-data') };
}
function run(s, extra = {}) {
  const log = path.join(s.bin, 'calls.txt');
  fs.rmSync(log, { force: true });   // one run's calls only
  const res = spawnSync(SH, [path.join(s.work, 'operations/devops/pre-push-checks.sh'), s.base, s.head], {
    cwd: s.work, encoding: 'utf8',
    env: { ...baseEnv, PATH: `${s.bin}${path.delimiter}${process.env.PATH}`, STUB_LOG: log, AITRIAD_PREPUSH_LOCK_DIR: path.join(s.bin, 'lock'), AITRIAD_PREPUSH_MARKER_DIR: path.join(s.bin, 'marker'), AITRIAD_PREPUSH_MARKER: 'off', ...extra },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  return { res, out: `${res.stdout}${res.stderr}`, vitest: calls.filter((c) => c.startsWith('vitest|')), dataroot: calls.filter((c) => c.startsWith('dataroot|')).map((c) => c.slice(9)) };
}
const done = (s) => { fs.rmSync(s.parent, { recursive: true, force: true }); fs.rmSync(s.bin, { recursive: true, force: true }); };

test('t/1556 (1): the vitest run carries --testTimeout=30000 --hookTimeout=60000 by default, and the values are logged', { skip }, () => {
  const s = setup({ worktree: false });
  try {
    const x = run(s);
    assert.equal(x.res.status, 0, x.out.slice(-1200));
    assert.equal(x.vitest.length, 1);
    assert.match(x.vitest[0], /--testTimeout=30000 --hookTimeout=60000/);
    assert.match(x.out, /vitest timeouts: test 30000 ms, hook 60000 ms/);
  } finally { done(s); }
});

test('t/1556 (1): AITRIAD_PREPUSH_TEST_TIMEOUT_MS overrides (hook follows at 2x); an explicit hook timeout wins; a bad value is a WARN and the default', { skip }, () => {
  const s = setup({ worktree: false });
  try {
    let x = run(s, { AITRIAD_PREPUSH_TEST_TIMEOUT_MS: '45000' });
    assert.match(x.vitest[0], /--testTimeout=45000 --hookTimeout=90000/);
    assert.match(x.out, /test 45000 ms, hook 90000 ms/);
    x = run(s, { AITRIAD_PREPUSH_TEST_TIMEOUT_MS: '45000', AITRIAD_PREPUSH_HOOK_TIMEOUT_MS: '70000' });
    assert.match(x.vitest[0], /--testTimeout=45000 --hookTimeout=70000/);
    x = run(s, { AITRIAD_PREPUSH_TEST_TIMEOUT_MS: 'abc' });
    assert.match(x.vitest[0], /--testTimeout=30000 --hookTimeout=60000/);
    assert.match(x.out, /WARN AITRIAD_PREPUSH_TEST_TIMEOUT_MS='abc' is not a positive integer/);
    x = run(s, { AITRIAD_PREPUSH_TEST_TIMEOUT_MS: '0' });
    assert.match(x.vitest[0], /--testTimeout=30000/);
  } finally { done(s); }
});

test('t/1556 (2): from a worktree with AI_TRIAD_DATA_ROOT unset, the data root comes from the MAIN checkout (data_root relative to it), is exported to vitest and logged', { skip }, () => {
  const s = setup();
  try {
    const x = run(s);
    assert.equal(x.res.status, 0, x.out.slice(-1200));
    assert.equal(x.dataroot.length, 1);
    assert.equal(norm(fs.realpathSync(x.dataroot[0])), norm(fs.realpathSync(s.dataDir)), 'vitest saw the main checkout\'s sibling ai-triad-data, not .worktrees/ai-triad-data');
    assert.ok(!norm(x.dataroot[0]).includes('/.worktrees/'), x.dataroot[0]);
    assert.match(x.out, /worktree: AI_TRIAD_DATA_ROOT unset, so the data root is taken from the main checkout/);
  } finally { done(s); }
});

test('t/1556 (2): when the resolved data root does not exist the hook WARNs naming the cause and the main checkout; it does not export a bad path or pass silently', { skip }, () => {
  const s = setup({ withData: false });
  try {
    const x = run(s);
    assert.equal(x.res.status, 0, x.out.slice(-1200));
    assert.match(x.out, /WARN worktree with AI_TRIAD_DATA_ROOT unset: the data root .*ai-triad-data .* does not exist/);
    assert.match(x.out, /data_root '\.\.\/ai-triad-data'/);
    assert.deepEqual(x.dataroot, ['UNSET'], 'nothing is exported for a directory that is not there');
  } finally { done(s); }
});

test('t/1556 (2): an AI_TRIAD_DATA_ROOT you set is never overridden, and the main checkout (not a worktree) is left alone', { skip }, () => {
  const s = setup();
  const m = setup({ worktree: false });
  try {
    const mine = path.join(s.parent, 'my-data'); fs.mkdirSync(mine);
    let x = run(s, { AI_TRIAD_DATA_ROOT: mine });
    assert.deepEqual(x.dataroot.map(norm), [norm(mine)]);
    assert.doesNotMatch(x.out, /data root is taken from the main checkout/);
    x = run(m);
    assert.deepEqual(x.dataroot, ['UNSET'], 'in the main checkout the hook sets nothing');
    assert.doesNotMatch(x.out, /worktree: AI_TRIAD_DATA_ROOT unset/);
  } finally { done(s); done(m); }
});

test('t/1556 (2): a main checkout without .aitriad.json or without data_root is a WARN too', { skip }, () => {
  const s = setup();
  try {
    fs.rmSync(path.join(s.main, '.aitriad.json'));
    let x = run(s);
    assert.match(x.out, /WARN worktree with AI_TRIAD_DATA_ROOT unset, and the main checkout has no .*\.aitriad\.json/);
    fs.writeFileSync(path.join(s.main, '.aitriad.json'), '{ "sources_root": "x" }\n');
    x = run(s);
    assert.match(x.out, /WARN .*\.aitriad\.json has no data_root/);
    assert.deepEqual(x.dataroot, ['UNSET']);
  } finally { done(s); }
});
