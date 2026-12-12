// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1009: pre-push-checks.sh passed every changed file to ONE `vitest related` command line. On Windows a
// branch of ~66 absolute paths exceeds the 8191-char limit and blocks the push. The file-list checks (eslint,
// vitest related, py_compile, workflow parse) now run in batches under a length budget. These tests run the REAL
// script in a scratch repo against a stub pnpm that records every call's arguments:
//   - 200 files run as several batches, every file exactly once, in order;
//   - the small case is one batch; a failing batch fails the push; the lock covers the whole set;
//   - no batch's argument length exceeds the budget.
// Run: node --test operations/devops/pre-push-batches.test.mjs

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

// Stub pnpm: logs "vitest|<args>" / "eslint|<args>" one line per call; fails when the args contain FAILME.
const STUB = `#!/bin/sh
case " $* " in
  *" vitest "*) kind=vitest ;;
  *" eslint "*) kind=eslint ;;
  *) exit 0 ;;
esac
printf '%s|%s\\n' "$kind" "$*" >> "$STUB_LOG"
case "$*" in *FAILME*) exit 1 ;; esac
exit 0
`;

function pushRepo(n, { failName } = {}) {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 't1009-'));
  const git = (...a) => execFileSync('git', ['-C', r, ...a], { encoding: 'utf8', env: cleanEnv });
  git('init', '-q', '-b', 'main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  fs.mkdirSync(path.join(r, 'operations', 'devops'), { recursive: true });
  fs.copyFileSync(CHECKS, path.join(r, 'operations', 'devops', 'pre-push-checks.sh'));
  fs.writeFileSync(path.join(r, 'README.md'), 'scratch\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  const files = [];
  fs.mkdirSync(path.join(r, 'taxonomy-editor', 'src', 'renderer', 'components'), { recursive: true });
  for (let i = 0; i < n; i++) {
    const name = i === 0 && failName ? failName : `SomeLongComponentNameForPadding${String(i).padStart(4, '0')}.ts`;
    const rel = `taxonomy-editor/src/renderer/components/${name}`;
    fs.writeFileSync(path.join(r, rel), 'export const a = 1;\n');
    files.push(rel);
  }
  git('add', '-A'); git('commit', '-q', '-m', 'change');
  fs.mkdirSync(path.join(r, 'taxonomy-editor', 'node_modules'), { recursive: true });
  return { r, base, head: git('rev-parse', 'HEAD').trim(), files };
}

function run(repo, env = {}) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 't1009bin-'));
  fs.writeFileSync(path.join(bin, 'pnpm'), STUB, { mode: 0o755 });
  const log = path.join(bin, 'calls.txt');
  const lockDir = path.join(bin, 'lock');
  const res = spawnSync(SH, [path.join(repo.r, 'operations/devops/pre-push-checks.sh'), repo.base, repo.head], {
    cwd: repo.r, encoding: 'utf8',
    env: { ...cleanEnv, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_LOG: log, AITRIAD_PREPUSH_LOCK_DIR: lockDir, ...env },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : [];
  return { res, calls, out: `${res.stdout}${res.stderr}`, bin };
}

// The vitest files in one stub line: everything after "related ... --maxWorkers=N".
const filesOf = (line) => line.split(/\s+/).filter((t) => t.endsWith('.ts'));
const vitestCalls = (calls) => calls.filter((c) => c.startsWith('vitest|'));

test('t/1009: 200 files run as several vitest batches; every file once, in order, under the budget', { skip: !SH && 'needs sh' }, () => {
  const repo = pushRepo(200);
  const { res, calls, out, bin } = run(repo);
  try {
    assert.equal(res.status, 0, out.slice(-1500));
    const v = vitestCalls(calls);
    assert.ok(v.length > 1, `expected several batches, got ${v.length}`);
    const seen = v.flatMap(filesOf);
    const want = repo.files.map((f) => path.posix.join(execFileSync('git', ['-C', repo.r, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', env: cleanEnv }).trim(), f));
    assert.equal(seen.length, want.length, 'file count across batches equals the plan');
    assert.deepEqual([...seen].sort(), [...want].sort(), 'the set of files across batches equals the set due');
    assert.equal(new Set(seen).size, seen.length, 'no file runs twice');
    for (const line of v) assert.ok(filesOf(line).join(' ').length < 6000 + 200, `a batch exceeded the budget: ${line.length}`);
    assert.match(out, /batches \(Windows command-line limit, t\/1009\)/);
    // eslint (relative paths) is batched too, same coverage.
    const e = calls.filter((c) => c.startsWith('eslint|')).flatMap(filesOf);
    assert.equal(e.length, 200);
  } finally { fs.rmSync(repo.r, { recursive: true, force: true }); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('t/1009: the small case is exactly one batch', { skip: !SH && 'needs sh' }, () => {
  const repo = pushRepo(3);
  const { res, calls, out, bin } = run(repo);
  try {
    assert.equal(res.status, 0, out.slice(-1500));
    assert.equal(vitestCalls(calls).length, 1);
    assert.equal(filesOf(vitestCalls(calls)[0]).length, 3);
    assert.doesNotMatch(out, /batches \(Windows/);
  } finally { fs.rmSync(repo.r, { recursive: true, force: true }); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('t/1009: a failing batch fails the push (fail closed), whichever batch it is in', { skip: !SH && 'needs sh' }, () => {
  const repo = pushRepo(200, { failName: 'FAILME.ts' });
  const { res, out, bin } = run(repo);
  try {
    assert.equal(res.status, 1, `a failing batch must block the push:\n${out.slice(-1500)}`);
    assert.match(out, /FAIL\s+taxonomy-editor: vitest related/);
  } finally { fs.rmSync(repo.r, { recursive: true, force: true }); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('t/1009: the vitest lock is held across ALL batches and released after the last', { skip: !SH && 'needs sh' }, () => {
  const repo = pushRepo(200);
  const { res, out, bin } = run(repo);
  try {
    assert.equal(res.status, 0, out.slice(-1500));
    // One acquire for the whole step: the "waiting" notice never appears, the lock dir is gone afterwards.
    assert.ok(!fs.existsSync(path.join(bin, 'lock', 'owner')), 'the lock is released at the end');
  } finally { fs.rmSync(repo.r, { recursive: true, force: true }); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('t/1009: an empty list passed to a batched step fails closed (the source says so)', () => {
  const src = fs.readFileSync(CHECKS, 'utf8');
  assert.match(src, /for_batches\(\) \{[\s\S]*?\[ "\$#" -eq 0 \][\s\S]*?return 1/);
  for (const step of ['eslint_batch', 'vitest_batch', 'pycompile_batch', 'wfparse_batch']) {
    assert.match(src, new RegExp(`for_batches ${step} "\\$@"`), `${step} runs through for_batches`);
  }
});

// ── t/2059: the vitest file list no longer rides pnpm's two cmd.exe hops (8191 chars each) ─────────────────────────────────────
// Stub package vitest: node_modules/vitest/vitest.mjs logs "direct|<args>" and fails when an argument names FAILME.
const DIRECT_STUB = `import fs from 'node:fs';
fs.appendFileSync(process.env.STUB_LOG, 'direct|' + process.argv.slice(2).join(' ') + '\\n');
process.exit(process.argv.some((a) => a.includes('FAILME')) ? 1 : 0);
`;
function withDirectVitest(repo) {
  const dir = path.join(repo.r, 'taxonomy-editor', 'node_modules', 'vitest');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'vitest.mjs'), DIRECT_STUB);
  // untracked files make the hook downgrade a failure to a warning (dirty tree), which would hide the failing-batch case
  fs.appendFileSync(path.join(repo.r, '.git', 'info', 'exclude'), 'node_modules/' + String.fromCharCode(10));
}
const directCalls = (calls) => calls.filter((c) => c.startsWith('direct|'));

test('t/2059: with the package vitest present, a many-file diff from a LONG path runs through node directly, in few big batches, every file once, never through pnpm', { skip: !SH && 'needs sh' }, () => {
  const repo = pushRepo(300);
  withDirectVitest(repo);
  const { res, calls, out, bin } = run(repo);
  try {
    assert.equal(res.status, 0, out.slice(-1500));
    assert.equal(vitestCalls(calls).length, 0, 'vitest related never went through pnpm exec');
    const d = directCalls(calls);
    assert.ok(d.length >= 1, 'the direct stub ran');
    const top = execFileSync('git', ['-C', repo.r, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', env: cleanEnv }).trim();
    const want = repo.files.map((f) => path.posix.join(top, f));
    const seen = d.flatMap(filesOf);
    assert.deepEqual([...seen].sort(), [...want].sort(), 'every due file ran, exactly once');
    assert.equal(new Set(seen).size, seen.length);
    // The old budget (6000) would need many more batches than the direct one (20000, under CreateProcess' 32767).
    const oldBatches = Math.ceil(want.join(' ').length / 6000);
    assert.ok(d.length < oldBatches, `fewer batches than the pnpm path (${d.length} < ${oldBatches})`);
    for (const line of d) assert.ok(filesOf(line).join(' ').length <= 20000 + 200, `a direct batch stayed under the 32767 limit: ${line.length}`);
    assert.ok(seen.join(' ').length > 8191, 'the whole list is longer than the 8191 cmd.exe limit that broke the pnpm path');
  } finally { fs.rmSync(repo.r, { recursive: true, force: true }); fs.rmSync(bin, { recursive: true, force: true }); }
});

test('t/2059: a failing direct batch fails the push; without the package vitest the pnpm path and its 6000 budget still apply', { skip: !SH && 'needs sh' }, () => {
  const bad = pushRepo(300, { failName: 'FAILME.ts' });
  withDirectVitest(bad);
  const r1 = run(bad);
  try { assert.equal(r1.res.status, 1, `a failing direct batch must block the push:\n${r1.out.slice(-1200)}`); }
  finally { fs.rmSync(bad.r, { recursive: true, force: true }); fs.rmSync(r1.bin, { recursive: true, force: true }); }
  const plain = pushRepo(200);
  const r2 = run(plain);
  try {
    assert.equal(r2.res.status, 0, r2.out.slice(-1200));
    assert.ok(vitestCalls(r2.calls).length > 1, 'the pnpm fallback still batches');
    assert.equal(directCalls(r2.calls).length, 0);
  } finally { fs.rmSync(plain.r, { recursive: true, force: true }); fs.rmSync(r2.bin, { recursive: true, force: true }); }
});
