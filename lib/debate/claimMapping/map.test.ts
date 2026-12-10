// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { createMemoryRelationCache, nodeHash, claimIdentity, relationKey } from './cache.js';
import { framingOf, servedLine, toServed } from './serve.js';
import { mapNode, type MapDeps, type MappableClaim } from './map.js';
import { RELATION_PROMPT_HASH, type RelationNode } from './relation.js';
import { createMemoryJudgeCache } from '../../extraction/claimJudge.js';

const node: RelationNode = { id: 'saf-beliefs-296', label: 'Inequality erodes democracy', definition: 'Concentrated wealth weakens institutions.' };

function claim(id: string, over: Partial<MappableClaim> = {}): MappableClaim {
  return { claimId: id, docId: `doc-${id}`, claimHash: `h-${id}`, proposition: `Claim ${id}.`, evidence: [{ segmentId: `s-${id}`, textSha256: `t-${id}` }], attribution: 'document', status: 'accepted', ...over };
}

/** An index over the given claims: dense and bm25 both return them in order; no two are near-duplicates. */
function makeIndex(claims: MappableClaim[]): MapDeps['index'] {
  const byId = new Map(claims.map(c => [c.claimId, c]));
  const hits = () => claims.map((c, i) => ({ claimId: c.claimId, score: 1 - i / 100 }));
  return { dense: () => hits(), bm25: () => hits(), get: id => byId.get(id), similarity: () => 0 };
}

const evidenceFor = vi.fn(async (c: MappableClaim) => [{ id: c.evidence[0].segmentId, text: `Quote of ${c.claimId}.` }, { id: 'ref', text: 'Who is meant.', referent: true }]);

/** A relation call that answers by claim text: {id: relation}. */
function relationCall(byId: Record<string, 'direct_support' | 'direct_opposition' | 'indirect'>) {
  return vi.fn(async (req: { user: string }) => {
    const lines = req.user.split('\n').filter(l => /^\d+\. /.test(l));
    const relations = lines.flatMap(l => {
      const m = /^(\d+)\. Claim (\w+)\./.exec(l);
      return m && byId[m[2]] ? [{ n: Number(m[1]), relation: byId[m[2]], why: 'because' }] : [];
    });
    return JSON.stringify({ relations });
  });
}

function deps(claims: MappableClaim[], call: ReturnType<typeof relationCall>, over: Partial<MapDeps> = {}): MapDeps {
  return { index: makeIndex(claims), embedNode: async () => [0.1, 0.2], evidenceFor, relation: { model: 'm-rel', call: call as never, warn: vi.fn() }, relationCache: createMemoryRelationCache(), ...over };
}

describe('cache keys', () => {
  const parts = { claim: 'c', nodeId: 'n', nodeHash: 'h', model: 'm', promptHash: 'p' };
  it('every part of the key changes it', () => {
    const base = relationKey(parts);
    for (const k of Object.keys(parts) as (keyof typeof parts)[]) expect(relationKey({ ...parts, [k]: 'x' })).not.toBe(base);
  });
  it('the node hash covers label, definition, includes and excludes, and not the id', () => {
    const h = nodeHash(node);
    expect(nodeHash({ ...node, label: 'x' })).not.toBe(h);
    expect(nodeHash({ ...node, definition: 'x' })).not.toBe(h);
    expect(nodeHash({ ...node, includes: 'x' })).not.toBe(h);
    expect(nodeHash({ ...node, excludes: ['x'] })).not.toBe(h);
    expect(nodeHash({ ...node, id: 'other' })).toBe(h);
  });
  it('the claim identity covers the claim hash and the evidence hashes in order', () => {
    const i = claimIdentity('h', ['a', 'b']);
    expect(claimIdentity('h2', ['a', 'b'])).not.toBe(i);
    expect(claimIdentity('h', ['a', 'c'])).not.toBe(i);
    expect(claimIdentity('h', ['b', 'a'])).not.toBe(i);
  });
});

