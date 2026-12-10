// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { fuseRanks, nodeQueryText, retrieveForNode, rankBucket, retrievalSource, DEFAULT_RRF_K, DEFAULT_TOP_K, DEFAULT_DUPLICATE_SIMILARITY, DEFAULT_PER_LIST_K, type ClaimIndexLike, type ClaimHitLike } from './retrieve.js';

const hits = (...ids: string[]): ClaimHitLike[] => ids.map((claimId, i) => ({ claimId, score: 1 - i / 100 }));

/** An in-memory index: a doc per claim id prefix ('a1' is document 'a'), explicit similarities. */
function makeIndex(dense: string[], bm25: string[], sims: Record<string, number> = {}, missing: string[] = []): ClaimIndexLike & { dense: ReturnType<typeof vi.fn>; bm25: ReturnType<typeof vi.fn> } {
  return {
    dense: vi.fn(() => hits(...dense)),
    bm25: vi.fn(() => hits(...bm25)),
    get: id => (missing.includes(id) ? undefined : { claimId: id, docId: id.replace(/\d+$/, '') }),
    similarity: (a, b) => sims[`${a}|${b}`] ?? sims[`${b}|${a}`],
  };
}
const node = { id: 'saf-beliefs-296', label: 'Inequality erodes democracy', definition: 'Concentrated wealth weakens democratic institutions.' };
const embed = vi.fn((_t: string) => [0.1, 0.2]);

describe('rank statistics (t/1272#9)', () => {
  it('fuseRanks reports the 1-based rank of each claim in each list, null where a list did not return it', () => {
    const f = fuseRanks([hits('x', 'y'), hits('y', 'z')]);
    const by = Object.fromEntries(f.map(r => [r.claimId, r.ranks]));
    expect(by).toEqual({ x: [1, null], y: [2, 1], z: [null, 2] });
  });
  it('retrieveForNode carries the dense and BM25 ranks of each kept claim', () => {
    const r = retrieveForNode(node, makeIndex(['a1', 'b1'], ['b1', 'c1']), embed);
    expect(r.map(x => [x.claimId, x.denseRank, x.bm25Rank])).toEqual([['b1', 2, 1], ['a1', 1, null], ['c1', null, 2]]);
  });
  it('rankBucket splits at 5 and 10', () => {
    expect([1, 5, 6, 10, 11, 20].map(rankBucket)).toEqual(['1-5', '1-5', '6-10', '6-10', '11+', '11+']);
  });
  it('retrievalSource says which ranker found the claim', () => {
    expect(retrievalSource({ denseRank: 3, bm25Rank: 9 })).toBe('both');
    expect(retrievalSource({ denseRank: 3, bm25Rank: null })).toBe('dense_only');
    expect(retrievalSource({ denseRank: null, bm25Rank: 4 })).toBe('bm25_only');
  });
});

describe('fuseRanks', () => {
  it('sums 1/(k+rank) over the lists, so a claim high in both lists beats one that is first in only one', () => {
    const f = fuseRanks([hits('x', 'y', 'z'), hits('y', 'w', 'x')], 60);
    expect(f.map(r => r.claimId)).toEqual(['y', 'x', 'w', 'z']);
    expect(f[0].rrf).toBeCloseTo(1 / 62 + 1 / 61, 10);
    expect(f.find(r => r.claimId === 'z')!.rrf).toBeCloseTo(1 / 63, 10);
  });
  it('breaks ties by claim id and handles empty lists', () => {
    expect(fuseRanks([hits('b'), hits('a')]).map(r => r.claimId)).toEqual(['a', 'b']);
    expect(fuseRanks([[], []])).toEqual([]);
  });
  it('the spec parameters are pinned: rrf constant 60, top 20, near-duplicate 0.88, 10 candidates from each list (TL p/32#498); the default constant drives the scores', () => {
    expect([DEFAULT_RRF_K, DEFAULT_TOP_K, DEFAULT_DUPLICATE_SIMILARITY, DEFAULT_PER_LIST_K]).toEqual([60, 20, 0.88, 10]);
    expect(fuseRanks([hits('a')])[0].rrf).toBeCloseTo(1 / 61, 12);
  });
  it('the rrf constant changes the scores', () => {
    expect(fuseRanks([hits('a')], 10)[0].rrf).toBeCloseTo(1 / 11, 10);
  });
});

