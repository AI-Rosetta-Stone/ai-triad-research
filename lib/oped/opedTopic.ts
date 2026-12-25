// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Which topic an op-ed run is for, and what grounding reads for it (t/3272). The AI topic loads as it always has; another topic
// loads its own taxonomy and passes its own camps to node selection.

import { ActionableError } from '../debate/errors.js';
import { campNodes } from '../debate/campAccessors.js';
import { loadTaxonomyFor, type LoadedTaxonomy } from '../debate/taxonomyLoader.js';
import type { PovNode, SituationNode } from '../debate/taxonomyTypes.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { TopicContext } from '../topic/context.js';

export interface OpEdGroundingSource {
  campNodes(camp: string): PovNode[];
  situations: SituationNode[];
  embeddings: LoadedTaxonomy['embeddings'];
  /** Node id prefix to camp key, for the per-camp minimum of node selection. */
  campPrefixes: Record<string, string>;
}

/** The topic when it is not the built-in AI topic (which is also what no topic means). */
export const otherTopic = (topic: TopicContext | undefined): TopicContext | undefined =>
  topic && topic.id !== BUILTIN_AI_CONTEXT.id ? topic : undefined;

/** `loadAi` is the caller's AI-topic load: that call stays where t/2764 pins it. */
export function loadOpEdGrounding(topic: TopicContext | undefined, loadAi: () => LoadedTaxonomy): OpEdGroundingSource {
  const pack = otherTopic(topic);
  const taxonomy = pack ? loadTaxonomyFor(pack) : loadAi();
  const has = new Set((pack ?? BUILTIN_AI_CONTEXT).campKeys as readonly string[]);
  return {
    // A camp the topic does not have grounds nothing for the AI topic, as before; a pack request was refused before this.
    campNodes: (camp) => (has.has(camp) ? [...campNodes<PovNode>(taxonomy, camp)] : []),
    situations: (taxonomy.situations?.nodes ?? []) as SituationNode[],
    embeddings: taxonomy.embeddings,
    campPrefixes: Object.fromEntries((pack ?? BUILTIN_AI_CONTEXT).camps.map((c) => [c.nodePrefix, c.key])),
  };
}

/** Another topic's op-eds are refused until its personas voice them: a built-in AI voice must never speak for it. */
export function refuseOtherTopicForNow(topic: TopicContext | undefined): void {
  const pack = otherTopic(topic);
  if (!pack) return;
  throw new ActionableError({
    goal: 'Generate an op-ed set',
    problem: `Op-eds can't yet be written on the topic "${pack.id}": its camps' voices are not supported`,
    location: 'lib/oped/opedTopic.ts refuseOtherTopicForNow',
    nextSteps: ['Open the AI topic to write an op-ed.'],
    code: 'oped_topic_not_supported',
  });
}