describe('serving rules (D-64 and whose stance)', () => {
  it('document and reported_endorsed are the document position; any other attribution is reported, including an unknown one', () => {
    expect(framingOf('document')).toBe('document');
    expect(framingOf('reported_endorsed')).toBe('document');
    expect(framingOf('reported_neutral')).toBe('reported');
    expect(framingOf('reported_disputed')).toBe('reported');
    expect(framingOf('something_new')).toBe('reported');
  });
  it('a reported claim is introduced as a report; a document claim is the text', () => {
    expect(servedLine('X holds Y.', 'document')).toBe('X holds Y.');
    expect(servedLine('Critics argue Y.', 'reported')).toBe('The document reports: Critics argue Y.');
  });
  it('toServed shows the relation as mentions, keeps the quotes and leaves referent context out', () => {
    const s = toServed(claim('a'), 'Text.', [{ id: 's1', text: 'Quote.' }, { id: 'r', text: 'Referent.', referent: true }]);
    expect(s).toMatchObject({ claimId: 'a', docId: 'doc-a', relation: 'mentions', framing: 'document', quotes: ['Quote.'], line: 'Text.' });
  });
});

describe('mapNode', () => {
  it('serves accepted claims with a direct relation, as mentions with their quotes, in retrieval order; indirect is stored, not served', async () => {
    const cs = [claim('a'), claim('b'), claim('c'), claim('d')];
    const call = relationCall({ a: 'direct_support', c: 'direct_opposition', d: 'indirect' });
    const m = await mapNode(node, deps(cs, call));
    expect(m.served.map(s => [s.claimId, s.relation, s.quotes])).toEqual([['a', 'mentions', ['Quote of a.']], ['c', 'mentions', ['Quote of c.']]]);
    expect(m.links.map(l => [l.claimId, l.relation, l.faithfulness])).toEqual([['a', 'direct_support', 'accepted'], ['c', 'direct_opposition', 'accepted'], ['d', 'indirect', 'not_judged']]);
    expect(m.nodeId).toBe('saf-beliefs-296');
    expect(m.stats).toMatchObject({ candidates: 4, relationCalls: 1, relationClaimsJudged: 4, relationCacheHits: 0 });
  });

  it('counts a relation re-call in stats.relationRecalls', async () => {
    const cs = [claim('a')];
    const good = relationCall({ a: 'direct_support' });
    let n = 0;
    const call = vi.fn(async (req: never) => (n++ === 0 ? 'not json' : good(req)));
    const m = await mapNode(node, deps(cs, call as never));
    expect(call).toHaveBeenCalledTimes(2);
    expect(m.stats).toMatchObject({ relationCalls: 1, relationRecalls: 1 });
  });

  it('a second run is served from the cache: no relation call at all', async () => {
    const cs = [claim('a'), claim('b')];
    const call = relationCall({ a: 'direct_support' });
    const d = deps(cs, call);
    await mapNode(node, d);
    const again = await mapNode(node, d);
    expect(call).toHaveBeenCalledTimes(1);
    expect(again.stats).toMatchObject({ relationCalls: 0, relationCacheHits: 2, relationClaimsJudged: 0 });
    expect(again.served.map(s => s.claimId)).toEqual(['a']);
  });

  it('only the claims without a cached relation are sent: a new claim triggers one call with that claim alone', async () => {
    const call = relationCall({ a: 'direct_support', b: 'direct_support' });
    const cache = createMemoryRelationCache();
    await mapNode(node, deps([claim('a')], call, { relationCache: cache }));
    await mapNode(node, deps([claim('a'), claim('b')], call, { relationCache: cache }));
    expect(call).toHaveBeenCalledTimes(2);
    const second = (call.mock.calls[1][0] as { user: string }).user;
    expect(second).toContain('Claim b.');
    expect(second).not.toContain('Claim a.');
  });

  it('a changed node text, another model or another prompt hash misses the cache', async () => {
    const cs = [claim('a')];
    const call = relationCall({ a: 'direct_support' });
    const cache = createMemoryRelationCache();
    await mapNode(node, deps(cs, call, { relationCache: cache }));
    await mapNode({ ...node, definition: 'Changed.' }, deps(cs, call, { relationCache: cache }));
    await mapNode(node, deps(cs, call, { relationCache: cache, relation: { model: 'm-other', call: call as never } }));
    expect(call).toHaveBeenCalledTimes(3);
    const keys = cache.size();
    expect(keys).toBe(3);
    expect(RELATION_PROMPT_HASH).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a claim whose cited evidence changed (another evidence hash) misses the cache', async () => {
    const call = relationCall({ a: 'direct_support' });
    const cache = createMemoryRelationCache();
    await mapNode(node, deps([claim('a')], call, { relationCache: cache }));
    await mapNode(node, deps([claim('a', { evidence: [{ segmentId: 's-a', textSha256: 'changed' }] })], call, { relationCache: cache }));
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('a reported claim is served as a report; a reported_endorsed one as the document position', async () => {
    const cs = [claim('a', { attribution: 'reported_neutral' }), claim('b', { attribution: 'reported_endorsed' })];
    const m = await mapNode(node, deps(cs, relationCall({ a: 'direct_support', b: 'direct_support' })));
    expect(m.served.map(s => [s.claimId, s.framing, s.line])).toEqual([['a', 'reported', 'The document reports: Claim a.'], ['b', 'document', 'Claim b.']]);
  });

  it('no candidates, or nothing related, gives an empty mapping and (with no candidates) no call', async () => {
    const none = relationCall({});
    expect((await mapNode(node, deps([], none))).served).toEqual([]);
    expect(none).not.toHaveBeenCalled();
    const unrelated = await mapNode(node, deps([claim('a')], relationCall({})));
    expect(unrelated.links).toEqual([]);
    expect(unrelated.served).toEqual([]);
  });

  it('the node id in the result is the caller\'s, whatever the model echoes', async () => {
    const call = vi.fn(async () => JSON.stringify({ node_id: 'acc-beliefs-001', relations: [{ n: 1, relation: 'direct_support', why: 'x', node_id: 'acc-beliefs-001' }] }));
    const m = await mapNode(node, deps([claim('a')], call as never));
    expect(m.nodeId).toBe('saf-beliefs-296');
    expect(JSON.stringify(m)).not.toContain('acc-beliefs-001');
  });

  it('counts where the judge\'s picks sat: by rank bucket (related and direct) and by which ranker found the direct ones', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `x${i + 1}`);
    const cs = ids.map(id => claim(id));
    const byId = new Map(cs.map(c => [c.claimId, c]));
    // dense returns every claim in order; bm25 returns only x2 and x12 first: x2 and x12 are in both lists, the rest dense only
    const index: MapDeps['index'] = {
      dense: () => ids.map((id, i) => ({ claimId: id, score: 1 - i / 100 })),
      bm25: () => [{ claimId: 'x2', score: 2 }, { claimId: 'x12', score: 1 }],
      get: id => byId.get(id), similarity: () => 0,
    };
    // Fused order (RRF k 60): x2 (dense 1 + bm25 1), x12 (dense 12 + bm25 2), then x1, x3, x4, x5, x6, x7, x8, x9, x10, x11.
    // So x2 is rank 1, x12 rank 2, x7 rank 8, x9 rank 10.
    const call = relationCall({ x2: 'direct_support', x7: 'direct_opposition', x12: 'indirect', x9: 'indirect' });
    const m = await mapNode(node, deps(cs, call, { index }));
    expect(m.stats.relatedByRank).toEqual({ '1-5': 2, '6-10': 2, '11+': 0 }); // x2, x12 | x7, x9
    expect(m.stats.directByRank).toEqual({ '1-5': 1, '6-10': 1, '11+': 0 }); // x2 | x7 (indirect picks are related, not direct)
    expect(m.stats.directBySource).toEqual({ both: 1, dense_only: 1, bm25_only: 0 }); // x2 in both lists, x7 in the dense list only
  });

  it('a pick at rank 11 or later counts in the 11+ bucket', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `x${i + 1}`);
    const cs = ids.map(id => claim(id));
    const m = await mapNode(node, deps(cs, relationCall({ x11: 'direct_support' }), { retrieve: { perListK: 12 } }));
    expect(m.stats.directByRank).toEqual({ '1-5': 0, '6-10': 0, '11+': 1 });
    expect(m.stats.directBySource).toEqual({ both: 1, dense_only: 0, bm25_only: 0 });
  });

  it('reports the candidates and the judge\'s keepers by ranker: dense only, BM25 only, both (TL p/32#498)', async () => {
    const cs = ['a', 'b', 'c', 'd', 'e'].map(id => claim(id));
    const byId = new Map(cs.map(c => [c.claimId, c]));
    const index: MapDeps['index'] = {
      dense: () => [{ claimId: 'a', score: 3 }, { claimId: 'b', score: 2 }, { claimId: 'c', score: 1 }],
      bm25: () => [{ claimId: 'c', score: 3 }, { claimId: 'd', score: 2 }, { claimId: 'e', score: 1 }],
      get: id => byId.get(id), similarity: () => 0,
    };
    // a, b: dense only; c: both; d, e: BM25 only. The judge keeps a (direct), c (indirect) and e (direct).
    const m = await mapNode(node, deps(cs, relationCall({ a: 'direct_support', c: 'indirect', e: 'direct_opposition' }), { index }));
    expect(m.stats.candidatesBySource).toEqual({ both: 1, dense_only: 2, bm25_only: 2 });
    expect(m.stats.relatedBySource).toEqual({ both: 1, dense_only: 1, bm25_only: 1 });
    expect(m.stats.directBySource).toEqual({ both: 0, dense_only: 1, bm25_only: 1 });
  });

  it('with a partial cache only the uncached claims count as judged', async () => {
    const call = relationCall({ a: 'direct_support', b: 'direct_support', c: 'direct_support' });
    const cache = createMemoryRelationCache();
    await mapNode(node, deps([claim('a')], call, { relationCache: cache }));
    const m = await mapNode(node, deps([claim('a'), claim('b'), claim('c')], call, { relationCache: cache }));
    expect(m.stats).toMatchObject({ candidates: 3, relationCacheHits: 1, relationClaimsJudged: 2, relationCalls: 1 });
  });

  it('a claim with two evidence quotes serves both, in order, and leaves the referent context out', async () => {
    const two = vi.fn(async (c: MappableClaim) => [{ id: 's1', text: 'First quote.' }, { id: 'ref', text: 'Who.', referent: true }, { id: 's2', text: 'Second quote.' }]);
    const m = await mapNode(node, deps([claim('a')], relationCall({ a: 'direct_support' }), { evidenceFor: two as never }));
    expect(m.served[0].quotes).toEqual(['First quote.', 'Second quote.']);
  });
});

