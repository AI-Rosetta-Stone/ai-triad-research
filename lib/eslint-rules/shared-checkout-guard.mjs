// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Refuses a baseline WRITE aimed at the shared checkout (t/1668, from the 2026-12-08 incident where a stray
// ratchet run dirtied the shared tree on a stale main and blocked its fast-forward). Same rule as the t/647 hook
// that guards git commands there: the shared checkout stays on main and is changed only through a PR from a worktree.
//
// "Shared checkout" = the root is a git working tree whose git dir is its common dir (not a linked worktree)
// AND the branch checked out is main. A linked worktree, another branch, or a directory that is not a git
// repository is allowed (nothing there to protect). The one visible override is AITRIAD_BASELINE_ALLOW_SHARED=1,
// which logs a WARN.

import { spawnSync } from 'node:child_process';
import path from 'node:path';

export const OVERRIDE_ENV = 'AITRIAD_BASELINE_ALLOW_SHARED';

function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf-8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

/** True when `root` is the primary working tree of a repository with `main` checked out. */
export function isSharedCheckoutOnMain(root) {
  const gitDir = git(root, ['rev-parse', '--absolute-git-dir']);
  const commonDir = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (gitDir === undefined || commonDir === undefined) return false; // not a git repo, or git unavailable: fail open
  if (path.resolve(gitDir) !== path.resolve(commonDir)) return false; // a linked worktree
  return git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) === 'main';
}

/**
 * Throws an actionable error (Goal / Problem / Location / Next steps) when a write would land in the shared checkout.
 * `warn` is called with the WARN line when the override is used. Returns normally when the write may proceed.
 */
export function assertMayWriteBaseline(root, { env = process.env, warn = (m) => console.warn(m) } = {}) {
  if (!isSharedCheckoutOnMain(root)) return;
  if (env[OVERRIDE_ENV] === '1') {
    warn(`WARN: ${OVERRIDE_ENV}=1: writing the complexity baseline in the shared checkout (${root}) on main; land it through a PR`);
    return;
  }
  throw new Error([
    'Goal: Regenerate the complexity baseline.',
    `Problem: ${root} is the shared checkout (not a linked worktree) on main; a stray run there dirties the tree that every agent shares.`,
    'Location: lib/eslint-rules/shared-checkout-guard.mjs (assertMayWriteBaseline), called by generate-complexity-baseline.mjs before it writes.',
    `Next steps: Run it from a worktree (.worktrees/<slug>) on a branch and land the change through a PR. A human who must write here sets ${OVERRIDE_ENV}=1 (logged as a WARN).`,
  ].join('\n'));
}
