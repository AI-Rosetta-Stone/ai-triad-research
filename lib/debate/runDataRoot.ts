// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The one place a debate run gets its data root from its topic (t/3136). Node only. */

import { packReadPathSync } from '../topic/packFiles.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from './errors.js';
import { resolveDataRoot, resolveRepoRoot, resolveSourcesDir, loadConflicts, loadConflictsFile, loadVocabulary, loadVocabularyDir, loadSituationStatements } from './taxonomyLoader.js';
import { loadGreatestHitsFile } from './corpusCoverage.js';
import { loadRegistry } from './cruxRegistry.js';
import { appendCalibrationLog } from './calibrationLogger.js';
import { isBuiltinTopic } from './seatInfo.js';
import { campEntries } from './campAccessors.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import type { TopicContext } from '../topic/browser.js';

/**
 * Where this run reads and writes topic data:
 * - the built-in AI topic: `resolveDataRoot(repoRoot)`, as before;
 * - another topic whose pack is a folder: the pack root, never the AI data folder;
 * - another topic whose pack is read through a storage backend (`packOnStorage`, said by the host and never guessed from the path): undefined,
 *   and the caller writes nothing;
 * - another topic with neither: an error, so a mistyped folder cannot pass as a storage backend.
 */
export function resolveRunDataRoot(topic: Pick<TopicContext, 'id' | 'packRoot'>, repoRoot: () => string, packOnStorage = false): string | undefined {
  if (isBuiltinTopic(topic)) return resolveDataRoot(repoRoot());
  if (packOnStorage) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'run-data-root', level: 'warn', message: `Topic "${topic.id}" is read through a storage backend: this run writes no topic data` });
    return undefined;
  }
  const root = topic.packRoot;
  if (root && fs.existsSync(root) && fs.statSync(root).isDirectory()) return root;
  throw new ActionableError({
    goal: `Find the data folder of topic "${topic.id}"`,
    problem: `the pack root "${root ?? ''}" is not a folder`,
    location: 'lib/debate/runDataRoot.ts resolveRunDataRoot',
    nextSteps: [
      'Point "topicPack" at the pack directory that holds topic.json.',
      'For a pack read through a storage backend, set packOnStorage in the debate config.',
    ],
  });
}

// ── The engine's own reads and writes (kept here so the engine does not branch on the topic) ──

/** The repo the engine runs from (where `.aitriad.json` is). */
const engineRepoRoot = (): string => resolveRepoRoot(path.dirname(fileURLToPath(import.meta.url)));

export function engineRunDataRoot(topic: Pick<TopicContext, 'id' | 'packRoot'>, packOnStorage?: boolean): string | undefined {
  return resolveRunDataRoot(topic, engineRepoRoot, packOnStorage);
}

/** Before the first AI call: another topic with no data folder stops here. The AI topic is left to fail where it reads, as before. */
export function assertRunDataRoot(topic: Pick<TopicContext, 'id' | 'packRoot'>, packOnStorage?: boolean): void {
  if (!isBuiltinTopic(topic)) engineRunDataRoot(topic, packOnStorage);
}

/** The crux registry under the run's data root; empty when the run has none. */
export function runCruxRegistry(root: string | undefined): ReturnType<typeof loadRegistry> {
  return root === undefined ? { version: 1, entries: [], last_updated: new Date().toISOString() } : loadRegistry(root);
}

// ── Reads (t/3138): another topic reads its own pack. A file the pack does not have turns that feature off; it never falls back to the AI file. ──

type RunTopic = Pick<TopicContext, 'id' | 'packRoot'>;

/** One WARN per thing another topic's pack does not have. */
export function warnNotInPack(topic: Pick<TopicContext, 'id'>, what: string, where: string, debateId?: string): void {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'run-data-root', level: 'warn', debate_id: debateId, message: `Topic "${topic.id}" has no ${what} (${where}): the debate runs without it` });
}

/** A path under another topic's pack, or undefined (with a WARN) when the pack does not have it. */
export function packFile(topic: RunTopic, packOnStorage: boolean | undefined, what: string, ...parts: string[]): string | undefined {
  const root = engineRunDataRoot(topic, packOnStorage);
  if (root === undefined) return undefined;
  // t/3283: a link that leads out of the topic folder is refused, not followed.
  try {
    const file = packReadPathSync(root, parts.join('/'));
    if (file !== null) return file;
    warnNotInPack(topic, what, path.join(root, ...parts));
  } catch (err) {
    warnNotInPack(topic, what, `${path.join(root, ...parts)} (refused: ${String(err)})`);
  }
  return undefined;
}

export function runConflicts(topic: RunTopic, packOnStorage: boolean | undefined, repoRoot: () => string = engineRepoRoot): ReturnType<typeof loadConflicts> {
  if (isBuiltinTopic(topic)) return loadConflicts(repoRoot());
  const file = packFile(topic, packOnStorage, 'conflicts', 'conflicts', 'conflicts.json');
  return file === undefined ? [] : loadConflictsFile(file);
}

