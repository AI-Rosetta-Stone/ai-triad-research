// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Desktop link-target search (t/1622, HLD t1616 §4): one search across entities, organizations, vocabulary and
// lineage for the term editor's "Link to an existing item". Wraps Shared Lib's pure searchLinkTargets with the
// local registries and, for entities only, the local query embedding. Dependencies are injected, so it is
// unit-testable; the IPC handler supplies the real ones. The request comes from the renderer and is
// validated here before anything is read.

import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import {
  LINK_KINDS, LINK_SEARCH_LIMIT, loadLinkRegistries, searchLinkTargets,
  type EntityVectorInputs, type LinkKind, type LinkRegistrySources, type SearchGroup,
} from '../../../lib/linkTargets/index.js';
import type { EntityEmbeddingsFile } from './glossarySimilarEntities.js';
import type { LinkTargetSearchRequest, LinkTargetSearchResult } from './debateGlossaryTypes.js';

const MAX_TERM_CHARS = 80;
const MAX_ALIASES = 10;
const MAX_LIMIT = 10;

export interface LinkSearchDeps {
  sources: LinkRegistrySources;
  embeddings: EntityEmbeddingsFile | null;
  embedQuery: (text: string) => Promise<number[]>;
  digest: (utf8Bytes: Uint8Array) => string;
  /** The desktop's GLOSSARY_LINK_KINDS answer: off offers the entity group only, like the server (t/1884). */
  nonEntityLinks: boolean;
}

function refuse(problem: string): never {
  throw new ActionableError({
    goal: 'Search the registries for a link target',
    problem,
    location: 'linkTargetSearch',
    nextSteps: ['Type the name again and retry'],
  });
}

/** The renderer's request, checked. A bad request is refused before any registry is read. */
export function checkSearchRequest(req: unknown): { term: string; aliases: string[]; limit: number } {
  if (typeof req !== 'object' || req === null) refuse('the search request must be an object');
  const r = req as Partial<LinkTargetSearchRequest>;
  const term = typeof r.term === 'string' ? r.term.trim() : '';
  if (term === '' || term.length > MAX_TERM_CHARS) refuse(`term must be a string of 1-${MAX_TERM_CHARS} characters`);
  const aliases = r.aliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > MAX_ALIASES) refuse(`aliases must be an array of at most ${MAX_ALIASES}`);
  const cleaned = aliases.map((a) => (typeof a === 'string' ? a.trim() : ''));
  if (cleaned.some((a) => a === '' || a.length > MAX_TERM_CHARS)) refuse(`each alias must be a string of 1-${MAX_TERM_CHARS} characters`);
  const limit = r.limit ?? LINK_SEARCH_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) refuse(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  return { term, aliases: cleaned, limit };
}

function warn(message: string, err?: unknown): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'linkTargetSearch', level: 'warn', message,
    error: { name: (err as Error | undefined)?.name ?? 'Fallback', message: err === undefined ? message : String(err) },
  });
}

/** The entity group's embedding inputs, or undefined (with a WARN) so that group falls back to token overlap. */
async function entityVectorsFor(term: string, deps: LinkSearchDeps): Promise<EntityVectorInputs | undefined> {
  const vectors = deps.embeddings?.vectors;
  if (!vectors) {
    warn('entity_embeddings.json is missing or unreadable; entities are matched by name, alias and token overlap only');
    return undefined;
  }
  try {
    const hashes = deps.embeddings?._src_hashes ?? {};
    return { queryVector: await deps.embedQuery(term), getVector: (id) => vectors[id], getSrcHash: (id) => hashes[id], digest: deps.digest };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'linkTargetSearch', level: 'warn',
      message: 'query embedding failed; entities are matched by name, alias and token overlap only',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return undefined;
  }
}

/**
 * Preselect only when exactly ONE row across all groups is an exact or alias match: two candidates (the same name in
 * two registries) leave the choice to the admin, like the entity search before it (TL p/35#339).
 */
export function preselectOf(groups: SearchGroup[]): { kind: LinkKind; id: string } | undefined {
  const hits = groups.flatMap((g) => ('rows' in g ? g.rows.filter((r) => r.matchReason !== 'similar') : []));
  return hits.length === 1 ? { kind: hits[0].kind, id: hits[0].id } : undefined;
}

export async function runLinkTargetSearch(req: unknown, deps: LinkSearchDeps): Promise<LinkTargetSearchResult> {
  const { term, aliases, limit } = checkSearchRequest(req);
  const registries = await loadLinkRegistries(deps.nonEntityLinks ? LINK_KINDS : ['entity'], deps.sources);
  const entityVectors = await entityVectorsFor(term, deps);
  const groups = searchLinkTargets(term, aliases, registries, { limit, ...(entityVectors ? { entityVectors } : {}) });
  const preselect = preselectOf(groups);
  return { groups, ...(preselect ? { preselect } : {}) };
}
