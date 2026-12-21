// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1969 S5 (i): the default topic's camp prefixes, handed over by server.ts at startup so the storage layer imports nothing of the built-in AI pack
 * (topicContextResolver.test.ts, PA t/1969#9 point A). A non-default topic reads its synthetic corpus through `loadSyntheticCorpusFor` (topicPackFileReaders.ts).
 */

import { ActionableError } from '../../../../lib/debate/errors.js';

let prefixes: ReadonlySet<string> | null = null;

export function setDefaultTopicCampPrefixes(list: readonly string[]): void { prefixes = new Set(list); }

/** The prefixes set at startup. Unset is a startup bug, never a silent empty set. */
export function defaultTopicCampPrefixes(): ReadonlySet<string> {
  if (prefixes === null) {
    throw new ActionableError({
      goal: 'Read the default topic synthetic corpus', problem: 'the default topic camp prefixes were never set (server.ts calls setDefaultTopicCampPrefixes at startup)',
      location: 'server/storage/defaultTopicCamps.ts -> defaultTopicCampPrefixes', nextSteps: ['Call setDefaultTopicCampPrefixes(camps.map(c => c.prefix)) before the first synthetic read'],
    });
  }
  return prefixes;
}

export function clearDefaultTopicCampPrefixesForTests(): void { prefixes = null; }