export function runVocabulary(topic: RunTopic, repoRoot: () => string, packOnStorage?: boolean): ReturnType<typeof loadVocabulary> {
  if (isBuiltinTopic(topic)) return loadVocabulary(repoRoot());
  const dir = packFile(topic, packOnStorage, 'dictionary', 'dictionary');
  return dir === undefined ? { standardized: [], colloquial: [] } : loadVocabularyDir(dir);
}

/** `packRoot` is optional here for a caller typed as a camp slice; the engine's slice is its TopicContext. */
export function runSourcesDir(topic: Pick<TopicContext, 'id'> & { packRoot?: string }, repoRoot: () => string = engineRepoRoot, packOnStorage?: boolean): string | null {
  if (isBuiltinTopic(topic)) return resolveSourcesDir(repoRoot());
  return packFile(topic as RunTopic, packOnStorage, 'sources folder', 'sources') ?? null;
}

/** Append the run's calibration row under the host's root, else the run's own. False when there is nowhere to write. */
export function appendRunCalibration(
  point: Parameters<typeof appendCalibrationLog>[0], hostRoot: string | undefined, root: string | undefined, revision: Parameters<typeof appendCalibrationLog>[2],
): boolean {
  const target = hostRoot ?? root;
  if (target === undefined) return false;
  appendCalibrationLog(point, target, revision);
  return true;
}

/** The tuning write-back lands in this repo's own config, so only the AI topic's log may tune it. */
export function tuneFromRun(topic: Pick<TopicContext, 'id'>, root: string | undefined, tune: (root: string) => void): void {
  if (root !== undefined && isBuiltinTopic(topic)) tune(root);
}

/** The greatest-hits list to exclude. The AI topic asked for it and has none: an error, as before. Another pack without one: nothing to exclude. */
export function runGreatestHits(topic: RunTopic, packOnStorage: boolean | undefined, knownNodeIds: Set<string>, debateId?: string): Set<string> | undefined {
  const root = engineRunDataRoot(topic, packOnStorage);
  const set = root === undefined ? null : loadGreatestHitsFile(root, knownNodeIds);
  if (set) return set;
  if (!isBuiltinTopic(topic)) {
    warnNotInPack(topic, 'greatest-hits list', 'calibration/greatest-hits.json', debateId);
    return undefined;
  }
  throw new ActionableError({
    goal: 'Apply greatest-hits node exclusion for debate setup',
    problem: 'excludeGreatestHits is enabled but calibration/greatest-hits.json is missing',
    location: 'getRelevantTaxonomyContext',
    nextSteps: [
      'Generate the file: call generateGreatestHitsFile(dataRoot) from corpusCoverage.ts',
      `Expected at: ${path.join(root!, 'calibration', 'greatest-hits.json')}`,
      'Or set excludeGreatestHits: false in the debate config to disable',
    ],
  });
}

export function runSituationStatements(topic: RunTopic, packOnStorage?: boolean, debateId?: string): ReturnType<typeof loadSituationStatements> {
  const root = engineRunDataRoot(topic, packOnStorage);
  const statements = root === undefined ? null : loadSituationStatements(root);
  if (!statements && !isBuiltinTopic(topic)) warnNotInPack(topic, 'situation statements', root ?? 'no data folder', debateId);
  return statements;
}

/**
 * A debate with a seated camp that has no taxonomy nodes argues with no evidence, and the loader only warns (t/3165: sixteen paid debates did).
 * The command line and the MCP server call this before the first AI call. The loader's empty default stays for other callers.
 */
export function assertSeatedCampsHaveNodes(
  taxonomy: Parameters<typeof campEntries>[0], seats: readonly string[], topic: RunTopic, repoRoot: () => string,
): void {
  const counts = new Map(campEntries(taxonomy).map(c => [c.key, c.nodes.length]));
  const empty = [...new Set(seats)].filter(seat => seat !== 'user' && !counts.get(seat));
  if (empty.length === 0) return;
  throw new ActionableError({
    goal: `Start a debate on topic "${topic.id}"`,
    problem: `no taxonomy nodes for the seated camp(s) ${empty.join(', ')}; the data folder used was ${resolveRunDataRoot(topic, repoRoot)}`,
    location: 'lib/debate/runDataRoot.ts assertSeatedCampsHaveNodes',
    nextSteps: isBuiltinTopic(topic)
      ? ['Set AI_TRIAD_DATA_ROOT to the ai-triad-data checkout (a run from a worktree does not find it by itself).', 'Or fix data_root in .aitriad.json.']
      : ['Add the camp\'s nodes to its taxonomy file in the topic pack, or leave that camp out of activePovers.'],
  });
}
