// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1019 (for t/1018, TaxonomyServer p/245#37): an anonymous save drops AN-node `embedding` and
// `attribution_embedding`, so a page reloaded mid-debate resumes from nodes with none. Four engine readers use
// `node.embedding` on nodes from earlier turns (t/723#43). Each must not throw and must take its stated fallback.
// Every test runs the reader twice on the same data: with the embeddings (the embedding path) and without (the fallback).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getRelevantTaxonomyContext } from './debateEngine/taxonomyContext.js';
import * as taxonomyRelevance from './taxonomyRelevance.js';
import { reScoreSituationsForCruxesDetailed } from './taxonomyRelevance.js';
import { buildSignalRegistry } from './phaseTransitions.js';
import { runPropositionalGate } from './revoiceGate.js';
import type { DebateEngineInternals, DebateConfig } from './debateEngine/internals.js';
import type { PovNode, SituationNode, Category } from './taxonomyTypes.js';
import type { ArgumentNetworkNode, SignalContext, TrackedCrux } from './types.js';

vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));

// ── Helpers ───────────────────────────────────────────────

/** A unit vector with energy at the given dimensions (weights normalised). */
function sparse(weights: Record<number, number>, dim = 384): number[] {
  const v = new Array(dim).fill(0);
  for (const [i, w] of Object.entries(weights)) v[Number(i)] = w;
  const norm = Math.sqrt(v.reduce((s: number, x: number) => s + x * x, 0));
  return norm > 0 ? v.map((x: number) => x / norm) : v;
}

function anNode(id: string, turn: number, embedding?: number[]): ArgumentNetworkNode {
  return {
    id, text: `claim ${id}`, speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: [],
    turn_number: turn, computed_strength: 0.5, ...(embedding ? { embedding } : {}),
  } as ArgumentNetworkNode;
}

// ── 1. Hybrid AN + topic scoring (debateEngine/taxonomyContext.ts) ────────────────────────

describe('getRelevantTaxonomyContext: AN nodes without embeddings', () => {
  const povNodes: PovNode[] = ['001', '002', '003'].map(n => ({
    id: `acc-bel-${n}`, category: 'Beliefs', pov: 'accelerationist', title: `T${n}`, label: `Node ${n}`,
    description: `desc ${n}`, policy_implications: '', pov_tags: [],
    graph_attributes: { argumentative_function: 'premise', certainty: 'contested', framing: 'neutral', source_credibility: 'credible', novelty: 'standard', importance: 'secondary' },
  } as PovNode));

  function makeEngine(an: ArgumentNetworkNode[]): DebateEngineInternals {
    const embeddings: Record<string, { pov: string; vector: number[] }> = {};
    povNodes.forEach((n, i) => { embeddings[n.id] = { pov: 'accelerationist', vector: sparse({ [i]: 1 }) }; });
    return {
      config: { activePovers: ['accelerationist'], models: { accelerationist: 't', safetyist: 't', skeptic: 't' } } as unknown as DebateConfig,
      taxonomy: {
        accelerationist: { nodes: povNodes }, safetyist: { nodes: [] }, skeptic: { nodes: [] },
        situations: { nodes: [] }, policyRegistry: undefined, embeddings, edges: undefined, lineageCategories: undefined,
      },
      session: {
        id: 's', topic: { final: 'AI safety governance' }, transcript: [], context_summaries: [],
        argument_network: { nodes: an, edges: [] }, audience: 'researchers', diagnostics: undefined,
      },
      adapter: { computeQueryEmbedding: vi.fn().mockResolvedValue({ vector: sparse({ 0: 1 }) }) },
      _explorationBoosts: new Map(), _situationScoreAdjustments: undefined, warn: vi.fn(),
      _lastInjectionManifest: null, _lastRelevanceScores: null, _activatedSituations: [], _nodeLabelMap: null,
    } as unknown as DebateEngineInternals;
  }

  beforeEach(() => { vi.restoreAllMocks(); });

  it('with embeddings: scores taxonomy nodes against the AN claims (scoreNodesViaAN runs)', async () => {
    const via = vi.spyOn(taxonomyRelevance, 'scoreNodesViaAN');
    const engine = makeEngine([anNode('AN-1', 1, sparse({ 1: 1 })), anNode('AN-2', 1, sparse({ 2: 1 }))]);
    await getRelevantTaxonomyContext(engine, 'accelerationist', []);
    expect(via).toHaveBeenCalledTimes(1);
  });

  it('without embeddings: does not throw, takes the topic-only branch, never the lexical fallback', async () => {
    const via = vi.spyOn(taxonomyRelevance, 'scoreNodesViaAN');
    const topicOnly = vi.spyOn(taxonomyRelevance, 'scoreNodeRelevance');
    const lexical = vi.spyOn(taxonomyRelevance, 'scoreNodesLexical');
    const engine = makeEngine([anNode('AN-1', 1), anNode('AN-2', 1)]);

    const out = await getRelevantTaxonomyContext(engine, 'accelerationist', []);

    expect(typeof out).toBe('string');
    expect(via).not.toHaveBeenCalled(); // no claim vectors: the AN scorer is skipped
    expect(topicOnly).toHaveBeenCalledTimes(1); // topic-only scoring, as on a first turn
    expect(lexical).not.toHaveBeenCalled(); // and not the lexical fallback: the topic embedding is still available
    expect((engine.adapter as unknown as { computeQueryEmbedding: ReturnType<typeof vi.fn> }).computeQueryEmbedding).toHaveBeenCalledTimes(1);
    expect(engine.warn).not.toHaveBeenCalled();
  });
});

