// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1018 (TaxonomyServer p/74#80): the server drops AN-node `embedding` and `attribution_embedding` from anonymous
// saves, so a debate reloaded mid-run has argument_network nodes without them. The renderer's copy of the
// relevant-nodes request (getRelevantTaxonomyContext) must send an empty anClaimEmbeddings and still finish the call.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const fetchRelevantNodes = vi.fn();
vi.mock('@bridge', () => ({
  api: {
    fetchRelevantNodes: (...a: unknown[]) => fetchRelevantNodes(...a),
    computeEmbeddings: vi.fn(), computeQueryEmbedding: vi.fn(), loadSyntheticEmbeddings: vi.fn(async () => null),
  },
}));
vi.mock('../../../data/lineageCategories', () => ({
  isLineageDataLoaded: () => false, getLineageMapping: () => ({}), getL2Categories: () => [],
}));
vi.mock('./getGreatestHits', () => ({ getGreatestHits: vi.fn(async () => []) }));

const POV_NODES = Array.from({ length: 3 }, (_, i) => ({ id: `acc-beliefs-${i}`, category: 'Beliefs', label: `L${i}`, description: `D${i}` }));
const taxState = {
  accelerationist: { nodes: POV_NODES }, safetyist: { nodes: [] }, skeptic: { nodes: [] },
  situations: { nodes: [{ id: 'cc-0', label: 'S0', description: 'sd0' }] }, policyRegistry: [],
};
vi.mock('../../useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => taxState } }));

type AnNode = { id: string; text: string; computed_strength: number; embedding?: number[]; attribution_embedding?: number[] };
const debateState = {
  activeDebate: {
    id: 'd1', source_type: 'topic',
    argument_network: { nodes: [] as AnNode[] },
    topic: { critique: { lineage_frame: undefined } }, exclude_greatest_hits: false,
  },
  debateWarnings: [] as string[],
};
vi.mock('../store', () => ({
  useDebateStore: { getState: () => debateState, setState: (p: Partial<typeof debateState>) => { Object.assign(debateState, p); } },
}));

import { getRelevantTaxonomyContext } from '../shared/taxonomyContext';

const RESULT = {
  povNodes: [{ nodeId: 'acc-beliefs-0', score: 0.9 }], situationNodes: [{ nodeId: 'cc-0', score: 0.8 }],
  policyRegistry: [], nodeSourceMap: {}, injectionManifest: {}, anchoring: [],
};

describe('getRelevantTaxonomyContext with argument-network nodes that lost their embeddings (t/1018)', () => {
  beforeEach(() => { fetchRelevantNodes.mockReset(); fetchRelevantNodes.mockResolvedValue(RESULT); });

  it('sends an empty anClaimEmbeddings and completes without throwing', async () => {
    debateState.activeDebate.argument_network.nodes = [
      { id: 'AN-1', text: 'claim one', computed_strength: 0.5 },
      { id: 'AN-2', text: 'claim two', computed_strength: 0.4, embedding: [] },
    ];
    const ctx = await getRelevantTaxonomyContext('accelerationist', 'topic', 'transcript');
    const sent = fetchRelevantNodes.mock.calls[0][0] as { session: { anClaimEmbeddings: unknown[] } };
    expect(sent.session.anClaimEmbeddings).toEqual([]);
    expect(ctx.povNodes.map(n => n.id)).toEqual(['acc-beliefs-0']);
  });

  it('still sends the nodes that DO have an embedding, and drops only the ones without', async () => {
    debateState.activeDebate.argument_network.nodes = [
      { id: 'AN-1', text: 'no vector', computed_strength: 0.5 },
      { id: 'AN-2', text: 'has vector', computed_strength: 0.4, embedding: [0.1, 0.2] },
    ];
    await getRelevantTaxonomyContext('accelerationist', 'topic', 'transcript');
    const sent = fetchRelevantNodes.mock.calls[0][0] as { session: { anClaimEmbeddings: Array<{ id: string }> } };
    expect(sent.session.anClaimEmbeddings.map(c => c.id)).toEqual(['AN-2']);
  });
});
