// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3595: embeddings.json is computed, so when both this computer and the data update changed it, the two copies
 * are not merged: the published copy is taken, and recalculated are only the ideas whose description still differs
 * from the published one, or whose vector the published copy lacks. Everything is worked out before the folder is touched, and the finished file is
 * written in one step.
 */

import fs from 'fs';
import path from 'path';
import type { EmbeddingsFile } from '../../../lib/electron-shared/embeddingIO.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { writeStringAtomic } from './fileIO.js';
import { mergeFreshVectors, serializeEmbeddingsFile } from './embeddingsFormat.js';
import { ok, type DataGit } from './dataUpdatePrecheck.js';

export type Embed = (items: { id: string; text: string }[]) => Promise<Record<string, number[]>>;

interface Idea { id: string; text: string; pov: string; exclusionText?: string }

export interface VectorPlan {
  /** The file, relative to the data folder. */
  file: string;
  /** This computer's copy as it was. */
  local: Buffer;
  /** The copy both sides started from, read while the local one is set aside. */
  base?: Buffer;
  ideas: Idea[];
  vectors: Record<string, number[]>;
  exclusions: Record<string, number[]>;
}

/** Where the last local copy is kept, inside .git so no update or commit sees it. */
export const BACKUP_NAME = 'aitriad-embeddings.local.json';

/** The same clause the generator (scripts/embed_taxonomy.py) and the save path take out of a description. */
const excludesOf = (description: string): string | undefined =>
  description.match(/\bExcludes:\s*([\s\S]*?)\.?\s*$/)?.[1]?.trim() || undefined;

/** id → description of the ideas in one version of a data file; empty when the version has no such file. */
async function descriptions(git: DataGit, treeish: string, file: string): Promise<Map<string, string>> {
  const run = await git(['cat-file', 'blob', `${treeish}:${file}`]);
  if (run.code !== 0) return new Map();
  const nodes = (JSON.parse(run.stdout) as { nodes?: unknown }).nodes;
  if (!Array.isArray(nodes)) return new Map();
  return new Map((nodes as { id?: string; description?: string }[])
    .filter((node) => typeof node.id === 'string')
    .map((node) => [node.id as string, node.description ?? '']));
}

/** `git grep` exits 1 when nothing matches. */
async function grep(git: DataGit, args: string[]): Promise<string[]> {
  const all = ['grep', ...args];
  const run = await git(all);
  if (run.code !== 0 && run.code !== 1) await ok(git, all);
  return run.stdout.split(/[\0\n]/).filter(Boolean);
}

/**
 * The local ids the published copy has no vector for. The file is too big to read through git, so its ids are read
 * line by line: in the canonical format each entry opens at four spaces.
 */
async function unpublished(git: DataGit, upstream: string, file: string, local: EmbeddingsFile): Promise<Set<string>> {
  const lines = await grep(git, ['-h', '-E', '^    "[^"]+": \\{$', upstream, '--', file]);
  const published = new Set(lines.map((line) => line.slice(line.indexOf('"') + 1, line.lastIndexOf('"'))));
  return new Set(Object.keys(local.nodes).filter((id) => !published.has(id)));
}

/**
 * The files that can hold ideas (a `nodes` list) and need reading: those the update leaves different from the
 * published ones, or all of them when some idea has no published vector.
 */
async function ideaFiles(git: DataGit, upstream: string, resultTree: string, folder: string, anyUnpublished: boolean): Promise<string[]> {
  const holding = (await grep(git, ['-l', '-z', '-F', '"nodes": [', resultTree, '--', folder]))
    .map((name) => name.slice(name.indexOf(':') + 1))
    .filter((name) => name.endsWith('.json'));
  if (anyUnpublished) return holding;
  const changed = new Set((await ok(git, ['diff', '--name-only', '--no-renames', '-z', upstream, resultTree, '--', folder])).split('\0'));
  return holding.filter((name) => changed.has(name));
}

/**
 * The ideas to recalculate: those whose description will differ from the published one once the update is in, and
 * those the published copy has no vector for, though this computer's copy does.
 */
async function ideasToRecalculate(git: DataGit, upstream: string, resultTree: string, file: string, local: EmbeddingsFile): Promise<Idea[]> {
  const missing = await unpublished(git, upstream, file, local);
  const ideas: Idea[] = [];
  for (const dataFile of await ideaFiles(git, upstream, resultTree, path.posix.dirname(file), missing.size > 0)) {
    const published = await descriptions(git, upstream, dataFile);
    for (const [id, text] of await descriptions(git, resultTree, dataFile)) {
      if (published.get(id) === text && !missing.has(id)) continue;
      const pov = local.nodes[id]?.pov ?? path.posix.basename(dataFile, '.json');
      ideas.push({ id, text, pov, exclusionText: excludesOf(text) });
    }
  }
  return ideas;
}

async function embedOrNone(embed: Embed, items: { id: string; text: string }[]): Promise<Record<string, number[]>> {
  if (items.length === 0) return {};
  try {
    return await embed(items);
  } catch (err) {
    const message = `could not recalculate vectors for: ${items.map((i) => i.id).join(', ')}`;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'data-update-checker', level: 'warn', message,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    console.warn(`[DataUpdateChecker] WARN ${message}: ${String(err)}`);
    return {};
  }
}