// ── 2. topic_coherence signal (phaseTransitions.ts) ───────────────────────────────────────

describe('topic_coherence signal: AN nodes without embeddings', () => {
  const signal = buildSignalRegistry().find(s => s.id === 'topic_coherence')!;

  function ctxWith(nodes: ArgumentNetworkNode[]): SignalContext {
    return {
      network: { nodes, edges: [], nodeCount: nodes.length },
      transcript: { currentRound: 5, roundsInPhase: 3, activePovsCount: 3, lastNRounds: () => [{ round: 4 }, { round: 5 }] },
      phase: { cruxNodes: [{ id: 'c1' }] },
    } as unknown as SignalContext;
  }

  it('is registered', () => { expect(signal).toBeDefined(); });

  it('with embeddings: measures drift from the crux centroid (here half the recent claims are off-topic: 0.5)', () => {
    const value = signal.compute(ctxWith([anNode('c1', 4, sparse({ 0: 1 })), anNode('n2', 5, sparse({ 1: 1 }))]));
    expect(value).toBeCloseTo(0.5, 5);
  });

  it('without embeddings: does not throw and returns 0 (no signal)', () => {
    expect(() => signal.compute(ctxWith([anNode('c1', 4), anNode('n2', 5)]))).not.toThrow();
    expect(signal.compute(ctxWith([anNode('c1', 4), anNode('n2', 5)]))).toBe(0);
  });

  it('mixed (a reload mid-run: older nodes stripped, newer ones intact): a recent claim without a vector is skipped, not an error', () => {
    // c1 (the crux, with a vector) and n3 (orthogonal, with a vector) count; n2 has none and is left out: (1 + 0) / 2 -> 0.5
    const nodes = [anNode('c1', 4, sparse({ 0: 1 })), anNode('n2', 4), anNode('n3', 5, sparse({ 1: 1 }))];
    expect(() => signal.compute(ctxWith(nodes))).not.toThrow();
    expect(signal.compute(ctxWith(nodes))).toBeCloseTo(0.5, 5);
  });

  it('with embeddings only on the recent claims but none on the crux node: returns 0', () => {
    expect(signal.compute(ctxWith([anNode('c1', 4), anNode('n2', 5, sparse({ 1: 1 }))]))).toBe(0);
  });
});

// ── 3. Revoice gate, dynamic AN anchors (revoiceGate.ts) ──────────────────────────────────

