// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex p/396#135): getRelevantTaxonomyContext builds the lineage boost from the lineage of
// EVERY camp's nodes (string or {name} entries) and the cluster map, whichever camps the taxonomy declares.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { getRelevantTaxonomyContext } from './taxonomyContext.js';
import * as taxonomyRelevance from '../taxonomyRelevance.js';
import type { DebateEngineInternals } from './internals.js';

vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));

const node = (id: string, lineage: (string | { name: string })[]) => ({
  id, label: id, title: id, description: `desc ${id}`, category: 'Beliefs', pov_tags: [],
  graph_attributes: { intellectual_lineage: lineage },
});

function engineWith(taxonomy: Record<string, unknown>): DebateEngineInternals {
  return {
    config: { activePovers: ['a'] },
    taxonomy: { situations: { nodes: [] }, embeddings: {}, ...taxonomy },
    session: {
      id: 's', topic: { final: 'topic', critique: { lineage_frame: [{ cluster_id: 'c-stoic', label: 'Stoic tradition', percentage: 1 }] } },
      transcript: [], context_summaries: [], audience: 'researchers',
    },
    adapter: {}, _explorationBoosts: new Map(), warn: vi.fn(),
    _lastInjectionManifest: null, _lastRelevanceScores: null, _activatedSituations: [], _nodeLabelMap: null,
  } as unknown as DebateEngineInternals;
}

const LC = {
  mapping: { Stoicism: { l2: 'c-stoic' }, Pragmatism: { l2: 'c-prag' } },
  level2_categories: [{ id: 'c-stoic', label: 'Stoic tradition' }, { id: 'c-prag', label: 'Pragmatist tradition' }],
};

afterEach(() => vi.restoreAllMocks());

describe('getRelevantTaxonomyContext lineage boost reads every camp (t/1967)', () => {
  it.each([
    ['topic shape', { camps: { a: { nodes: [node('a-1', ['Stoicism']), node('a-2', [])] }, b: { nodes: [node('b-1', [{ name: 'Pragmatism' }])] } } }],
    ['legacy shape', { accelerationist: { nodes: [node('a-1', ['Stoicism']), node('a-2', [])] }, safetyist: { nodes: [node('b-1', [{ name: 'Pragmatism' }])] }, skeptic: { nodes: [] } }],
  ])('%s: lineageByNode holds the nodes of both camps that carry a lineage, names resolved', async (_name, camps) => {
    const spy = vi.spyOn(taxonomyRelevance, 'selectRelevantNodes');
    const engine = engineWith({ ...camps, lineageCategories: LC });
    await getRelevantTaxonomyContext(engine, Object.keys((camps as { camps?: object }).camps ?? camps)[0], []);
    const opts = spy.mock.calls[0][2] as { lineageBoost?: { traditions: string[]; lineageByNode: Record<string, string[]>; nameToCluster: Record<string, string> } };
    expect(opts.lineageBoost?.traditions).toEqual(['c-stoic']);
    expect(opts.lineageBoost?.lineageByNode).toEqual({ 'a-1': ['Stoicism'], 'b-1': ['Pragmatism'] });
    expect(opts.lineageBoost?.nameToCluster).toEqual({ Stoicism: 'c-stoic', Pragmatism: 'c-prag' });
  });
});
