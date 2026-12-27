#!/usr/bin/env node
// t/3549: which worktrees the daily removal sweep must leave, by the same rule as the idle sweep: listed in worktree-keep.json, OR carrying a .keep-worktree
// marker in the root. sweep-landed-worktrees.sh runs this once, before it removes anything, and compares the printed lines with git's own paths.
// Usage: node worktree-keep.mjs   (cwd: anywhere in the repo)
// Prints one "<path>\t<what keeps it>" line per kept worktree, then KEEP_READ_LINE. Without that last line, or on a non-zero exit, the sweep removes nothing:
// an empty answer (the script not running its main) must not read as "nothing is kept".
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEEP_FILE, KEEP_MARKER, loadKeepList, parseWorktrees } from './sweep-idle-worktrees.mjs';

export const KEEP_READ_LINE = 'keep-list-read';

const norm = (p) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** PURE. [{ path, by }] for the worktrees that are kept. The first entry is the main checkout, which relative keep paths start from. */
export function keptWorktrees(worktrees, keep, markerExists) {
  return worktrees.flatMap((wt) => {
    const by = keep.paths.has(norm(wt.path)) ? 'worktree-keep.json' : (markerExists(wt.path) ? KEEP_MARKER : null);
    return by ? [{ path: wt.path, by }] : [];
  });
}

export function main({ keepFile = process.env.SWEEP_KEEP_FILE || KEEP_FILE, git = (...a) => execFileSync('git', a, { encoding: 'utf8' }), out = (l) => console.log(l), err = (l) => console.error(l) } = {}) {
  const worktrees = parseWorktrees(git('worktree', 'list', '--porcelain'));
  if (!worktrees.length) { err('worktree-keep: git listed no worktrees'); return 1; }
  const keep = loadKeepList(keepFile, worktrees[0].path);
  if (keep.error) { err(`worktree-keep: ${keep.error}`); return 1; }
  for (const k of keptWorktrees(worktrees, keep, (p) => fs.existsSync(path.join(p, KEEP_MARKER)))) out(`${k.path}\t${k.by}`);
  out(KEEP_READ_LINE);
  return 0;
}

if (process.argv[1] && norm(process.argv[1]) === norm(fileURLToPath(import.meta.url))) process.exit(main());
