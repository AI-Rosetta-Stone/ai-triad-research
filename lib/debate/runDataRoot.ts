// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The one place a debate run gets its data root from its topic (t/3136). Node only. */

import fs from 'node:fs';
import { ActionableError } from './errors.js';
import { resolveDataRoot } from './taxonomyLoader.js';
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
