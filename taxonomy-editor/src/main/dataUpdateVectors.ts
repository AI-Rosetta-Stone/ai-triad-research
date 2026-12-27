// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3595: embeddings.json is computed, so when both this computer and the data update changed it, the two copies
 * are not merged: the published copy is taken and only the ideas whose description still differs from the
 * published one are recalculated. Everything is worked out before the folder is touched, and the finished file is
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
  ideas: Idea[];
  vectors: Record<string, number[]>;
  exclusions: Record<string, number[]>;
}

/** Where the last local copy is kept, inside .git so no update or commit sees it. */
const BACKUP_NAME = 'aitriad-embeddings.local.json';

/** Big files beside the idea files that hold no ideas, so are not read. */
const NOT_IDEA_FILES = new Set(['edges.json']);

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

/** The ideas whose description will differ from the published one once the update is in. */
async function editedIdeas(git: DataGit, upstream: string, resultTree: string, file: string, local: EmbeddingsFile): Promise<Idea[]> {
  const changed = (await ok(git, ['diff', '--name-only', '--no-renames', '-z', upstream, resultTree, '--', path.posix.dirname(file)]))
    .split('\0')
    .filter((f) => f.endsWith('.json') && f !== file && !NOT_IDEA_FILES.has(path.posix.basename(f)));
  const ideas: Idea[] = [];
  for (const dataFile of changed) {
    const published = await descriptions(git, upstream, dataFile);
    for (const [id, text] of await descriptions(git, resultTree, dataFile)) {
      if (published.get(id) === text) continue;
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
  const ideas = await editedIdeas(git, upstream, resultTree, file, parsed);
  const vectors = await embedOrNone(embed, ideas.map((i) => ({ id: i.id, text: i.text })));
  const exclusions = await embedOrNone(embed, ideas.flatMap((i) => (i.exclusionText ? [{ id: i.id, text: i.exclusionText }] : [])));
  return { file, local, ideas, vectors, exclusions };
}

export const localCopyPath = async (git: DataGit, dataRoot: string): Promise<string> =>
  path.resolve(dataRoot, (await ok(git, ['rev-parse', '--git-path', BACKUP_NAME])).trim());

/** Keeps this computer's copy under .git and puts the committed one back, so the update has nothing to merge. */
export async function setAsideVectors(git: DataGit, dataRoot: string, plan: VectorPlan): Promise<void> {
  const backup = await localCopyPath(git, dataRoot);
  fs.writeFileSync(backup, plan.local);
  console.warn(`[DataUpdateChecker] WARN ${plan.file} changed here and in the update; this computer's copy is kept at ${backup} (t/3595)`);
  // Logged before the rebase, so a stop before the write still says which ideas are affected.
  if (plan.ideas.length > 0) console.warn(`[DataUpdateChecker] WARN vectors to be rewritten after the update: ${plan.ideas.map((i) => i.id).join(', ')}`);
  await ok(git, ['restore', '--source=HEAD', '--staged', '--worktree', '--', plan.file]);
}

/** The update did not happen: put this computer's copy back, byte for byte. */
export function putBackVectors(dataRoot: string, plan: VectorPlan): void {
  writeStringAtomic(path.join(dataRoot, plan.file), plan.local.toString('utf-8'), 'data update: put back local vectors');
}

/**
 * After the update: the published copy plus the recalculated ideas, written once. An idea that could not be
 * recalculated keeps its local vector, and is returned so the screen can say it is out of date.
 */
export async function writeVectors(git: DataGit, dataRoot: string, upstream: string, plan: VectorPlan): Promise<string[]> {
  // The published copy, even where git merged lines of this file while replaying local commits.
  await ok(git, ['restore', `--source=${upstream}`, '--worktree', '--', plan.file]);
  if (plan.ideas.length === 0) return [];
  const target = path.join(dataRoot, plan.file);
  const data = JSON.parse(fs.readFileSync(target, 'utf-8')) as EmbeddingsFile;
  const local = JSON.parse(plan.local.toString('utf-8')) as EmbeddingsFile;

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
  writeStringAtomic(target, serializeEmbeddingsFile(data), 'data update: recalculated vectors');
  return stale;
}