/** Reads this computer's copy and computes the new vectors. Changes nothing. */
export async function planVectors(
  git: DataGit, dataRoot: string, file: string, upstream: string, resultTree: string, embed: Embed,
): Promise<VectorPlan> {
  const local = fs.readFileSync(path.join(dataRoot, file));
  const parsed = JSON.parse(local.toString('utf-8')) as EmbeddingsFile; // unreadable = the update is refused, nothing moved
  const ideas = await ideasToRecalculate(git, upstream, resultTree, file, parsed);
  const vectors = await embedOrNone(embed, ideas.map((i) => ({ id: i.id, text: i.text })));
  const exclusions = await embedOrNone(embed, ideas.flatMap((i) => (i.exclusionText ? [{ id: i.id, text: i.exclusionText }] : [])));
  return { file, local, ideas, vectors, exclusions };
}

export const localCopyPath = async (git: DataGit, dataRoot: string): Promise<string> =>
  path.resolve(dataRoot, (await ok(git, ['rev-parse', '--git-path', BACKUP_NAME])).trim());

/** Keeps this computer's copy under .git and puts the committed one back, so the update has nothing to merge. */
export async function setAsideVectors(git: DataGit, dataRoot: string, upstream: string, plan: VectorPlan): Promise<void> {
  const backup = await localCopyPath(git, dataRoot);
  fs.writeFileSync(backup, plan.local);
  console.warn(`[DataUpdateChecker] WARN ${plan.file} changed here and in the update; this computer's copy is kept at ${backup} (t/3595)`);
  // Logged before the rebase, so a stop before the write still says which ideas are affected.
  if (plan.ideas.length > 0) console.warn(`[DataUpdateChecker] WARN vectors to be rewritten after the update: ${plan.ideas.map((i) => i.id).join(', ')}`);
  const base = (await ok(git, ['merge-base', 'HEAD', upstream])).trim();
  await ok(git, ['restore', `--source=${base}`, '--worktree', '--', plan.file]);
  plan.base = fs.readFileSync(path.join(dataRoot, plan.file));
  await ok(git, ['restore', '--source=HEAD', '--staged', '--worktree', '--', plan.file]);
}

/** The update did not happen: put this computer's copy back, byte for byte. */
export function putBackVectors(dataRoot: string, plan: VectorPlan): void {
  writeStringAtomic(path.join(dataRoot, plan.file), plan.local.toString('utf-8'), 'data update: put back local vectors');
}

/** Kinds of entry that are not ideas: the generator writes them, and nothing here can recalculate them. */
const NOT_IDEAS = new Set(['policy', 'conflict']);

/** Further apart than the noise between two library versions: the text behind the vector changed. */
const reworded = (a: number[], b: number[]): boolean => a.length !== b.length || a.some((x, i) => Math.abs(x - b[i]) > 1e-3);

/**
 * Keeps this computer's entries that the published copy would otherwise lose: those added here, and policies or
 * conflicts recalculated here whose published vector did not change. One the update removed stays removed.
 */
function keepLocalOnly(data: EmbeddingsFile, local: EmbeddingsFile, base: EmbeddingsFile, recalculated: Set<string>): void {
  for (const [id, entry] of Object.entries(local.nodes)) {
    if (recalculated.has(id)) continue;
    const before = base.nodes[id];
    const addedHere = !before && !data.nodes[id];
    const published = data.nodes[id];
    const reworkedHere = before !== undefined && published !== undefined && NOT_IDEAS.has(entry.pov)
      && reworded(entry.vector, before.vector) && !reworded(published.vector, before.vector); // the update's new text wins
    if (addedHere || reworkedHere) data.nodes[id] = entry;
  }
}

/**
 * After the update: the published copy plus the recalculated ideas, written once. An idea that could not be
 * recalculated keeps its local vector, and is returned so the screen can say it is out of date.
 */
export async function writeVectors(git: DataGit, dataRoot: string, upstream: string, plan: VectorPlan): Promise<string[]> {
  // The published copy, even where git merged lines of this file while replaying local commits.
  await ok(git, ['restore', `--source=${upstream}`, '--worktree', '--', plan.file]);
  const target = path.join(dataRoot, plan.file);
  const data = JSON.parse(fs.readFileSync(target, 'utf-8')) as EmbeddingsFile;
  const local = JSON.parse(plan.local.toString('utf-8')) as EmbeddingsFile;
  const published = serializeEmbeddingsFile(data);
  keepLocalOnly(data, local, JSON.parse(plan.base!.toString('utf-8')) as EmbeddingsFile, new Set(plan.ideas.map((i) => i.id)));

  // A vector without its exclusion vector is not a recalculated entry.
  const vectors = { ...plan.vectors };
  for (const idea of plan.ideas) if (idea.exclusionText && !plan.exclusions[idea.id]) delete vectors[idea.id];
  const { written } = mergeFreshVectors(data, plan.ideas, vectors, plan.exclusions);

  const stale = plan.ideas.map((i) => i.id).filter((id) => !written.has(id));
  for (const id of stale) if (local.nodes[id]) data.nodes[id] = local.nodes[id];
  if (stale.length > 0) {
    const message = `ideas left with out-of-date vectors after the data update: ${stale.join(', ')}`;
    getGlobalRecorder()?.record({ type: 'state.change', component: 'data-update-checker', level: 'warn', message });
    console.warn(`[DataUpdateChecker] WARN ${message}`);
  }
  data.node_count = Object.keys(data.nodes).length;
  const text = serializeEmbeddingsFile(data);
  if (text !== published) writeStringAtomic(target, text, 'data update: recalculated vectors');
  return stale;
}
