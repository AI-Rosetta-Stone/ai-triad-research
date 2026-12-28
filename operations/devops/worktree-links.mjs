// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3544: run by sweep-landed-worktrees.sh just before `git worktree remove`. On 12-28 git failed with "Function not implemented" on the directory links a
// Linux (WSL) install leaves in node_modules, after deleting part of the worktree; with junctions it reported success and left them and their parent folders.
// This removes the LINKS under node_modules that point inside the worktree, and never follows one. Every link is checked before the first is removed.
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
 * PURE. Which links to remove, and which stop the removal. Only links under a node_modules directory are touched (anywhere else a link may be tracked work).
 * A link there that points OUTSIDE the worktree stops it if `isLinuxLink` says git cannot delete it; otherwise it is left to git, which removes the link itself.
 */
export function planLinks(root, links, isLinuxLink) {
  const inside = `${norm(root)}${path.sep}`;
  const remove = [];
  const blocked = [];
  for (const l of links) {
    if (!path.relative(path.resolve(root), l.path).split(path.sep).slice(0, -1).includes('node_modules')) continue;
    if (norm(l.target).startsWith(inside)) remove.push(l.path);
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
  if (!root || !fs.existsSync(path.join(root, '.git'))) { err(`worktree-links: not a worktree (no .git): ${root}`); return 1; }
  try {
    // A Windows junction or symlink made here has a drive or UNC target as written; a Linux link's is relative or starts with '/'.
    const isLinuxLink = (l) => process.platform === 'win32' && !/^([A-Za-z]:|\\\\)/.test(fs.readlinkSync(l.path));
    const { remove, blocked } = planLinks(root, findLinks(root), isLinuxLink);
    if (blocked.length) { err(`worktree-links: ${blocked.length} Linux link(s) point outside the worktree (first: ${blocked[0].path} -> ${blocked[0].target})`); return 1; }
    for (const p of remove) removeLink(p);
    out(`${DONE_PREFIX}${remove.length}`);
    return 0;
  } catch (e) {
    err(`worktree-links: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && norm(process.argv[1]) === norm(fileURLToPath(import.meta.url))) process.exit(main());