describe('mapNode, step 6 for unjudged claims', () => {
  const verdictCall = (verdicts: Record<number, string>) => vi.fn(async () => JSON.stringify({ verdicts: Object.entries(verdicts).map(([n, v]) => (v === 'accept' ? { n: Number(n), v: 'accept' } : { n: Number(n), v: 'fail', label: v, reason: 'because' })) }));
  const judgeDeps = (call: ReturnType<typeof verdictCall>, repair?: (c: unknown) => Promise<unknown>) => ({ model: 'm-judge', call: call as never, cache: createMemoryJudgeCache(), repair: (repair ?? (async () => 'drop')) as never });

  it('judges only the direct claims that are still unjudged; accepted ones in the index need no call', async () => {
    const cs = [claim('a'), claim('b', { status: 'unjudged' }), claim('c', { status: 'unjudged' })];
    const jc = verdictCall({ 1: 'accept' });
    const m = await mapNode(node, deps(cs, relationCall({ a: 'direct_support', b: 'direct_support' }), { judge: judgeDeps(jc) }));
    expect(jc).toHaveBeenCalledTimes(1); // only b: c is unrelated, a is already accepted
    expect(m.stats.faithfulnessJudged).toBe(1);
    expect(m.served.map(s => s.claimId)).toEqual(['a', 'b']);
    expect(m.links.find(l => l.claimId === 'b')?.faithfulness).toBe('accepted');
  });

  it('a claim the judge rejects is stored with its relation and is not served', async () => {
    const cs = [claim('b', { status: 'unjudged' })];
    const m = await mapNode(node, deps(cs, relationCall({ b: 'direct_support' }), { judge: judgeDeps(verdictCall({ 1: 'unsupported' })) }));
    expect(m.served).toEqual([]);
    expect(m.links).toEqual([expect.objectContaining({ claimId: 'b', relation: 'direct_support', faithfulness: 'rejected' })]);
  });

  it('an unjudged direct claim is not served when no judge is wired (stored as not_judged)', async () => {
    const m = await mapNode(node, deps([claim('b', { status: 'unjudged' })], relationCall({ b: 'direct_support' })));
    expect(m.served).toEqual([]);
    expect(m.links[0].faithfulness).toBe('not_judged');
  });

  it('a judge error is not a rejection and is not served', async () => {
    const jc = vi.fn(async () => 'garbage');
    const m = await mapNode(node, deps([claim('b', { status: 'unjudged' })], relationCall({ b: 'direct_support' }), { judge: judgeDeps(jc as never) }));
    expect(m.served).toEqual([]);
    expect(m.links[0].faithfulness).toBe('error');
  });

  it('a repaired claim is served with its repaired text after its relation is judged once more', async () => {
    const cs = [claim('b', { status: 'unjudged' })];
    const rel = vi.fn(async (req: { user: string }) => JSON.stringify({ relations: [{ n: 1, relation: req.user.includes('Repaired text.') ? 'direct_opposition' : 'direct_support', why: 'x' }] }));
    const jc = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'strength_changed', reason: 'too strong' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }));
    const repair = async (c: { evidence: unknown[]; windowId: string }) => ({ proposition: 'Repaired text.', evidence: c.evidence, windowId: c.windowId });
    const m = await mapNode(node, deps(cs, rel as never, { judge: judgeDeps(jc as never, repair as never) }));
    expect(rel).toHaveBeenCalledTimes(2); // the original, then the repaired text once
    expect(m.stats.repairReJudged).toBe(1);
    expect(m.served).toEqual([expect.objectContaining({ claimId: 'b', text: 'Repaired text.' })]);
    expect(m.links[0]).toMatchObject({ relation: 'direct_opposition', faithfulness: 'accepted_after_repair' });
  });

  it('a re-call on the repaired text\'s relation is counted in relationRecalls (the repair path counts too)', async () => {
    const cs = [claim('b', { status: 'unjudged' })];
    let repairedCalls = 0;
    const rel = vi.fn(async (req: { user: string }) => {
      if (req.user.includes('Repaired text.') && repairedCalls++ === 0) return 'not json';
      return JSON.stringify({ relations: [{ n: 1, relation: 'direct_opposition', why: 'x' }] });
    });
    const jc = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'strength_changed', reason: 'too strong' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }));
    const repair = async (c: { evidence: unknown[]; windowId: string }) => ({ proposition: 'Repaired text.', evidence: c.evidence, windowId: c.windowId });
    const m = await mapNode(node, deps(cs, rel as never, { judge: judgeDeps(jc as never, repair as never) }));
    expect(rel).toHaveBeenCalledTimes(3); // the original, the repaired text (unusable), the repaired text again
    expect(m.stats.relationRecalls).toBe(1);
  });

  it('the relation of the repaired text is cached: a second map of the node calls neither the judge nor the relation model again', async () => {
    const cs = [claim('b', { status: 'unjudged' })];
    const rel = vi.fn(async (req: { user: string }) => JSON.stringify({ relations: [{ n: 1, relation: req.user.includes('Repaired text.') ? 'direct_opposition' : 'direct_support', why: 'x' }] }));
    const jc = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'strength_changed', reason: 'too strong' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }));
    const repair = vi.fn(async (c: { evidence: unknown[]; windowId: string }) => ({ proposition: 'Repaired text.', evidence: c.evidence, windowId: c.windowId }));
    const d = deps(cs, rel as never, { judge: judgeDeps(jc as never, repair as never) });
    const first = await mapNode(node, d);
    const second = await mapNode(node, d);
    expect(rel).toHaveBeenCalledTimes(2); // the original once, the repaired text once: nothing on the second map
    expect(jc).toHaveBeenCalledTimes(2); // the judge's own cache answers the second map
    expect(repair).toHaveBeenCalledTimes(1);
    expect(second.served).toEqual(first.served);
    expect(second.stats.repairReJudged).toBe(0);
  });

  it('the repair memo is per claim AND per label: two claims with the same label each get their own repair, and one claim with a second label is repaired again', async () => {
    const repairOf = (c: { proposition: string; evidence: unknown[]; windowId: string }) => ({ proposition: `Repaired ${c.proposition}`, evidence: c.evidence, windowId: c.windowId });
    // (a) two different claims, the same label, one batch
    const two = [claim('b', { status: 'unjudged', docId: 'doc-x' }), claim('c', { status: 'unjudged', docId: 'doc-x' })]; // one document: one judge batch
    const rel = relationCall({ b: 'direct_support', c: 'direct_support' });
    const failBoth = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'strength_changed', reason: 'r' }, { n: 2, v: 'fail', label: 'strength_changed', reason: 'r' }] }))
      .mockResolvedValue(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }, { n: 2, v: 'accept' }] }));
    const repairA = vi.fn(async (c: { proposition: string; evidence: unknown[]; windowId: string }) => repairOf(c));
    const rep = vi.fn(async (req: { user: string }) => JSON.stringify({ relations: [{ n: 1, relation: 'direct_support', why: 'x' }, { n: 2, relation: 'direct_support', why: 'x' }].filter(r => req.user.includes(`${r.n}. `)) }));
    const m = await mapNode(node, deps(two, rel, { judge: judgeDeps(failBoth as never, repairA as never), relation: { model: 'm-rel', call: ((req: { user: string }) => (req.user.includes('Repaired') ? rep(req) : rel(req))) as never } }));
    expect(repairA).toHaveBeenCalledTimes(2);
    expect(m.served.map(s => s.text).sort()).toEqual(['Repaired Claim b.', 'Repaired Claim c.']); // each its own repair, not the first one's

    // (b) the same claim, two different labels on two maps (no verdict cache), repaired once per label
    const one = [claim('b', { status: 'unjudged' })];
    const jc = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'strength_changed', reason: 'r' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'missing_qualification', reason: 'r' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }));
    const repairB = vi.fn(async (c: { proposition: string; evidence: unknown[]; windowId: string }, label: string) => repairOf({ ...c, proposition: `${c.proposition} [${label}]` }));
    const d = deps(one, relationCall({ b: 'direct_support' }), { judge: { ...judgeDeps(jc as never, repairB as never), cache: undefined } });
    await mapNode(node, d);
    await mapNode(node, d);
    expect(repairB).toHaveBeenCalledTimes(2);
    expect(repairB.mock.calls.map(c => c[1])).toEqual(['strength_changed', 'missing_qualification']);
  });

  it('a repair call that failed is not remembered: the next map asks again', async () => {
    const cs = [claim('b', { status: 'unjudged' })];
    const rel = vi.fn(async () => JSON.stringify({ relations: [{ n: 1, relation: 'direct_support', why: 'x' }] }));
    const jc = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'strength_changed', reason: 'r' }] }))
      .mockResolvedValue(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }));
    const repair = vi.fn()
      .mockRejectedValueOnce(new Error('503'))
      .mockImplementation(async (c: { evidence: unknown[]; windowId: string }) => ({ proposition: 'Repaired text.', evidence: c.evidence, windowId: c.windowId }));
    const d = deps(cs, rel as never, { judge: judgeDeps(jc as never, repair as never) });
    const first = await mapNode(node, d);
    expect(first.links[0].faithfulness).toBe('error');
    const second = await mapNode(node, d);
    expect(repair).toHaveBeenCalledTimes(2);
    expect(second.served.map(s => s.text)).toEqual(['Repaired text.']);
  });

  it('a repaired claim whose relation comes out indirect or unrelated is not served and, if unrelated, not listed', async () => {
    const cs = [claim('b', { status: 'unjudged' })];
    const rel = vi.fn(async (req: { user: string }) => JSON.stringify({ relations: req.user.includes('Repaired text.') ? [] : [{ n: 1, relation: 'direct_support', why: 'x' }] }));
    const jc = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'fail', label: 'missing_qualification', reason: 'r' }] }))
      .mockResolvedValueOnce(JSON.stringify({ verdicts: [{ n: 1, v: 'accept' }] }));
    const repair = async (c: { evidence: unknown[]; windowId: string }) => ({ proposition: 'Repaired text.', evidence: c.evidence, windowId: c.windowId });
    const m = await mapNode(node, deps(cs, rel as never, { judge: judgeDeps(jc as never, repair as never) }));
    expect(m.served).toEqual([]);
    expect(m.links).toEqual([]);
  });
});
