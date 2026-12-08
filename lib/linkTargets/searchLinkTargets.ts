// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// searchLinkTargets (t/1620, HLD t1616 §4): one search across the linkable registries, grouped by kind.
// PURE: no I/O, no embedding-model call. Ranking: exact label/acronym, then exact alias, then fuzzy
// (embedding cosine for entities when vectors are supplied, whole-word token overlap otherwise).

import { normalizeName } from '../entities/nameResolver.js';
import { rankSimilarEntities } from '../entities/rankSimilarEntities.js';
import type { EntityVectorStored } from '../entities/entityVectors.js';
import type { LinkItem, LinkKind, LinkRow, MatchReason, RegistryResult, SearchGroup } from './types.js';
import { LINK_KINDS } from './types.js';

export const LINK_SEARCH_LIMIT = 5;
/** Token-overlap (Jaccard) floor for a fuzzy hit on the kinds that have no embeddings in v1. */
export const LINK_SEARCH_MIN_OVERLAP = 0.5;

const REASON_RANK: Record<MatchReason, number> = { exact: 0, alias: 1, similar: 2 };
const SCORE: Record<'exact' | 'alias', number> = { exact: 1, alias: 0.95 };

/** Optional embedding inputs for the entity group (the same ones rankSimilarEntities takes). */
export interface EntityVectorInputs {
  queryVector: number[];
  getVector: (id: string) => EntityVectorStored | undefined;
  getSrcHash: (id: string) => string | undefined;
  digest: (utf8Bytes: Uint8Array) => string;
}

const tokensOf = (normalized: string): Set<string> => new Set(normalized.split(' ').filter((t) => t !== ''));

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

function classify(item: LinkItem, primary: string, others: string[], allTerms: string[]): { reason: MatchReason; score: number } | undefined {
  const names = [item.label, ...(item.acronym ? [item.acronym] : [])].map(normalizeName);
  const aliases = item.aliases.map(normalizeName);
  if (names.includes(primary)) return { reason: 'exact', score: SCORE.exact };
  if (others.some((t) => names.includes(t)) || allTerms.some((t) => aliases.includes(t))) return { reason: 'alias', score: SCORE.alias };
  let best = 0;
  const surfaces = [...names, ...aliases];
  for (const t of allTerms) {
    const tt = tokensOf(t);
    for (const s of surfaces) best = Math.max(best, jaccard(tt, tokensOf(s)));
  }
  return best >= LINK_SEARCH_MIN_OVERLAP ? { reason: 'similar', score: best } : undefined;
}

function rowOf(item: LinkItem, reason: MatchReason, score: number): LinkRow {
  return { kind: item.kind, id: item.id, label: item.label, matchReason: reason, score, ...(item.rowDescription ? { description: item.rowDescription } : {}) };
}

function searchOne(
  items: LinkItem[],
  primary: string,
  others: string[],
  allTerms: string[],
  limit: number,
  vectors: EntityVectorInputs | undefined,
  query: string,
): LinkRow[] {
  const rows = new Map<string, LinkRow>();
  for (const item of items) {
    const hit = classify(item, primary, others, allTerms);
    if (hit) rows.set(item.id, rowOf(item, hit.reason, hit.score));
  }
  if (vectors && items.length > 0 && items[0].kind === 'entity') {
    const views = items.map((i) => ({ id: i.id, name: i.label, aliases: i.aliases, description: i.description ?? '' }));
    const ranked = rankSimilarEntities(query, vectors.queryVector, views, vectors.getVector, vectors.getSrcHash, vectors.digest, { k: limit });
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const c of ranked.candidates) {
      const item = byId.get(c.ref.id);
      if (!item || rows.has(item.id) || c.via !== 'embedding') continue;
      rows.set(item.id, rowOf(item, 'similar', c.score ?? 0));
    }
  }
  return [...rows.values()]
    .sort((a, b) => REASON_RANK[a.matchReason] - REASON_RANK[b.matchReason] || b.score - a.score || a.label.localeCompare(b.label))
    .slice(0, limit);
}

/**
 * Search every registry in `registries` for the term and its aliases. Groups come back in the fixed
 * kind order, each with at most `limit` rows; a registry that failed to load returns `{kind, error}`,
 * never an empty list. Proposed or merged items are not in `registries` (the loaders drop them).
 */
export function searchLinkTargets(
  query: string,
  aliases: readonly string[],
  registries: Partial<Record<LinkKind, RegistryResult>>,
  opts: { limit?: number; entityVectors?: EntityVectorInputs } = {},
): SearchGroup[] {
  const limit = opts.limit ?? LINK_SEARCH_LIMIT;
  const primary = normalizeName(query);
  const others = [...new Set(aliases.map(normalizeName).filter((a) => a !== '' && a !== primary))];
  const allTerms = [primary, ...others].filter((t) => t !== '');
  const groups: SearchGroup[] = [];
  for (const kind of LINK_KINDS) {
    const reg = registries[kind];
    if (!reg) continue;
    if ('error' in reg) {
      groups.push({ kind, error: reg.error });
      continue;
    }
    groups.push({ kind, rows: allTerms.length === 0 ? [] : searchOne(reg.items, primary, others, allTerms, limit, opts.entityVectors, query) });
  }
  return groups;
}
