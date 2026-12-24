// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3154 (D-148): which camp nodes of the request topic have NO source, for the hosted site's mark. The rule is lib/sourceIndex's (`nodeSourceState`, t/3206), never restated here.
// It never marks what it cannot tell: an index without the 'citation' count cannot separate a cited node from an unsourced one (`indexDistinguishesCited`).

import type { ServerCtx } from './context.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { indexDistinguishesCited, nodeSourceState } from '../../../../lib/sourceIndex/nodeSourceLinks.js';
import * as fileIO from '../storage/fileIO.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import { readPackFileFor } from '../storage/topicPackFileReaders.js';
import { readTaxonomyFileFor, type TopicReadScope } from '../storage/topicPackReaders.js';
import { log } from '../logger.js';

export type SourceMarksAnswer =
  | { status: 'marks'; noSourceNodeIds: string[] }
  | { status: 'off' }
  | { status: 'cannot-tell' };

export const SOURCE_MARKS_CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; answer: Promise<SourceMarksAnswer> }>();

/** Test hook. */
export function clearSourceMarksCacheForTests(): void { cache.clear(); }

type NodeFile = { nodes?: Array<{ id?: unknown }> };

async function compute(ctx: ServerCtx, topic: TopicContext): Promise<SourceMarksAnswer> {
  // The default topic reads through the process-wide backend, as its other pack files do; any other topic through its own.
  const isDefault = topic.id === ctx.defaultTopicId;
  const scope: TopicReadScope = { backend: isDefault ? fileIO.getBackend() : (await ctx.topicBackends.get(topic.id)).backend, ctx: topic };
  const index = (await readPackFileFor(scope, 'sourceIndex', { ref: BASE_BRANCH_REF }))?.data as { index?: Record<string, unknown> } | undefined;
  if (!indexDistinguishesCited(index)) {
    log.server.warn({ topicId: topic.id, indexPresent: index !== undefined }, 'Source marks: the source index cannot tell a cited node from one with no source, so none are marked (t/3154)');
    return { status: 'cannot-tell' };
  }
  const links = index?.index ?? {};
  const noSourceNodeIds: string[] = [];
  for (const camp of topic.camps) {
    const file = (isDefault ? await fileIO.readTaxonomyFile(camp.fileStem, { ref: BASE_BRANCH_REF }) : await readTaxonomyFileFor(scope, camp.key, { ref: BASE_BRANCH_REF })) as NodeFile;
    for (const { id } of file.nodes ?? []) {
      if (typeof id !== 'string') continue;
      // The builder writes every live node as a key, with an empty list when it has no source. A missing key means 'not in the index' (a replaced node, or one added since the build), never 'no source'.
      const own = Object.prototype.hasOwnProperty.call(links, id) ? links[id] : undefined;
      if (Array.isArray(own) && nodeSourceState(own) === 'none') noSourceNodeIds.push(id);
    }
  }
  return { status: 'marks', noSourceNodeIds };
}

/** The answer for a topic. A pack whose setting is not 'everywhere' is 'off' and nothing is read. A failure is not cached. */
export function sourceMarksAnswer(ctx: ServerCtx, topic: TopicContext, now: () => number = Date.now): Promise<SourceMarksAnswer> {
  if (topic.manifest.modules.unsourcedMark?.visibility !== 'everywhere') return Promise.resolve({ status: 'off' });
  const hit = cache.get(topic.id);
  if (hit && now() - hit.at < SOURCE_MARKS_CACHE_TTL_MS) return hit.answer;
  const answer = compute(ctx, topic);
  cache.set(topic.id, { at: now(), answer });
  answer.catch(() => { /* telemetry — silent by design: the route records it; drop the entry so the next request retries */ cache.delete(topic.id); });
  return answer;
}
