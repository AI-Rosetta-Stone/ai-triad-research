// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 B2 group 4b: the reads GET /api/entity/:ref makes, as ONE object per request, so the six per-kind resolvers (routes/entity.ts) never name a reader themselves. The DEFAULT topic's set
// is the process-wide readers the route has always called, byte for byte; another topic's set reads ITS OWN files through ITS OWN backend (ServerStorage's `*For` readers), with its organization
// indexes and its entity registry cached PER topic (one entry per topic id, concurrent misses share one read, a failed read is never cached; routes/topicEvidenceIndexCache.ts). A failed read for
// another topic is a thrown error (the route answers its status with a fixed message), never "no such entity", and it never sets the process-wide entity or organizations status.

import type { ColloquialTerm } from '../../../../lib/dictionary/types.js';
import type { Entity } from '../../../../lib/entities/types.js';
import type { Organization } from '../../../../lib/organizations/types.js';
import * as fileIO from '../storage/fileIO.js';
import { log } from '../logger.js';
import { getOrganizationById, organizationByIdIn } from '../organizations.js';
import { topicOrgIndexes } from './topicOrgIndexes.js';
import { loadSourcesIndex } from '../storage/sourcesIndexReader.js';
import { readTaxonomyFileFor, type TopicReadScope } from '../storage/topicPackReaders.js';
import { readPolicyRegistryFor, loadColloquialTermsFor, readEntitiesFor, readPackFileFor } from '../storage/topicPackFileReaders.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import { createTopicEvidenceIndexCache, type TopicEvidenceIndexCache } from './topicEvidenceIndexCache.js';

type SourcesIndex = NonNullable<Awaited<ReturnType<typeof loadSourcesIndex>>>;

export interface EntityReaders {
  organization(id: string): Promise<Organization | null>;
  policyRegistry(): Promise<unknown>;
  /** A camp's file (the default topic reads it by file stem, another topic by camp key); an absent file is null. */
  campFile(camp: { key: string; fileStem: string }): Promise<unknown>;
  /** The situations file (cross-cutting fallback included); an absent file is null. */
  situations(): Promise<unknown>;
  colloquialTerms(): Promise<ColloquialTerm[]>;
  entityRegistry(): Promise<Map<string, Entity> | null>;
  sourcesIndex(): Promise<SourcesIndex | null>;
}

/** The process-wide readers the route has always used (the default topic). */
export function defaultEntityReaders(): EntityReaders {
  return {
    organization: (id) => getOrganizationById(id),
    policyRegistry: () => fileIO.readPolicyRegistry(),
    campFile: (camp) => fileIO.readTaxonomyFile(camp.fileStem),
    situations: () => fileIO.readTaxonomyFile('situations'),
    colloquialTerms: async () => (await fileIO.loadDictionary()).colloquial as ColloquialTerm[],
    entityRegistry: () => fileIO.readEntityRegistry(),
    sourcesIndex: () => loadSourcesIndex(),
  };
}

/** The caches ONE registrar holds for another topic's entity reads. */
export interface TopicEntityCaches { registries: TopicEvidenceIndexCache; terms: TopicEvidenceIndexCache; sources: TopicEvidenceIndexCache }
export function createTopicEntityCaches(): TopicEntityCaches {
  return { registries: createTopicEvidenceIndexCache(), terms: createTopicEvidenceIndexCache(), sources: createTopicEvidenceIndexCache() };
}

const isAbsentFile = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'TAXONOMY_FILE_NOT_FOUND';
/** An absent file is "no such node"; any other failure is the error. */
async function readOrNull(scope: TopicReadScope, pov: string): Promise<unknown> {
  try { return await readTaxonomyFileFor(scope, pov); } catch (err) {
    if (!isAbsentFile(err)) throw err;
    log.server.warn({ component: 'entity-readers', topic: scope.ctx.id }, 'entity ref: the topic has no such taxonomy file; the ref is not found (t/2170 B2 group 4b)'); // an expected absence: no such node
    return null;
  }
}

/** Another topic's readers: its own backend, base-ref pinned where the default reader is, cached per topic where the default one caches. */
export function topicEntityReaders(scope: TopicReadScope, caches: TopicEntityCaches, ctx: object): EntityReaders {
  const id = scope.ctx.id;
  return {
    organization: async (orgId) => {
      return organizationByIdIn(await topicOrgIndexes(ctx, scope), orgId); // the cache shared with routes/organizations.ts (t/2776)
    },
    policyRegistry: () => readPolicyRegistryFor(scope),
    campFile: (camp) => readOrNull(scope, camp.key),
    situations: () => readOrNull(scope, 'situations'),
    // t/2776: cached per topic (a term ref must not list and read the dictionary folders again for every request)
    colloquialTerms: async () => await caches.terms.get(id, async () => loadColloquialTermsFor(scope)) as ColloquialTerm[],
    entityRegistry: async () => await caches.registries.get(id, async () => {
      const list = await readEntitiesFor(scope);
      return list === null ? null : new Map((list as Entity[]).filter((e) => e && typeof e.id === 'string').map((e) => [e.id, e]));
    }) as Map<string, Entity> | null,
    // t/2776: cached per topic (an entity ref must not read and parse the sources index again for every request)
    sourcesIndex: async () => await caches.sources.get(id, async () => (await readPackFileFor(scope, 'sourcesIndex', { ref: BASE_BRANCH_REF }))?.data ?? null) as SourcesIndex | null,
  };
}
