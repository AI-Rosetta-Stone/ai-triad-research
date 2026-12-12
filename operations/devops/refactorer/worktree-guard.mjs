// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2078 (TL p/374#152, owner DevOps Lead p/387#35): the refactor tooling changes files in the tree it is given (the mutation gate writes each
// mutant into the packet's file and restores it; the drivers check out, restore and clean). Run against the SHARED checkout, that rewrites other
// agents' work: on 2026-12-11 20:00 EST a forced checkout from a gate script rewrote 21 tracked files there (repaired by DevOps, p/387#33).
// assertLinkedWorktree refuses unless the tree is a LINKED worktree (git-dir differs from git-common-dir) whose top level is under a
// `.worktrees/` directory or under C:/rs/. Call it before any tree-changing step.
// A GitHub Actions runner is the one exception: its checkout is a main working tree, but it is ephemeral and serves no one else; the guard says
// so with a WARN and lets it through (the mutation-gate workflow runs verify.mjs --mutation there, t/1928). It is recognised by GITHUB_ACTIONS=true
// AND the dir being GITHUB_WORKSPACE, never by the first alone.

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { actionableError } from './measure.mjs';

const norm = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** PURE. Is `top` (a worktree's top level) under a `.worktrees/` directory or under C:/rs/? */
export function isAllowedWorktreePath(top) {
  const t = norm(top);
  return /\/\.worktrees\/[^/]+/.test(t) || t.startsWith('c:/rs/');
}

/** git rev-parse in `dir`; returns trimmed stdout or null when git fails (not a checkout). */
function revParse(dir, flag, run) {
  const r = run('git', ['rev-parse', flag], { cwd: dir, encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  return r.stdout.trim();
}

/**
 * Refuses (throws an ActionableError) unless `dir` is a linked worktree under `.worktrees/` or C:/rs/. Returns the worktree's top level.
 * `run` and `env` are injectable for tests; `log` receives the WARN of the CI exception.
 */
export function assertLinkedWorktree(dir, { run = spawnSync, env = process.env, log = console.error, step = 'a tree-changing step' } = {}) {
  // DevOps Lead p/387#37: GITHUB_ACTIONS alone is not enough (a stray `GITHUB_ACTIONS=true` in an agent shell would switch the guard off on the
  // shared checkout). A runner always sets both, so the exception needs the dir to BE the runner's workspace.
  if (env.GITHUB_ACTIONS === 'true' && env.GITHUB_WORKSPACE && norm(dir) === norm(env.GITHUB_WORKSPACE)) {
    log(`WARN: worktree-guard: GitHub Actions runner workspace, so ${dir} is allowed although it is a main working tree (the runner's checkout is ephemeral and shared with no one)`);
    return path.resolve(dir);
  }
  const location = `worktree-guard.mjs assertLinkedWorktree (${dir})`;
  const gitDir = revParse(dir, '--git-dir', run);
  const commonDir = revParse(dir, '--git-common-dir', run);
  const top = revParse(dir, '--show-toplevel', run);
  if (gitDir === null || commonDir === null || top === null) {
    throw actionableError({ goal: `Run ${step} in a refactor worktree`, problem: `${dir} is not inside a git checkout`, location, nextSteps: ['Pass --repo <path to your worktree under .worktrees/>'] });
  }
  const linked = norm(path.resolve(dir, gitDir)) !== norm(path.resolve(dir, commonDir));
  if (!linked) {
    throw actionableError({
      goal: `Run ${step} in a refactor worktree`,
      problem: `${top} is a MAIN working tree (git-dir equals git-common-dir). Changing files there rewrites the shared checkout other agents work in (incident 2026-12-11 20:00 EST, t/2078)`,
      location,
      nextSteps: ['Create or reuse a worktree: git worktree add .worktrees/<name> <ref>', 'Then pass --repo .worktrees/<name> (or cd into it in the same command)'],
    });
  }
  if (!isAllowedWorktreePath(top)) {
    throw actionableError({
      goal: `Run ${step} in a refactor worktree`,
      problem: `${top} is a linked worktree, but not under a .worktrees/ directory or C:/rs/, so it may be someone else's`,
      location,
      nextSteps: ['Use a worktree under .worktrees/ (root AGENTS.md: one reusable worktree per agent)', 'Or under C:/rs/ when a ticket names that path'],
    });
  }
  return top;
}

// CLI: node worktree-guard.mjs [dir]  -> exit 0 and the top level, or exit 2 and the refusal.
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/worktree-guard.mjs')) {
  try { console.log(assertLinkedWorktree(process.argv[2] ?? process.cwd())); }
  catch (e) { console.error(`REFUSED\n${e.message}`); process.exit(2); }
}
