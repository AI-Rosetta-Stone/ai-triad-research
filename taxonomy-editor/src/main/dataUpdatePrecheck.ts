// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3595: finds out, before the data update touches anything, whether this computer's changes combine with the
 * new data. It runs the merges `git rebase --autostash` would run, but with `merge-tree`, which writes only
 * objects: no file, no index, no branch and no stash entry changes.
 */

import fs from 'fs';
import path from 'path';
import { ActionableError } from '../../../lib/debate/errors.js';
import type { GitRun } from '../../../lib/topic/packGit.js';

/** Runs one git command in the data folder. A non-zero exit is returned, not thrown. */
export type DataGit = (args: string[]) => Promise<GitRun>;

export interface UpdateBlockers {
  /** Files changed both here and in the update in ways that cannot be combined. */
  clashes: string[];
  /** Files that exist only on this computer (untracked or ignored) where the update would put one of its own. */
  inTheWay: string[];
  /** A tree-ish holding what the folder's text will be after the update (empty when nothing is behind or blocked early). */
  resultTree: string;
  /** Both sides changed the computed file, so it is rebuilt rather than merged. */
  rebuild: boolean;
}

/** commit-tree and stash create need an author; the objects they write are never referenced. */
const IDENTITY = ['-c', 'user.name=update-check', '-c', 'user.email=update-check@localhost', '-c', 'commit.gpgsign=false'];

export async function ok(git: DataGit, args: string[]): Promise<string> {
  const run = await git(args);
  if (run.code === 0) return run.stdout;
  throw new ActionableError({
    goal: 'Check whether the data update can be applied',
    problem: `The update was not applied: git ${args.find((a) => !a.startsWith('-') && !a.includes('=')) ?? ''} failed (${run.stderr.trim() || `exit ${run.code}`}).`,
    location: 'taxonomy-editor/src/main/dataUpdatePrecheck.ts',
    nextSteps: ['Check that git 2.40 or newer is installed.', 'Check the data folder with `git status`, then try again.'],
  });
}

const names = (nulSeparated: string): string[] => nulSeparated.split('\0').filter(Boolean);

/** One three-way merge of commits, in the object store only. */
async function mergeInMemory(git: DataGit, base: string, ours: string, theirs: string): Promise<{ tree: string; clashes: string[] }> {
  const args = ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', `--merge-base=${base}`, ours, theirs];
  const run = await git(args);
  if (run.code !== 0 && run.code !== 1) await ok(git, args); // neither "clean" nor "conflicts": report it
  const [tree = '', ...clashes] = names(run.stdout);
  return { tree, clashes: run.code === 1 ? clashes : [] };
}

/** Replays this computer's own commits onto the new data, as the rebase would. */
async function replayLocalCommits(git: DataGit, upstream: string): Promise<{ onto: string; clashes: string[] }> {
  const commits = (await ok(git, ['rev-list', '--reverse', '--topo-order', '--no-merges', `${upstream}..HEAD`])).split('\n').filter(Boolean);
  let onto = upstream;
  for (const commit of commits) {
    const merged = await mergeInMemory(git, `${commit}^`, onto, commit);
    if (merged.clashes.length > 0) return { onto, clashes: merged.clashes };
    onto = (await ok(git, [...IDENTITY, 'commit-tree', merged.tree, '-p', onto, '-m', 'update check'])).trim();
  }
  return { onto, clashes: [] };
}

/**
 * The files that would conflict: in a replayed commit, or when the set-aside changes are put back. A file named in
 * `rebuilt` is written from scratch after the update, so it does not count in the second case.
 */
async function findClashes(git: DataGit, upstream: string, rebuilt: string | null): Promise<{ clashes: string[]; resultTree: string }> {
  const replayed = await replayLocalCommits(git, upstream);
  if (replayed.clashes.length > 0) return { clashes: replayed.clashes, resultTree: '' };
  // `stash create` records the changes as a commit without stashing them; empty output = nothing changed.
  const changes = (await ok(git, [...IDENTITY, 'stash', 'create'])).trim();
  if (!changes) return { clashes: [], resultTree: replayed.onto };
  const merged = await mergeInMemory(git, 'HEAD', replayed.onto, changes);
  return { clashes: merged.clashes.filter((file) => file !== rebuilt), resultTree: merged.tree };
}

