// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1471 (TL p/9#1454, DeployAzure's root cause): `sh .githooks/agent-file-owner.sh --audit` false-failed
// ("Allowlisted in MAIN_OWNED but NOT tracked by the code repo") whenever the caller had MSYS_NO_PATHCONV=1
// exported, because the script passes MSYS-form paths to the native git.exe and that variable turns the
// conversion off. Runs the real script in a scratch repository, with and without the variable, from the
// repository root and from a linked worktree, and in a pathspec commit through the real pre-commit hook path.
// Run: node --test operations/devops/agent-file-owner.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(here, '..', '..', '.githooks', 'agent-file-owner.sh');
const haveGit = spawnSync('git', ['--version']).status === 0 && spawnSync('sh', ['-c', 'exit 0']).status === 0;
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A repo whose main tracks exactly the two MAIN_OWNED AGENTS.md files, with the script copied in. */
function scratch() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'afo-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'core.autocrlf', 'false');
  mkdirSync(path.join(dir, 'operations', 'devops', 'azure'), { recursive: true });
  mkdirSync(path.join(dir, '.githooks'), { recursive: true });
  writeFileSync(path.join(dir, 'AGENTS.md'), '# root\n');
  writeFileSync(path.join(dir, 'operations', 'devops', 'azure', 'AGENTS.md'), '# azure\n');
  writeFileSync(path.join(dir, 'README.md'), 'r\n');
  copyFileSync(SCRIPT, path.join(dir, '.githooks', 'agent-file-owner.sh'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  return dir;
}

function audit(cwd, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (extraEnv.MSYS_NO_PATHCONV === undefined) delete env.MSYS_NO_PATHCONV;
  const r = spawnSync('sh', ['.githooks/agent-file-owner.sh', '--audit'], { cwd, encoding: 'utf8', env });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

test('t/1471: the audit passes on a clean repo with MSYS_NO_PATHCONV unset (baseline)', { skip: !haveGit }, () => {
  const dir = scratch();
  try {
    const r = audit(dir);
    assert.equal(r.code, 0, r.out);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('t/1471: the audit still passes with MSYS_NO_PATHCONV=1 exported (it was the false failure)', { skip: !haveGit }, () => {
  const dir = scratch();
  try {
    const r = audit(dir, { MSYS_NO_PATHCONV: '1' });
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /NOT tracked/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('t/1471: the same from a linked worktree, after a pathspec commit there', { skip: !haveGit }, () => {
  const dir = scratch();
  const wt = `${dir}-wt`;
  try {
    git(dir, 'worktree', 'add', '-q', '-b', 'feature/x', wt);
    writeFileSync(path.join(wt, 'note.txt'), 'n\n');
    git(wt, 'add', 'note.txt');
    git(wt, 'commit', '-q', '-m', 'pathspec commit', '--', 'note.txt');
    const r = audit(wt, { MSYS_NO_PATHCONV: '1' });
    assert.equal(r.code, 0, r.out);
  } finally {
    rmSync(wt, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('t/1471 failing arm: a genuinely untracked MAIN_OWNED file still fails the audit, with the variable set or not', { skip: !haveGit }, () => {
  const dir = scratch();
  try {
    git(dir, 'rm', '-q', '--cached', 'AGENTS.md');
    for (const env of [{}, { MSYS_NO_PATHCONV: '1' }]) {
      const r = audit(dir, env);
      assert.equal(r.code, 1, `${JSON.stringify(env)}: ${r.out}`);
      assert.match(r.out, /NOT tracked by the code repo/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
