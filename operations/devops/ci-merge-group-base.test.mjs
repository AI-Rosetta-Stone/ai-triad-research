// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/876 (INCIDENT): a merge_group run's scope base is main's tip, not merge_group.base_sha (which is the previous
// queue entry's commit for every entry after the first). Real git: an "origin" repo whose main is the tip, a
// chained queue (entry 1 touches PowerShell, entry 2 touches docs), and a clone that runs the script the way
// ci.yml's `changes` job does. Then the scope script runs on the chosen base to show the families it would run.
// Run: node --test operations/devops/ci-merge-group-base.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const BASE_SCRIPT = path.join(here, 'ci-merge-group-base.sh');
const SCOPE_SCRIPT = path.join(here, 'ci-merge-group-scope.sh');
const CI = readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');

function bashPath() {
  for (const p of ['/bin/bash', '/usr/bin/bash', 'C:\\Program Files\\Git\\bin\\bash.exe']) if (existsSync(p)) return p;
  try { return execFileSync(process.platform === 'win32' ? 'where' : 'which', ['bash'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return null; }
}
const BASH = bashPath();
const skip = !BASH && 'no bash';

const toBashPath = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p);

// origin: main = M; queue: E1 (child of M, PowerShell file), E2 (child of E1, docs file). clone fetches all.
function queue() {
  const top = mkdtempSync(path.join(tmpdir(), 't876-'));
  const origin = path.join(top, 'origin');
  mkdirSync(origin);
  const g = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  g(origin, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.invalid'], ['user.name', 't'], ['core.autocrlf', 'false']]) g(origin, 'config', k, v);
  const commit = (files) => {
    for (const [f, c] of Object.entries(files)) { mkdirSync(path.dirname(path.join(origin, f)), { recursive: true }); writeFileSync(path.join(origin, f), c); g(origin, 'add', '--', f); }
    g(origin, 'commit', '-q', '-m', 'c');
    return g(origin, 'rev-parse', 'HEAD');
  };
  const M = commit({ 'README.md': 'x\n' });
  g(origin, 'checkout', '-q', '-b', 'gh-readonly-queue/main/pr-1');
  const E1 = commit({ 'scripts/AITriad/Public/Get-Thing.ps1': 'function Get-Thing {}\n' });
  g(origin, 'checkout', '-q', '-b', 'gh-readonly-queue/main/pr-2');
  const E2 = commit({ 'docs/note.md': 'n\n' });
  g(origin, 'checkout', '-q', 'main');
  const clone = path.join(top, 'clone');
  execFileSync('git', ['clone', '-q', '--no-checkout', origin, clone]);
  g(clone, 'fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*');
  return { top, origin, clone, M, E1, E2, g, cleanup: () => rmSync(top, { recursive: true, force: true }) };
}

function runScript(script, cwd, args) {
  const outFile = path.join(cwd, '.gh-output');
  writeFileSync(outFile, '');
  const r = spawnSync(BASH, [toBashPath(script), ...args], { cwd, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: toBashPath(outFile) } });
  const outs = Object.fromEntries(readFileSync(outFile, 'utf8').split('\n').filter(Boolean).map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
  return { code: r.status, stdout: r.stdout, outs };
}

test('t/876: for a second queue entry the base is MAIN\'S TIP, not merge_group.base_sha (the earlier entry)', { skip }, () => {
  const q = queue();
  try {
    const r = runScript(BASE_SCRIPT, q.clone, [q.E2, q.E1]);
    assert.equal(r.code, 0);
    assert.equal(r.outs.base, q.M, 'base must be main\'s tip M, not the previous entry E1');
    assert.match(r.stdout, /earlier queue entry; the scope covers it too/);
  } finally { q.cleanup(); }
});

test('t/876: with main\'s tip as base the scope sees the earlier entry\'s PowerShell change; with base_sha (the old base) it did not', { skip }, () => {
  const q = queue();
  try {
    const base = runScript(BASE_SCRIPT, q.clone, [q.E2, q.E1]).outs.base;
    const files = (b) => q.g(q.clone, 'diff', '--name-only', b, q.E2).split('\n').filter(Boolean);
    assert.deepEqual(files(base).sort(), ['docs/note.md', 'scripts/AITriad/Public/Get-Thing.ps1']);
    // The old base (merge_group.base_sha = E1) is the incident: entry 2's own diff hides entry 1's .ps1.
    assert.deepEqual(files(q.E1), ['docs/note.md']);
  } finally { q.cleanup(); }
});

test('t/876: the FIRST entry (base_sha is main) gets main\'s tip, unchanged behaviour', { skip }, () => {
  const q = queue();
  try {
    const r = runScript(BASE_SCRIPT, q.clone, [q.E1, q.M]);
    assert.equal(r.outs.base, q.M);
    assert.doesNotMatch(r.stdout, /earlier queue entry/);
  } finally { q.cleanup(); }
});

test('t/876: after entry 1 lands on main, entry 2\'s base moves to it (the fetch refreshes main)', { skip }, () => {
  const q = queue();
  try {
    q.g(q.origin, 'merge', '-q', '--ff-only', 'gh-readonly-queue/main/pr-1'); // main := E1 on origin after the clone fetched
    const r = runScript(BASE_SCRIPT, q.clone, [q.E2, q.E1]);
    assert.equal(r.outs.base, q.E1, 'E1 is on main now, so the scope is E2\'s own change');
  } finally { q.cleanup(); }
});

test('t/876: every failure leaves the base EMPTY, and the scope script then runs the FULL suite (fail-safe)', { skip }, () => {
  const q = queue();
  try {
    const cases = {
      'malformed head': [['nothex', q.E1], /head SHA missing or malformed/],
      'head unknown to git': [['f'.repeat(40), q.E1], /merge-base .* failed/],
      'head already on main': [[q.M, q.M], /already on main/],
    };
    for (const [label, [args, re]] of Object.entries(cases)) {
      const r = runScript(BASE_SCRIPT, q.clone, args);
      assert.equal(r.code, 0, label);
      assert.equal(r.outs.base, '', `${label}: base must be empty`);
      assert.match(r.stdout, re, label);
      assert.match(r.stdout, /::warning::t\/876/, `${label}: WARN`);
    }
    // fetch failure: point origin at a path that doesn't exist
    q.g(q.clone, 'remote', 'set-url', 'origin', path.join(q.top, 'gone'));
    const f = runScript(BASE_SCRIPT, q.clone, [q.E2, q.E1]);
    assert.equal(f.outs.base, '');
    assert.match(f.stdout, /git fetch of main failed/);
    // and the scope script turns an empty base into full=true
    const s = runScript(SCOPE_SCRIPT, q.clone, ['', q.E2, 'success']);
    assert.equal(s.outs.full, 'true');
  } finally { q.cleanup(); }
});

test('t/876: ci.yml wires the base step into BOTH the paths filter and the scope step; merge_group.base_sha feeds neither', () => {
  const changes = CI.slice(CI.indexOf('\n  changes:\n'), CI.indexOf('\n  test-powershell:\n'));
  assert.match(changes, /id: mgbase\n\s+if: github\.event_name == 'merge_group'/);
  assert.match(changes, /run: bash operations\/devops\/ci-merge-group-base\.sh "\$HEAD_SHA" "\$ENTRY_BASE"/);
  assert.match(changes, /base: \$\{\{ steps\.mgbase\.outputs\.base \}\}/);
  assert.match(changes, /BASE_SHA: \$\{\{ steps\.mgbase\.outputs\.base \}\}/);
  // the step must come after the full-history checkout and before the filter
  assert.ok(changes.indexOf('fetch-depth: 0') < changes.indexOf('id: mgbase') && changes.indexOf('id: mgbase') < changes.indexOf('id: filter'));
  // merge_group.base_sha may appear only as the informational ENTRY_BASE
  const uses = changes.match(/merge_group\.base_sha/g) ?? [];
  assert.equal(uses.length, 1 + (changes.match(/#.*merge_group\.base_sha/g) ?? []).length, 'base_sha used only as ENTRY_BASE (plus comments)');
  assert.match(changes, /ENTRY_BASE: \$\{\{ github\.event\.merge_group\.base_sha \}\}/);
});