async function differs(git: DataGit, args: string[]): Promise<boolean> {
  const all = ['diff', '--quiet', ...args];
  const run = await git(all);
  if (run.code !== 0 && run.code !== 1) await ok(git, all);
  return run.code === 1;
}

/** True when `file` was changed here (committed or not) and by the update. */
async function changedOnBothSides(git: DataGit, upstream: string, file: string): Promise<boolean> {
  const base = (await ok(git, ['merge-base', 'HEAD', upstream])).trim();
  return (await differs(git, [base, '--', file])) && differs(git, [base, upstream, '--', file]);
}

async function findInTheWay(git: DataGit, upstream: string): Promise<string[]> {
  const added = names(await ok(git, ['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', `HEAD...${upstream}`]));
  if (added.length === 0) return [];
  // --others without --exclude-standard includes ignored files, which a checkout would overwrite silently.
  const local = new Set(names(await ok(git, ['ls-files', '--others', '-z'])));
  return added.filter((file) => local.has(file));
}

/**
 * The commit and the uncommitted changes as they are now. Equal strings = nothing tracked has changed; a save
 * made while the update was being prepared shows up here.
 */
export async function folderChanges(git: DataGit): Promise<string> {
  const head = (await ok(git, ['rev-parse', 'HEAD'])).trim();
  const changes = (await ok(git, [...IDENTITY, 'stash', 'create'])).trim();
  return `${head} ${changes ? (await ok(git, ['rev-parse', `${changes}^{tree}`])).trim() : ''}`;
}

/** True while a rebase is stopped partway. */
export async function rebaseInProgress(git: DataGit, dataRoot: string): Promise<boolean> {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    if (fs.existsSync(path.resolve(dataRoot, (await ok(git, ['rev-parse', '--git-path', name])).trim()))) return true;
  }
  return false;
}

/**
 * What stops `upstream` being applied: both lists empty = safe to update. `computed` names a file that is rebuilt,
 * not merged, when both sides changed it (embeddings.json).
 */
export async function findUpdateBlockers(git: DataGit, upstream: string, computed: string | null = null): Promise<UpdateBlockers> {
  const behind = (await ok(git, ['rev-list', '--count', `HEAD..${upstream}`])).trim();
  if (behind === '0') return { clashes: [], inTheWay: [], resultTree: '', rebuild: false };
  const inTheWay = await findInTheWay(git, upstream);
  const rebuild = computed !== null && await changedOnBothSides(git, upstream, computed);
  return { inTheWay, rebuild, ...await findClashes(git, upstream, rebuild ? computed : null) };
}

const SHOWN = 10;
/** Ten names, then "and N more" (Design, t/3595). */
export const shortList = (names_: string[]): string => {
  const more = names_.length - SHOWN;
  return `${names_.slice(0, SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** The words shown to the person (Design, t/3595), or null when nothing blocks the update. */
export function blockedMessage({ clashes, inTheWay }: Pick<UpdateBlockers, 'clashes' | 'inTheWay'>): string | null {
  if (clashes.length === 0 && inTheWay.length === 0) return null;
  const words = ['Nothing in your data folder was changed.'];
  if (clashes.length > 0) {
    words.push(`Your changes on this computer can't be combined with the update in these files: ${shortList(clashes)}.`);
    if (inTheWay.length > 0) words.push(`It would also overwrite files that exist only on this computer: ${shortList(inTheWay)}.`);
  } else {
    words.push(`The update would overwrite files that exist only on this computer: ${shortList(inTheWay)}. Move them somewhere else, then update again.`);
  }
  return words.join(' ');
}
