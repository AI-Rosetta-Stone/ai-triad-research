// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2892 wiring (Quality, #8284): getRelevantTaxonomyContext hands the debate topic (and a URL debate's title and
// description) to the policy ranking, so the policy section is chosen by topic and not by registry order.
// The engine fakes are copied from taxonomyContext.seatTags.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getRelevantTaxonomyContext } from './taxonomyContext.js';
import * as taxonomyRelevance from '../taxonomyRelevance.js';
import type { DebateEngineInternals, DebateConfig } from './internals.js';
import type { PovNode } from '../taxonomyTypes.js';
import { TAG_BOOST_INCREMENT } from '../debateConfig.js';

vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));

// ── Minimal fakes ─────────────────────────────────────────

const TAG = 'frontier';
const POLICIES = [
  { id: 'pol-001', action: 'Retraining programmes for displaced workers' },
  { id: 'pol-002', action: 'Taxation of AI profits to fund transition' },
  { id: 'pol-003', action: 'Mandatory evaluations for dangerous capabilities' },
  { id: 'pol-004', action: 'Copyright reform for training data' },
];

function makeNode(id: string, tags: string[] = [], label = `Node ${id}`): PovNode {
  return {
    id, category: 'Beliefs', pov: 'accelerationist',
    title: label, label, description: `desc ${id}`, policy_implications: '',
    pov_tags: tags,
    graph_attributes: {
      argumentative_function: 'premise', certainty: 'contested',
      framing: 'neutral', source_credibility: 'credible',
      novelty: 'standard', importance: 'secondary',
    },
  };
}

// 3 tagged + 5 untagged nodes
const TAGGED_NODES = [
  makeNode('acc-bel-001', [TAG], 'Frontier belief A'),
  makeNode('acc-bel-002', [TAG], 'Frontier belief B'),
  makeNode('acc-bel-003', [TAG], 'Frontier belief C'),
];
const UNTAGGED_NODES = [
  makeNode('acc-bel-004', [], 'Untagged D'),
  makeNode('acc-bel-005', [], 'Untagged E'),
  makeNode('acc-bel-006', [], 'Untagged F'),
  makeNode('acc-bel-007', [], 'Untagged G'),
  makeNode('acc-bel-008', [], 'Untagged H'),
];
const ALL_NODES = [...TAGGED_NODES, ...UNTAGGED_NODES];

// Unit vector for embedding tests (384-dim; only [0]=1 for simplicity)
const MOCK_VECTOR = Object.freeze(Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)));

function makeEmbeddings(nodes: PovNode[]): Record<string, { pov: string; vector: number[] }> {
  const out: Record<string, { pov: string; vector: number[] }> = {};
  for (const n of nodes) out[n.id] = { pov: 'accelerationist', vector: [...MOCK_VECTOR] };
  return out;
}

function makeEngine(configOverrides: Partial<DebateConfig> = {}): DebateEngineInternals {
  return {
    config: {
      activePovers: ['accelerationist'],
      models: { accelerationist: 'test', safetyist: 'test', skeptic: 'test' },
      ...configOverrides,
    } as unknown as DebateConfig,
    taxonomy: {
      accelerationist: { nodes: ALL_NODES },
      safetyist: { nodes: [] },
      skeptic: { nodes: [] },
      situations: { nodes: [] },
      policyRegistry: POLICIES,
      embeddings: {},
      edges: undefined,
      lineageCategories: undefined,
    },
    session: {
      id: 'test-session',
      topic: { final: 'Legal limits on dangerous AI capabilities', critique: undefined, scope: undefined },
      transcript: [],
      context_summaries: [],
      argument_network: undefined,
      audience: 'researchers',
      diagnostics: undefined,
    },
    // No adapter.computeQueryEmbedding → forces lexical scoring path by default
    adapter: {},
    _explorationBoosts: new Map(),
    _situationScoreAdjustments: undefined,
    warn: vi.fn(),
    _lastInjectionManifest: null,
    _lastRelevanceScores: null,
    _activatedSituations: [],
    _nodeLabelMap: null,
  } as unknown as DebateEngineInternals;
}

// ── Tests ─────────────────────────────────────────────────

describe('getRelevantTaxonomyContext — policy section is selected by the debate topic (t/2892)', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); });

  it('lists and stars the policy that matches the topic first, not the first registry entry', async () => {
    const engine = makeEngine();
    const result = await getRelevantTaxonomyContext(engine, 'accelerationist', []);
    const policyLines = result.split('\n').filter(l => /\[pol-\d+\]/.test(l));
    expect(policyLines[0]).toBe('★ [pol-003] Mandatory evaluations for dangerous capabilities');
    expect(policyLines.filter(l => l.startsWith('★ '))).toHaveLength(1);
  });

  it('the topic title and description of a URL debate reach the ranking', async () => {
    const engine = makeEngine();
    (engine.session as unknown as { topic: Record<string, unknown> }).topic = {
      final: 'Discuss: https://example.org/report', title: 'Copyright and training data', description: 'The report argues about copyright reform for training data.',
    };
    const result = await getRelevantTaxonomyContext(engine, 'accelerationist', []);
    const first = result.split('\n').find(l => /\[pol-\d+\]/.test(l));
    expect(first).toBe('★ [pol-004] Copyright reform for training data');
  });

  it('writes the rank used to the turn\'s injection manifest (t/2895)', async () => {
    const engine = makeEngine();
    await getRelevantTaxonomyContext(engine, 'accelerationist', []);
    expect(['embedding', 'word_overlap']).toContain(engine._lastInjectionManifest?.policy_ranking?.ranking);
  });
});
