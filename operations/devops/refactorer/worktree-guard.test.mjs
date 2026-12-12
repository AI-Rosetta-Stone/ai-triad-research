// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2078: the linked-worktree guard refuses the main checkout, a linked worktree outside .worktrees/ (attached or detached; C:/rs/ too since t/2089), and a
// directory that is not a checkout; it lets through a linked worktree under .worktrees/, and a GitHub Actions runner with a WARN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertLinkedWorktree, isAllowedWorktreePath } from './worktree-guard.mjs';

const NO_CI = { GITHUB_ACTIONS: '' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2078-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return { root, repo };
}

test('refuses the MAIN working tree (git-dir == git-common-dir), naming the incident', () => {
  const { repo } = scratch();
  assert.throws(() => assertLinkedWorktree(repo, { env: NO_CI }), (e) => e.actionable === true && /MAIN working tree/.test(e.message) && /t\/2078/.test(e.message));
});

test('refuses a linked worktree outside .worktrees/, and no longer offers C:/rs/', () => {
  const { root, repo } = scratch();
  const wt = path.join(root, 'elsewhere');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', wt);
  assert.throws(() => assertLinkedWorktree(wt, { env: NO_CI }), (e) => e.actionable === true && /is a linked worktree, but not under a \.worktrees\/ directory, so it may be someone else's/.test(e.message) && !/C:\/rs/.test(e.message));
});

test('refuses a DETACHED linked worktree outside .worktrees/', () => {
  const { root, repo } = scratch();
  const wt = path.join(root, 'detached-elsewhere');
  git(repo, 'worktree', 'add', '-q', '--detach', wt);
  assert.throws(() => assertLinkedWorktree(wt, { env: NO_CI }), (e) => e.actionable === true && /not under a \.worktrees\//.test(e.message));
});

test('refuses a directory that is not a checkout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2078-nogit-'));
  assert.throws(() => assertLinkedWorktree(dir, { env: NO_CI, run: () => ({ status: 128, stdout: '', stderr: 'not a git repository' }) }), (e) => e.actionable === true && /not inside a git checkout/.test(e.message));
});

test('allows a linked worktree under .worktrees/ (attached and detached) and returns its top level', () => {
  const { repo } = scratch();
  const wt = path.join(repo, '.worktrees', 'mine');
  git(repo, 'worktree', 'add', '-q', '-b', 'mine', wt);
  assert.match(assertLinkedWorktree(wt, { env: NO_CI }).replace(/\\/g, '/'), /\/\.worktrees\/mine$/);
  const det = path.join(repo, '.worktrees', 'det');
  git(repo, 'worktree', 'add', '-q', '--detach', det);
  assert.match(assertLinkedWorktree(det, { env: NO_CI }).replace(/\\/g, '/'), /\/\.worktrees\/det$/);
});

test('a GitHub Actions runner is allowed with a WARN on its main checkout when the dir IS GITHUB_WORKSPACE', () => {
  const { repo } = scratch();
  const logs = [];
  assertLinkedWorktree(repo, { env: { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: repo }, log: (m) => logs.push(m) });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^WARN: worktree-guard: GitHub Actions runner workspace/);
});

test('GITHUB_ACTIONS=true on the main checkout WITHOUT a matching GITHUB_WORKSPACE is refused (a stray env var cannot switch the guard off)', () => {
  const { root, repo } = scratch();
  const logs = [];
  const refused = (env) => assert.throws(() => assertLinkedWorktree(repo, { env, log: (m) => logs.push(m) }), (e) => e.actionable === true && /MAIN working tree/.test(e.message));
  refused({ GITHUB_ACTIONS: 'true' });
  refused({ GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: '' });
  refused({ GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: root });
  refused({ GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: path.join(repo, 'sub') });
  assert.equal(logs.length, 0, 'no WARN: the exception was not taken');
});

