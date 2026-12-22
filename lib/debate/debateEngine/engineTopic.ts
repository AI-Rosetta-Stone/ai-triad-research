// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA ruling t/2778#9): the debate engine's topic, a constructor dependency beside the taxonomy. Its own module so debateEngine.ts stays
// under its size limit.

import { ActionableError } from '../errors.js';
import type { DebateTaxonomy } from '../taxonomyLoader.js';
import { LEGACY_CAMP_KEYS } from '../legacyCampKeys.js';
import type { TopicContext } from '../../topic/browser.js';

export type { TopicContext };

/**
 * t/2778 (PA ruling t/2778#9): the topic must be the one the taxonomy was loaded for, so a context and a taxonomy of two topics never run together. A legacy
 * LoadedTaxonomy carries no topic id (tests and the deprecated loaders until 3 B), so it is not checked.
 * (PA t/2778#14: by id. Its camps are checked instead: the context's camp keys must be exactly the three it holds.)
 */
export function assertTopicMatchesTaxonomy(topic: TopicContext, taxonomy: DebateTaxonomy): TopicContext {
  if (!topic) {
    throw new ActionableError({
      goal: 'Start a debate',
      problem: 'no topic context was given to the debate engine',
      location: 'DebateEngine constructor',
      nextSteps: ['Pass the TopicContext of the topic the taxonomy was loaded for (for the built-in AI topic, BUILTIN_AI_CONTEXT)'],
    });
  }
  const taxonomyTopicId = 'topicId' in taxonomy ? taxonomy.topicId : undefined;
  // PA t/2778#14: a legacy taxonomy holds exactly the three legacy camps, so its context must have exactly those keys (the rule legacyTaxonomy applies).
  if (taxonomyTopicId === undefined) {
    const keys = topic.campKeys;
    if (keys.length !== LEGACY_CAMP_KEYS.length || !LEGACY_CAMP_KEYS.every(k => keys.includes(k))) {
      throw new ActionableError({
        goal: 'Start a debate',
        problem: `the taxonomy has the legacy three-camp shape [${LEGACY_CAMP_KEYS.join(', ')}], but topic ${topic.id} has the camps [${keys.join(', ')}]`,
        location: 'DebateEngine constructor',
        nextSteps: ['Load the taxonomy in the topic shape with the same context (loadTaxonomyIn(topic, root))'],
      });
    }
  }
  if (taxonomyTopicId !== undefined && taxonomyTopicId !== topic.id) {
    throw new ActionableError({
      goal: 'Start a debate',
      problem: `the topic context is "${topic.id}" but the taxonomy was loaded for "${taxonomyTopicId}"`,
      location: 'DebateEngine constructor',
      nextSteps: ['Load the taxonomy with the same context you pass the engine (loadTaxonomyIn(topic, root))'],
    });
  }
  return topic;
}