describe('runPropositionalGate: AN nodes without embeddings', () => {
  const taxonomyEmbeddings = Object.fromEntries([0, 1, 2, 3, 4, 5].map(i => [`t-${i + 1}`, { vector: sparse({ [i]: 1 }) }]));
  const originalEmbedding = sparse({ 0: 1, 1: 0.5, 2: 0.3 });
  const revoicedEmbedding = sparse({ 3: 1, 4: 0.5, 5: 0.3 }); // top-3 taxonomy nodes do not overlap: the dynamic check is consulted

  function gate(nodes: ArgumentNetworkNode[]) {
    return runPropositionalGate({
      originalText: 'novel concept', revoicedText: 'novel concept restated',
      originalEmbedding, revoicedEmbedding, taxonomyEmbeddings, anNodes: nodes, currentRound: 3,
    });
  }
  const shared = sparse({ 10: 1 });
  const nodes = (withEmbedding: boolean) => [
    { ...anNode('an-1', 2, withEmbedding ? shared : undefined), taxonomy_refs: ['ref-a', 'ref-b'] },
    { ...anNode('an-2', 3, withEmbedding ? shared : undefined), taxonomy_refs: ['ref-a'] },
  ] as ArgumentNetworkNode[];

  it('with embeddings: the dynamic AN anchors are used', () => {
    expect(gate(nodes(true)).anchor_source).toBe('dynamic_an');
  });

  // Note: checkDynamicANAnchors is private and has three redundant guards on a node with no vector (its embedding filter, its
  // null return, and getTop3NodeIds skipping an entry with no vector). Removing any one, or the first two together, is not
  // observable here; only removing all three is (Quality, p/132#124). This pins the observable contract, whichever guard does the work.
  it('without embeddings: does not throw; checkDynamicANAnchors returns null, so the taxonomy result stands (no anchor source, downgraded to check)', () => {
    expect(() => gate(nodes(false))).not.toThrow();
    const r = gate(nodes(false));
    expect(r.anchor_source).toBeNull();
    expect(r.taxonomy_overlap.overlap_count).toBe(0);
    expect(r.passed).toBe(false);
    expect(r.downgraded_to_check).toBe(true);
  });
});

// ── 4. Situation re-scoring from crux claims (taxonomyRelevance.ts) ───────────────────────

describe('reScoreSituationsForCruxesDetailed: crux claims without embeddings', () => {
  const sit = {
    id: 'sit-001', label: 'sit-001', description: 'test',
    interpretations: { accelerationist: 'a', safetyist: 's', skeptic: 'k' }, linked_nodes: [], conflict_ids: [],
  } as unknown as SituationNode;
  const crux = { attacking_claim_ids: ['AN-1'] } as unknown as TrackedCrux;

  function rescore(an: ArgumentNetworkNode[]) {
    return reScoreSituationsForCruxesDetailed({
      situationNodes: [sit], cruxes: [crux], anNodes: an,
      nodeEmbeddings: { 'sit-001': { pov: 'situations', vector: sparse({ 0: 1 }) } },
      injectedSitIds: new Set(), referencedSitIds: new Set(), nodeCategoryLookup: new Map<string, Category>(),
    });
  }

  it('with embeddings: crux relevance is the best similarity (1.0 here) and lifts the adjustment', () => {
    expect(rescore([anNode('AN-1', 2, sparse({ 0: 1 }))]).components.get('sit-001')!.relevance).toBeCloseTo(1, 5);
  });

  it('without embeddings: does not throw; the crux relevance component is 0 and nothing else changes', () => {
    const withEmb = rescore([anNode('AN-1', 2, sparse({ 0: 1 }))]);
    expect(() => rescore([anNode('AN-1', 2)])).not.toThrow();
    const without = rescore([anNode('AN-1', 2)]);

    expect(without.components.get('sit-001')!.relevance).toBe(0);
    // The only difference is the crux-alignment term: relevance x (0.7 + 0.3 x default divergence 0.3) x 0.25
    const diff = (withEmb.adjustments.get('sit-001') ?? 0) - (without.adjustments.get('sit-001') ?? 0);
    expect(diff).toBeCloseTo(1 * (0.7 + 0.3 * 0.3) * 0.25, 5);
  });
});
