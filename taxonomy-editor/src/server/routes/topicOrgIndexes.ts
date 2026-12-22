// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2776 (PA t/2170#72): ONE per-topic cache of another topic's organization indexes, shared by every route that needs them (routes/organizations.ts and routes/entity.ts), so an organization
// read for one topic is fetched once per ttl whichever route asks first. The cache is state on the ServerCtx object (a WeakMap keyed by it, ADR-0004 rule 6: no module-level topic state);
// the default topic never comes here (organizations.ts keeps its own process-wide cache).

import { buildTopicOrgIndexes, type TopicOrgIndexes } from '../organizations.js';
import { readOrganizationsFor, readOrganizationEdgesFor } from '../storage/topicPackFileReaders.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';
import { createTopicEvidenceIndexCache, type TopicEvidenceIndexCache } from './topicEvidenceIndexCache.js';

const caches = new WeakMap<object, TopicEvidenceIndexCache>();

/** The reverse indexes of the scope's topic: built from ITS organizations and edge files (strict, base ref), cached per topic id for this ctx. A failed read is thrown and not cached. */
export async function topicOrgIndexes(ctx: object, scope: TopicReadScope): Promise<TopicOrgIndexes> {
  let cache = caches.get(ctx);
  if (!cache) { cache = createTopicEvidenceIndexCache(); caches.set(ctx, cache); }
  return await cache.get(scope.ctx.id, async () => buildTopicOrgIndexes(await readOrganizationsFor(scope), await readOrganizationEdgesFor(scope))) as TopicOrgIndexes;
}
