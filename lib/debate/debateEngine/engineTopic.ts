// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA ruling t/2778#9): the debate engine's topic, a constructor dependency beside the taxonomy. Its own module so debateEngine.ts stays
// under its size limit.

import { ActionableError } from '../errors.js';
import type { DebateTaxonomy } from '../taxonomyLoader.js';
import type { TopicContext } from '../../topic/browser.js';

export type { TopicContext };

/**
 * t/2778 (PA ruling t/2778#9): the topic must be the one the taxonomy was loaded for, so a context and a taxonomy of two topics never run together. A legacy
 * LoadedTaxonomy carries no topic id (tests and the deprecated loaders until 3 B), so it is not checked.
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