test('verify.mjs --mutation refuses a main working tree before it writes any mutant', async () => {
  const { main } = await import('./verify.mjs');
  const { repo } = scratch();
  const src = 'export function f(a) {\n  return a > 1 ? 1 : 0;\n}\n';
  fs.writeFileSync(path.join(repo, 'a.ts'), src);
  const packet = path.join(repo, 'p.json');
  fs.writeFileSync(packet, JSON.stringify({ id: 'p', file: 'a.ts', function: 'f', qname: 'f', startLine: 1, endLine: 3, cc: 2, targetCc: 10, characterizationTest: null, ticket: 't/2078', issue: 1, fileBaseline: [], testCommand: 'node -e "process.exit(0)"' }));
  await assert.rejects(() => main([packet, '--repo', repo, '--mutation'], { log: () => {}, env: { ...process.env, ...NO_CI } }), (e) => e.actionable === true && /MAIN working tree/.test(e.message));
  assert.equal(fs.readFileSync(path.join(repo, 'a.ts'), 'utf8'), src, 'the file must be untouched');
});

test('isAllowedWorktreePath: .worktrees/<name> only; C:/rs/ is refused since t/2089', () => {
  assert.equal(isAllowedWorktreePath('C:/Users/x/repo/.worktrees/a'), true);
  assert.equal(isAllowedWorktreePath('C:\\rs\\t1234'), false);
  assert.equal(isAllowedWorktreePath('c:/rs/t1234/sub'), false);
  assert.equal(isAllowedWorktreePath('C:/rs/repo/.worktrees/a'), true);
  assert.equal(isAllowedWorktreePath('C:/Users/x/repo'), false);
  assert.equal(isAllowedWorktreePath('C:/Users/x/repo/.worktrees'), false);
  assert.equal(isAllowedWorktreePath('C:/rsx/t1'), false);
  assert.equal(isAllowedWorktreePath('/tmp/elsewhere'), false);
});

// Quality p/375#104 (1): the CI exception needs the flag to be exactly 'true' AND the workspace to match; each alone is refused.
test('the CI exception: GITHUB_WORKSPACE == dir WITHOUT GITHUB_ACTIONS=true is refused, and so is any other flag value', () => {
  const { repo } = scratch();
  const logs = [];
  const refused = (env) => assert.throws(() => assertLinkedWorktree(repo, { env, log: (m) => logs.push(m) }), (e) => e.actionable === true && /MAIN working tree/.test(e.message), JSON.stringify(env));
  refused({ GITHUB_WORKSPACE: repo });
  for (const flag of ['false', '1', '', 'TRUE', 'yes']) refused({ GITHUB_ACTIONS: flag, GITHUB_WORKSPACE: repo });
  assert.equal(logs.length, 0);
});

// Quality p/375#104 (2): git's real relative output. Run from a subdirectory of the MAIN tree (git prints --git-dir absolute but
// --git-common-dir relative there) and with the process cwd somewhere else, so a raw string compare or a resolve against process.cwd() fails.
test('real git, cwd elsewhere: a SUBDIRECTORY of the main tree is refused as a main tree; a linked worktree under .worktrees/ is allowed', () => {
  const { root, repo } = scratch();
  const sub = path.join(repo, 'a', 'b');
  fs.mkdirSync(sub, { recursive: true });
  const wt = path.join(repo, '.worktrees', 'x');
  git(repo, 'worktree', 'add', '-q', '-b', 'x', wt);
  const wtSub = path.join(wt, 'deep');
  fs.mkdirSync(wtSub);
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 't2078-cwd-'));
  const before = process.cwd();
  process.chdir(elsewhere);
  try {
    assert.throws(() => assertLinkedWorktree(sub, { env: NO_CI }), (e) => e.actionable === true && /MAIN working tree/.test(e.message));
    assert.throws(() => assertLinkedWorktree(repo, { env: NO_CI }), (e) => /MAIN working tree/.test(e.message));
    assert.match(assertLinkedWorktree(wt, { env: NO_CI }).replace(/\\/g, '/'), /\/\.worktrees\/x$/);
    assert.match(assertLinkedWorktree(wtSub, { env: NO_CI }).replace(/\\/g, '/'), /\/\.worktrees\/x$/, 'a subdirectory of the linked worktree is the worktree');
  } finally { process.chdir(before); }
  assert.ok(root);
});
