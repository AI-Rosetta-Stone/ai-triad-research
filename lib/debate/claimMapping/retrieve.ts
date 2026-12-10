// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Step 7.1 of claim-extraction spec r5 (t/1272, W8): retrieve candidate claims for one taxonomy node.
 *
 * Mapping starts from the node: query the claim index with the node's label and definition, dense similarity plus BM25,
 * fused by reciprocal rank; collapse near-duplicates from the same document (similarity of at least 0.88, keep the
 * higher-ranked); keep the top 20. Claim `type` and node kind are NOT filters: an empirical claim can oppose an Intention node.
 *
 * The index is injected (`ClaimIndexLike` is the part of Shared Lib's ClaimIndex, lib/claims/claimIndex.ts, that is used here),
 * and so is the embedding of the node text, so the tests spend nothing and need no model.
 */

/** A ranked hit from one list of the index. */
export interface ClaimHitLike { claimId: string; score: number }

/** The record fields retrieval reads. */
export interface IndexedClaimLike { claimId: string; docId: string }

/** The slice of Shared Lib's ClaimIndex that retrieval uses. */
export interface ClaimIndexLike {
  dense(vector: readonly number[], k: number): ClaimHitLike[];
  bm25(text: string, k: number): ClaimHitLike[];
  get(claimId: string): IndexedClaimLike | undefined;
  /** Cosine of two indexed claims; undefined when either is not indexed. */
  similarity(a: string, b: string): number | undefined;
}

export interface NodeQuery {
  /** The node id. It comes from the caller's query and is never read from model output. */
  id: string;
  label: string;
  definition: string;
}

export interface RetrieveOptions {
  /** Claims kept (spec parameter: 20). */
  topK?: number;
  /** Near-duplicate similarity from which the lower-ranked claim of the same document is dropped (spec parameter: 0.88). */
  duplicateSimilarity?: number;
  /** Candidates asked of each list before fusion. */
  perListK?: number;
  /** The reciprocal-rank-fusion constant. */
  rrfK?: number;
}

export interface Retrieved {
  claimId: string;
  docId: string;
  /** Reciprocal-rank-fusion score. */
  rrf: number;
  /** 1-based rank after collapse. */
  rank: number;
  /** 1-based rank in the dense list before fusion, or null when the dense list did not return it. */
  denseRank: number | null;
  /** 1-based rank in the BM25 list before fusion, or null when BM25 did not return it. */
  bm25Rank: number | null;
}

export const DEFAULT_TOP_K = 20;
export const DEFAULT_DUPLICATE_SIMILARITY = 0.88;
/**
 * Candidates taken from EACH ranker before fusion (TL ruling on t/1272, p/32#498): about 10 from the dense list and 10 from BM25, deduplicated,
 * so up to 20 reach the relation call and neither ranker can crowd the other out. Overlap and the near-duplicate collapse can leave fewer.
 */
export const DEFAULT_PER_LIST_K = 10;
export const DEFAULT_RRF_K = 60;

/** The text the node is searched with: its label and its definition. */
export function nodeQueryText(node: NodeQuery): string {
  return `${node.label}\n${node.definition}`.trim();
}

/** Reciprocal-rank fusion of ranked lists: sum of 1 / (k + rank), rank 1-based. Ties break by claim id so the order is stable. */
export function fuseRanks(lists: readonly (readonly ClaimHitLike[])[], rrfK: number = DEFAULT_RRF_K): { claimId: string; rrf: number; ranks: (number | null)[] }[] {
  const fused = new Map<string, { rrf: number; ranks: (number | null)[] }>();
  lists.forEach((list, l) => {
    list.forEach((hit, i) => {
      const entry = fused.get(hit.claimId) ?? { rrf: 0, ranks: lists.map(() => null) };
      entry.rrf += 1 / (rrfK + i + 1);
      entry.ranks[l] = i + 1; // 1-based rank in this list
      fused.set(hit.claimId, entry);
    });
  });
  return [...fused.entries()]
    .map(([claimId, e]) => ({ claimId, rrf: e.rrf, ranks: e.ranks }))
    .sort((a, b) => b.rrf - a.rrf || (a.claimId < b.claimId ? -1 : a.claimId > b.claimId ? 1 : 0));
}

export type RankBucket = '1-5' | '6-10' | '11+';
export type RetrievalSource = 'both' | 'dense_only' | 'bm25_only';

/** Which part of the candidate list a claim sits in (t/1272#9, TL p/32#496: is the judge's pick coming from ranks 6-10?). */
export function rankBucket(rank: number): RankBucket {
  return rank <= 5 ? '1-5' : rank <= 10 ? '6-10' : '11+';
}

/** Which ranker found the claim: both, only the dense list, or only BM25 (CL: the union holds more than either alone). */
export function retrievalSource(r: Pick<Retrieved, 'denseRank' | 'bm25Rank'>): RetrievalSource {
  if (r.denseRank !== null && r.bm25Rank !== null) return 'both';
  return r.denseRank !== null ? 'dense_only' : 'bm25_only';
}

/**
 * The top claims for a node. `embedNode` is the caller's embedding of {@link nodeQueryText} (the index holds no model).
 * A fused claim the index no longer has is skipped (stale list), never guessed at.
 */
export function retrieveForNode(
  node: NodeQuery,
  index: ClaimIndexLike,
  embedNode: (text: string) => readonly number[],
  opts: RetrieveOptions = {},
): Retrieved[] {
  const topK = opts.topK ?? DEFAULT_TOP_K;
  const dup = opts.duplicateSimilarity ?? DEFAULT_DUPLICATE_SIMILARITY;
  const perList = opts.perListK ?? DEFAULT_PER_LIST_K;
  const text = nodeQueryText(node);
  const fused = fuseRanks([index.dense(embedNode(text), perList), index.bm25(text, perList)], opts.rrfK ?? DEFAULT_RRF_K);

  const kept: Retrieved[] = [];
  for (const f of fused) {
    if (kept.length >= topK) break;
    const claim = index.get(f.claimId);
    if (!claim) continue;
    const isDuplicate = kept.some(k => k.docId === claim.docId && (index.similarity(k.claimId, f.claimId) ?? 0) >= dup);
    if (isDuplicate) continue;
    kept.push({ claimId: f.claimId, docId: claim.docId, rrf: f.rrf, rank: kept.length + 1, denseRank: f.ranks[0], bm25Rank: f.ranks[1] });
  }
  return kept;
}