describe('retrieveForNode', () => {
  it('queries both lists with the node label and definition, embedding that same text', () => {
    const idx = makeIndex(['a1'], ['a1']);
    retrieveForNode(node, idx, embed);
    const text = nodeQueryText(node);
    expect(text).toBe(`${node.label}\n${node.definition}`);
    expect(embed).toHaveBeenCalledWith(text);
    expect(idx.dense).toHaveBeenCalledWith([0.1, 0.2], 10);
    expect(idx.bm25).toHaveBeenCalledWith(text, 10);
  });

  it('takes the union of the first 10 of the dense list and the first 10 of the BM25 list (TL p/32#498): a claim ranked 11th in a list is not a candidate', () => {
    const denseIds = Array.from({ length: 30 }, (_, i) => `d${i + 1}-${i + 1}`);
    const bm25Ids = Array.from({ length: 30 }, (_, i) => `b${i + 1}-${i + 1}`);
    const byId = new Map([...denseIds, ...bm25Ids].map(id => [id, { claimId: id, docId: id }]));
    const index: ClaimIndexLike = {
      dense: (_v, k) => hits(...denseIds).slice(0, k),
      bm25: (_t, k) => hits(...bm25Ids).slice(0, k),
      get: id => byId.get(id), similarity: () => 0,
    };
    const r = retrieveForNode(node, index, embed);
    expect(r).toHaveLength(20);
    expect(new Set(r.map(x => x.claimId))).toEqual(new Set([...denseIds.slice(0, 10), ...bm25Ids.slice(0, 10)]));
    expect(r.filter(x => x.denseRank !== null && x.bm25Rank === null)).toHaveLength(10);
    expect(r.filter(x => x.bm25Rank !== null && x.denseRank === null)).toHaveLength(10);
  });

  it('a claim in both lists is one candidate: the union is smaller than 20 when the lists overlap', () => {
    const shared = Array.from({ length: 10 }, (_, i) => `s${i + 1}-${i + 1}`);
    const byId = new Map(shared.map(id => [id, { claimId: id, docId: id }]));
    const index: ClaimIndexLike = { dense: (_v, k) => hits(...shared).slice(0, k), bm25: (_t, k) => hits(...shared).slice(0, k), get: id => byId.get(id), similarity: () => 0 };
    const r = retrieveForNode(node, index, embed);
    expect(r).toHaveLength(10);
    expect(r.every(x => x.denseRank !== null && x.bm25Rank !== null)).toBe(true);
  });

  it('returns the fused order with 1-based ranks after collapse', () => {
    const r = retrieveForNode(node, makeIndex(['a1', 'b1', 'c1'], ['b1', 'a1']), embed);
    expect(r.map(x => [x.claimId, x.rank])).toEqual([['a1', 1], ['b1', 2], ['c1', 3]]);
  });

  it('keeps only the top 20 after collapse', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `p${i}-${i}`); // a distinct document per claim: nothing collapses
    const r = retrieveForNode(node, makeIndex(ids, []), embed);
    expect(r).toHaveLength(20);
    expect(r[19].claimId).toBe('p19-19');
    expect(retrieveForNode(node, makeIndex(ids, []), embed, { topK: 5 })).toHaveLength(5);
  });

  it('drops the lower-ranked of two same-document claims at similarity 0.88 or more, and keeps one just below', () => {
    const idx = makeIndex(['a1', 'a2', 'a3'], [], { 'a1|a2': 0.88, 'a1|a3': 0.879 });
    expect(retrieveForNode(node, idx, embed).map(x => x.claimId)).toEqual(['a1', 'a3']);
  });

  it('never collapses claims of different documents, however similar', () => {
    const idx = makeIndex(['a1', 'b1'], [], { 'a1|b1': 0.99 });
    expect(retrieveForNode(node, idx, embed).map(x => x.claimId)).toEqual(['a1', 'b1']);
  });

  it('a duplicate is judged against the claims KEPT, so a dropped claim does not shield the next one', () => {
    // a2 duplicates a1 (dropped); a3 is similar to a2 only: it stays.
    const idx = makeIndex(['a1', 'a2', 'a3'], [], { 'a1|a2': 0.95, 'a2|a3': 0.95, 'a1|a3': 0.1 });
    expect(retrieveForNode(node, idx, embed).map(x => x.claimId)).toEqual(['a1', 'a3']);
  });

  it('collapse happens before the top-K cut: a duplicate does not use up a slot', () => {
    const idx = makeIndex(['a1', 'a2', 'b1'], [], { 'a1|a2': 1 });
    expect(retrieveForNode(node, idx, embed, { topK: 2 }).map(x => x.claimId)).toEqual(['a1', 'b1']);
  });

  it('an unknown similarity is not a duplicate, and a claim the index no longer has is skipped', () => {
    const idx = makeIndex(['a1', 'a2', 'gone1'], [], {}, ['gone1']);
    expect(retrieveForNode(node, idx, embed).map(x => x.claimId)).toEqual(['a1', 'a2']);
  });

  it('applies no filter on claim type or node kind: every fused claim is a candidate', () => {
    expect(retrieveForNode(node, makeIndex(['a1'], ['b1']), embed).map(x => x.claimId).sort()).toEqual(['a1', 'b1']);
  });

  it('returns nothing for an empty index', () => {
    expect(retrieveForNode(node, makeIndex([], []), embed)).toEqual([]);
  });
});
