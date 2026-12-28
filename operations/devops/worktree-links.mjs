// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3544: run by sweep-landed-worktrees.sh just before `git worktree remove`. On 12-28 git failed with "Function not implemented" on the directory links a
// Linux (WSL) install leaves in node_modules, after deleting part of the worktree; with junctions it reported success and left them and their parent folders.
// This removes the LINKS at or under a node_modules, wherever they point, and never follows one, so a link's target is not touched. A Linux link anywhere else
// stops the removal. Every link is checked before the first is removed.
// Only a linked worktree is accepted (`.git` is a file): in the shared checkout or a clone (`.git` is a folder) this would break the installed packages (t/3629).
//
// Usage: node operations/devops/worktree-links.mjs <worktree>. Last line 'links-cleared <N>' and exit 0 = safe to remove; anything else = do not remove.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DONE_PREFIX = 'links-cleared ';

const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/** Every link below `root`, with where it points. Links are not followed. A read that fails throws. */
export function findLinks(root, fsApi = fs) {
  const links = [];
  const stack = [path.resolve(root)];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fsApi.readdirSync(dir)) {
      const p = path.join(dir, entry);
      const st = fsApi.lstatSync(p);
      if (st.isSymbolicLink()) links.push({ path: p, target: path.resolve(dir, fsApi.readlinkSync(p)) });
      else if (st.isDirectory()) stack.push(p);
    }
  }
  return links;
}

/**
 * PURE. Which links to remove, and which stop the removal. A link at or under a node_modules is removed (the link only), inside or outside the worktree:
 * git would otherwise leave the folder behind. A link anywhere else may be tracked work and is left to git, except a Linux link, which git cannot delete.
 */
export function planLinks(root, links, isLinuxLink) {
  const remove = [];
  const blocked = [];
  for (const l of links) {
    if (path.relative(path.resolve(root), l.path).split(path.sep).includes('node_modules')) remove.push(l.path);
    else if (isLinuxLink(l)) blocked.push(l);
  }
  return { remove, blocked };
}

/** Removes the link itself. rmdir takes a directory link without following it (it refuses a real directory that has anything in it); unlink takes the rest. */
export function removeLink(p, fsApi = fs) {
  try { fsApi.rmdirSync(p); } catch (err) {
    if (!['ENOTDIR', 'ENOENT'].includes(err.code)) throw err;
    fsApi.unlinkSync(p);
  }
}

export function main(argv = process.argv.slice(2), { out = (l) => console.log(l), err = (l) => console.error(l) } = {}) {
  const [root] = argv;
  const dotGit = root && fs.statSync(path.join(root, '.git'), { throwIfNoEntry: false });
  if (!dotGit?.isFile()) { err(`worktree-links: not a linked worktree (no .git file): ${root}`); return 1; }
  try {
    // A Windows junction or symlink made here has a drive or UNC target as written; a Linux link's is relative or starts with '/'.
    const isLinuxLink = (l) => process.platform === 'win32' && !/^([A-Za-z]:|\\\\)/.test(fs.readlinkSync(l.path));
    const { remove, blocked } = planLinks(root, findLinks(root), isLinuxLink);
    if (blocked.length) { err(`worktree-links: ${blocked.length} Linux link(s) outside node_modules, which git cannot delete (first: ${blocked[0].path} -> ${blocked[0].target})`); return 1; }
    for (const p of remove) removeLink(p);
    out(`${DONE_PREFIX}${remove.length}`);
    return 0;
  } catch (e) {
    err(`worktree-links: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && norm(process.argv[1]) === norm(fileURLToPath(import.meta.url))) process.exit(main());
