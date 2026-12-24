// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The one place a debate run gets its data root from its topic (t/3136). Node only. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from './errors.js';
import { resolveDataRoot, resolveRepoRoot, loadConflicts } from './taxonomyLoader.js';
import { loadRegistry } from './cruxRegistry.js';
import { appendCalibrationLog } from './calibrationLogger.js';
import { isBuiltinTopic } from './seatInfo.js';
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

/** The AI topic's conflicts never go into another topic's calibration row. */
export function runConflicts(topic: Pick<TopicContext, 'id'>): ReturnType<typeof loadConflicts> {
  return isBuiltinTopic(topic) ? loadConflicts(engineRepoRoot()) : [];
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
