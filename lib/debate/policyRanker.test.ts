// t/2895 (TL t/2895#36): the engine's deps (a vector map) and the desktop's (embed by id) give the same ordered list, flag on and off.
import { describe, expect, it, vi } from 'vitest';
import { buildPolicyRanker, policyVectorsById, type PolicyRankerDeps } from './policyRanker.js';
import { policySectionLines } from './policySelect.js';

const flag = { value: 1 };
vi.mock('./phaseTransitions.js', () => ({ loadProvisionalWeights: () => ({ network: { policy_rank_embedding_enabled: flag.value } }) }));

const registry = [
  { id: 'pol-a', action: 'Retraining programmes for displaced workers' },
  { id: 'pol-b', action: 'Licensing regime for frontier developers' },
  { id: 'pol-c', action: 'Taxation of AI profits' },
];
const stored: Record<string, number[]> = { 'pol-a': [0, 1], 'pol-b': [1, 0], 'pol-c': [0.7, 0.7] };
const embedQuery = async () => [1, 0];
const engine: PolicyRankerDeps = { embedQuery, vectors: async () => Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, { vector: v }])) };
const desktop: PolicyRankerDeps = { embedQuery, vectors: () => policyVectorsById(registry, async (_texts, ids) => ids.map(id => stored[id])) };

const section = async (query: string, deps: PolicyRankerDeps) =>
  policySectionLines(registry, { policyQuery: query, policyRanker: await buildPolicyRanker(query, deps) });

describe('buildPolicyRanker', () => {
  it('flag on: both paths give the same list, ordered by cosine', async () => {
    flag.value = 1;
    const a = await section('licensing on', engine);
    expect(await section('licensing on', desktop)).toEqual(a);
    expect(a.filter(l => l.includes('[pol-')).map(l => l.match(/pol-./)?.[0])).toEqual(['pol-b', 'pol-c', 'pol-a']);
  });
  it('flag off: no ranker, and both paths give the word-overlap list', async () => {
    flag.value = 0;
    expect(await buildPolicyRanker('licensing off', engine)).toBeUndefined();
    expect(await section('licensing off', desktop)).toEqual(await section('licensing off', engine));
  });
  it('vectors that cannot be read mean word overlap, not a failed turn', async () => {
    flag.value = 1;
    expect(await buildPolicyRanker('x', { embedQuery, vectors: async () => { throw new Error('no worker'); } })).toBeUndefined();
  });
  it('a failed topic embedding ranks by word overlap', async () => {
    flag.value = 1;
    const failing: PolicyRankerDeps = { ...engine, embedQuery: async () => { throw new Error('offline'); } };
    flag.value = 1;
    const on = await section('licensing regime', failing);
    flag.value = 0;
    expect(on).toEqual(await section('licensing regime', engine));
  });
});
