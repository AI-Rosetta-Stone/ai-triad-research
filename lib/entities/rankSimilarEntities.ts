// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Top-k similar-entity ranking for the debate glossary's "Define this term" editor
// (t/1537, PI request t/1524; HLD t1524-debate-glossary-hld.md §3.5 step 2).
//
// Unlike resolveEntityName (one resolution or a refusal), this returns up to k suggestions
// for a human to pick from: exact name/alias hits first, then entities whose NAME vector
// clears the cosine floor. The human confirms, so the open nearest-neighbour restriction
// that binds the resolver (t/1881) does not apply here; `preselect` says whether the top
// suggestion is safe to highlight by default. PURE: no I/O, no embedding-model call.

import type { EntityRef } from './types.js';
import { parseEntityRef } from './types.js';
import { cosineSimilarity } from '../embeddings/similarity.js';
import { type EntityVectorStored } from './entityVectors.js';
import {
  normalizeName,
  usableNameVector,
  ENTITY_RESOLUTION_MIN_COSINE,
  ENTITY_RESOLUTION_MARGIN,
  type ApprovedEntityView,
} from './nameResolver.js';

/** An entity view that may still carry lifecycle fields. The caller should pre-filter, but
 *  proposed and merged entities are dropped here too, so a caller slip cannot list one. */
export interface RankableEntityView extends ApprovedEntityView {
  status?: string;
  merged_into?: string | null;
}

export interface SimilarEntityCandidate {
  ref: EntityRef;
  via: 'alias' | 'embedding';
  /** Cosine against the query vector when one could be computed; 1 is NOT implied by an alias hit. */
  score?: number;
}

export interface SimilarEntityRanking {
  candidates: SimilarEntityCandidate[];
  /** True when the top candidate is the ONLY alias hit, or is a cosine hit beating the runner-up by `margin`. */
  preselect: boolean;
}

export const SIMILAR_ENTITIES_DEFAULT_K = 3;

function isListable(e: RankableEntityView): boolean {
  if (e.merged_into) return false;
  return e.status === undefined || e.status === 'approved';
}

function matchesName(e: ApprovedEntityView, q: string): boolean {
  return normalizeName(e.name) === q || e.aliases.some((a) => normalizeName(a) === q);
}

function byScoreDesc(a: SimilarEntityCandidate, b: SimilarEntityCandidate): number {
  return (b.score ?? -Infinity) - (a.score ?? -Infinity);
}

function classify(
  e: RankableEntityView,
  q: string,
  queryVector: number[] | undefined,
  getVector: (id: string) => EntityVectorStored | undefined,
  getSrcHash: (id: string) => string | undefined,
  digest: (utf8Bytes: Uint8Array) => string,
  onSkip: (id: string, reason: 'stale' | 'unhashed') => void,
  minCosine: number,
): SimilarEntityCandidate | undefined {
  if (!isListable(e)) return undefined;
  const ref = parseEntityRef(e.id);
  if (!ref) return undefined;
  const vec = queryVector?.length ? usableNameVector(e, getVector, getSrcHash, digest, { onStaleVectorSkipped: onSkip }) : undefined;
  const score = vec && queryVector ? cosineSimilarity(queryVector, vec) : undefined;
  if (q !== '' && matchesName(e, q)) return { ref, via: 'alias', score };
  return score !== undefined && score >= minCosine ? { ref, via: 'embedding', score } : undefined;
}

function warnSkipped(skipped: { stale: number; unhashed: number }): void {
  if (skipped.stale + skipped.unhashed === 0) return;
  console.warn(
    `[rankSimilarEntities] WARN skipped ${skipped.stale} stale and ${skipped.unhashed} unhashed entity vector(s); ` +
      'those entities can only be suggested by alias until re-embedded',
  );
}

function shouldPreselect(candidates: SimilarEntityCandidate[], margin: number): boolean {
  const top = candidates[0];
  if (!top) return false;
  // 2+ alias hits is a collision (e.g. 'CPPA', t/1521): the admin picks, never a guess.
  if (top.via === 'alias') return candidates[1]?.via !== 'alias';
  const runnerUp = candidates[1]?.score;
  return runnerUp === undefined || (top.score as number) - runnerUp >= margin;
}

/**
 * Rank approved entities against a term. Alias/name hits come first (ordered by cosine when
 * a trusted vector exists, else input order), then cosine hits >= `minCosine`, at most `k`.
 * A vector that is missing, unhashed or stale is skipped like in {@link resolveEntityName};
 * stale/unhashed skips fire `onStaleVectorSkipped` per entity and are summarised in ONE
 * `console.warn` per call (the fallback is logged, never silent).
 */
export function rankSimilarEntities(
  query: string,
  queryVector: number[] | undefined,
  approved: RankableEntityView[],
  getVector: (id: string) => EntityVectorStored | undefined,
  getSrcHash: (id: string) => string | undefined,
  digest: (utf8Bytes: Uint8Array) => string,
  opts?: {
    minCosine?: number;
    margin?: number;
    k?: number;
    onStaleVectorSkipped?: (id: string, reason: 'stale' | 'unhashed') => void;
  },
): SimilarEntityRanking {
  const minCosine = opts?.minCosine ?? ENTITY_RESOLUTION_MIN_COSINE;
  const margin = opts?.margin ?? ENTITY_RESOLUTION_MARGIN;
  const k = opts?.k ?? SIMILAR_ENTITIES_DEFAULT_K;
  const q = normalizeName(query);
  const skipped = { stale: 0, unhashed: 0 };
  const onSkip = (id: string, reason: 'stale' | 'unhashed') => {
    skipped[reason]++;
    opts?.onStaleVectorSkipped?.(id, reason);
  };

  const aliasHits: SimilarEntityCandidate[] = [];
  const cosineHits: SimilarEntityCandidate[] = [];
  for (const e of approved) {
    const hit = classify(e, q, queryVector, getVector, getSrcHash, digest, onSkip, minCosine);
    if (hit?.via === 'alias') aliasHits.push(hit);
    else if (hit) cosineHits.push(hit);
  }
  warnSkipped(skipped);

  aliasHits.sort(byScoreDesc); // stable: ties and unscored keep input order
  cosineHits.sort(byScoreDesc);
  const candidates = [...aliasHits, ...cosineHits].slice(0, k);
  if (candidates.length === 0) return { candidates, preselect: false };

  return { candidates, preselect: shouldPreselect(candidates, margin) };
}
