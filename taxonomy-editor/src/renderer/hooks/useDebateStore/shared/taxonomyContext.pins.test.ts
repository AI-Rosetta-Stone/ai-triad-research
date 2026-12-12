// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1879 mutation-gate pins (#6755): exact recorder payloads, log text and branch outcomes of
// taxonomyContext.ts that the characterization suite left unpinned (source-map serialization,
// lineage/testing/divergence diagnostics, the empty-selection and failure paths, the edge context
// formatters and the fallback lineage context).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const record = vi.hoisted(() => vi.fn());
const fetchRelevantNodes = vi.hoisted(() => vi.fn());
const getGreatestHits = vi.hoisted(() => vi.fn());
const lin = vi.hoisted(() => ({
  loaded: true,
  mapping: {} as Record<string, { l1: string; l2: string }>,
  cats: [] as { id: string; label: string }[],
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('@bridge', () => ({ api: { fetchRelevantNodes, loadSyntheticEmbeddings: vi.fn(), computeEmbeddings: vi.fn() } }));
vi.mock('./getGreatestHits', () => ({ getGreatestHits }));
vi.mock('../../../data/lineageCategories', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isLineageDataLoaded: () => lin.loaded,
  getLineageMapping: () => lin.mapping,
  getL2Categories: () => lin.cats,
}));

const {
  serializeNodeSourceMap, getRelevantTaxonomyContext, formatDebaterEdgeContext, formatEdgeContext, buildLineageContext,
} = await import('./taxonomyContext');
const { useTaxonomyStore } = await import('../../useTaxonomyStore');
const { useDebateStore } = await import('../store');

type AnyRec = Record<string, unknown>;
const node = (id: string, extra: AnyRec = {}) => ({ id, label: `L-${id}`, description: `D-${id}`, ...extra });

function seedTaxonomy(situations: AnyRec[] = [node('sit-001'), node('sit-002')]) {
  useTaxonomyStore.setState({
    accelerationist: { nodes: [node('acc-goals-001'), node('acc-goals-002'), node('acc-goals-003')] },
    safetyist: { nodes: [node('saf-goals-001')] },
    skeptic: { nodes: [node('skp-goals-001')] },
    situations: { nodes: situations },
    policyRegistry: [],
    edgesFile: null,
  } as never);
}

const result = (over: AnyRec = {}) => ({
  povNodes: [{ nodeId: 'acc-goals-002', score: 0.9 }],
  situationNodes: [{ nodeId: 'sit-002', score: 0.7 }],
  anchoring: [],
  nodeSourceMap: {},
  injectionManifest: {},
  policyRegistry: [],
  ...over,
});
const recordsOfType = (type: string) => record.mock.calls.map(c => c[0]).filter(r => r.type === type);
const debate = (over: AnyRec = {}) => ({ transcript: [], source_type: 'topic', exclude_greatest_hits: false, ...over });

beforeEach(() => {
  record.mockClear();
  fetchRelevantNodes.mockReset();
  getGreatestHits.mockReset();
  lin.loaded = true; lin.mapping = {}; lin.cats = [];
  useDebateStore.setState({ activeDebate: null, debateWarnings: [] } as never);
  seedTaxonomy();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('serializeNodeSourceMap', () => {
  const src = { source: 'topic', anScore: 0.5, topicScore: 0.4, bestClaimId: 'c1', bestClaimText: 'text', bestClaimSim: 0.9 };
  it('serializes only the referenced nodes, field by field', () => {
    const map = new Map([['A', src], ['B', { ...src, source: 'an' }]]) as never;
    expect(serializeNodeSourceMap(map, [{ node_id: 'A' }, { node_id: 'missing' }])).toEqual([
      { node_id: 'A', source: 'topic', an_score: 0.5, topic_score: 0.4, best_claim_id: 'c1', best_claim_text: 'text', best_claim_sim: 0.9 },
    ]);
  });
  it('is undefined when no reference is in the map, or the map is absent or empty', () => {
    const map = new Map([['A', src]]) as never;
    expect(serializeNodeSourceMap(map, [{ node_id: 'zzz' }])).toBeUndefined();
    expect(serializeNodeSourceMap(undefined, [{ node_id: 'A' }])).toBeUndefined();
    expect(serializeNodeSourceMap(new Map() as never, [{ node_id: 'A' }])).toBeUndefined();
  });
});

describe('getRelevantTaxonomyContext diagnostics', () => {
  it('records the lineage boost check for a topic debate without a frame, with the exact payload', async () => {
    useDebateStore.setState({ activeDebate: debate({ source_type: 'topic' }) } as never);
    fetchRelevantNodes.mockResolvedValue(result());
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('lineage.boost-check')).toEqual([{
      type: 'lineage.boost-check', component: 'debate-store', level: 'debug', message: 'Lineage boost check',
      data: { has_lineage_frame: false, frame_count: 0, lineage_data_loaded: true, frame_expected: true },
    }]);
  });

  it('records the lineage boost check for a non-topic debate only when a frame exists', async () => {
    useDebateStore.setState({ activeDebate: debate({ source_type: 'document' }) } as never);
    fetchRelevantNodes.mockResolvedValue(result());
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('lineage.boost-check')).toHaveLength(0);
    useDebateStore.setState({ activeDebate: debate({ source_type: 'document', topic: { critique: { lineage_frame: [{ cluster_id: 'c1' }] } } }) } as never);
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('lineage.boost-check')[0].data).toEqual({ has_lineage_frame: true, frame_count: 1, lineage_data_loaded: true, frame_expected: false });
  });

  it('does not add the greatest-hits warning once 50 warnings are already held', async () => {
    const full = Array.from({ length: 50 }, (_, i) => `w${i}`);
    useDebateStore.setState({ activeDebate: debate({ exclude_greatest_hits: true }), debateWarnings: full } as never);
    getGreatestHits.mockResolvedValue(new Set());
    fetchRelevantNodes.mockResolvedValue(result());
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(useDebateStore.getState().debateWarnings).toHaveLength(50);
    useDebateStore.setState({ debateWarnings: full.slice(0, 49) } as never);
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(useDebateStore.getState().debateWarnings).toHaveLength(50);
  });

  it('logs the relevance-filtered counts', async () => {
    fetchRelevantNodes.mockResolvedValue(result());
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(console.log).toHaveBeenCalledWith('[taxonomy] Relevance-filtered: 1 POV nodes (from 3), 1 CC nodes (from 2)');
  });

  it('records a promoting lineage boost as info and a non-promoting one as debug', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `n${i}`);
    fetchRelevantNodes.mockResolvedValue(result({ injectionManifest: { lineage_boost: { boosted: 3, promoted: 2, promotedNodeIds: ids } } }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('lineage.boost-result')).toEqual([{
      type: 'lineage.boost-result', component: 'debate-store', level: 'info', message: 'Lineage boost promoted 2 nodes',
      data: { boosted_count: 3, promoted_count: 2, promoted_node_ids: ids.slice(0, 10), total_selected: 1, total_candidates: 3 },
    }]);
    record.mockClear();
    fetchRelevantNodes.mockResolvedValue(result({ injectionManifest: { lineage_boost: { boosted: 1, promoted: 0, promotedNodeIds: [] } } }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    const r = recordsOfType('lineage.boost-result')[0];
    expect(r.level).toBe('debug');
    expect(r.message).toBe('Lineage boost applied but promoted 0 nodes');
  });

  it('records the exclude-well-tested summary with its exact message and a warn level when well-tested nodes dominate', async () => {
    const ts = (wellTested: number) => ({ selected_tiers: { well_tested: wellTested }, well_tested_excluded: 2, greatest_hits_excluded: 3, under_tested_promoted: 4 });
    fetchRelevantNodes.mockResolvedValue(result({
      povNodes: [{ nodeId: 'acc-goals-002', score: 0.9 }, { nodeId: 'acc-goals-001', score: 0.8 }],
      injectionManifest: { testing_selection: ts(1) },
    }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    const info = recordsOfType('turn.taxonomy_inject')[0];
    expect(info.level).toBe('info');
    expect(info.message).toBe('Exclude-well-tested: 2 well-tested + 3 greatest-hits pre-filtered, 4 under-tested promoted; 1/2 selected are well-tested');
    expect(info.data).toEqual(ts(1));
    record.mockClear();
    fetchRelevantNodes.mockResolvedValue(result({
      povNodes: [{ nodeId: 'acc-goals-002', score: 0.9 }, { nodeId: 'acc-goals-001', score: 0.8 }],
      injectionManifest: { testing_selection: ts(2) },
    }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('turn.taxonomy_inject')[0].level).toBe('warn');
  });

  it('summarises situation interpretation divergence: high / moderate / low, mean and deprioritized', async () => {
    seedTaxonomy([
      node('sit-001', { interpretation_divergence: 0.1 }), node('sit-002', { interpretation_divergence: 0.3 }),
      node('sit-003', { interpretation_divergence: 0.5 }), node('sit-004', { interpretation_divergence: 0.15 }),
      node('sit-005'),
    ]);
    fetchRelevantNodes.mockResolvedValue(result({ situationNodes: [
      { nodeId: 'sit-001', score: 0.9 }, { nodeId: 'sit-002', score: 0.8 }, { nodeId: 'sit-003', score: 0.7 }, { nodeId: 'sit-005', score: 0.6 },
    ] }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('situation.divergence-summary')).toEqual([{
      type: 'situation.divergence-summary', component: 'debate-store', level: 'warn',
      message: 'Situation divergence: 1 high, 1 moderate, 1 low (mean 0.30)',
      data: { activated_count: 3, high_divergence: 1, medium_divergence: 1, low_divergence: 1, mean_divergence: 0.3, deprioritized_count: 1 },
    }]);
  });

  it('a selection with only situation nodes (or only POV nodes) is a real selection, not the empty fallback', async () => {
    fetchRelevantNodes.mockResolvedValue(result({ povNodes: [] }));
    const onlySit = await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(onlySit.situationNodes.map(n => n.id)).toEqual(['sit-002']);
    expect(onlySit.povNodes).toEqual([]);
    fetchRelevantNodes.mockResolvedValue(result({ situationNodes: [] }));
    const onlyPov = await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(onlyPov.povNodes.map(n => n.id)).toEqual(['acc-goals-002']);
    expect(recordsOfType('system.error')).toHaveLength(0);
  });

  it('a transport failure records the exact warn event with the thrown name', async () => {
    const err = new TypeError('net down');
    fetchRelevantNodes.mockRejectedValue(err);
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(recordsOfType('system.error')[0]).toEqual({
      type: 'system.error', component: 'debate-store', level: 'warn',
      message: 'Taxonomy relevance scoring failed, using unfiltered fallback',
      error: { name: 'TypeError', message: 'TypeError: net down', stack: err.stack },
    });
  });

  it('a fallback whose debate store is not ready records the warn with the Error name fallback', async () => {
    fetchRelevantNodes.mockRejectedValue(new Error('net'));
    const real = useDebateStore.getState.bind(useDebateStore);
    let calls = 0;
    vi.spyOn(useDebateStore, 'getState').mockImplementation(() => {
      calls++;
      if (calls >= 2) throw { message: 'store down' };
      return real();
    });
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    const rec = recordsOfType('system.error').find(r => r.message === 'Store not ready during relevance scoring fallback');
    expect(rec).toMatchObject({ component: 'debate-store', level: 'warn', error: { name: 'Error', message: '[object Object]' } });
  });
});

describe('edge context formatters', () => {
  const edge = (source: string, target: string, type: string, confidence: number, extra: AnyRec = {}) => ({ source, target, type, confidence, status: 'approved', ...extra });
  const setEdges = (edges: AnyRec[] | null) => useTaxonomyStore.setState({ edgesFile: edges ? { edges } : null } as never);

  it('debater tensions: header, sorted cross-POV edges with resolved labels, ids for unknown nodes and the cut rationale', () => {
    setEdges([
      edge('acc-goals-001', 'saf-goals-001', 'CONTRADICTS', 0.8, { rationale: 'r'.repeat(200) }),
      edge('skp-goals-001', 'acc-goals-002', 'TENSION_WITH', 0.95),
      edge('acc-goals-001', 'saf-zzz-404', 'WEAKENS', 0.7),
      edge('acc-goals-001', 'acc-goals-002', 'CONTRADICTS', 0.99),     // same POV
      edge('saf-goals-001', 'skp-goals-001', 'CONTRADICTS', 0.99),     // not mine
      edge('acc-goals-001', 'saf-goals-001', 'RESPONDS_TO', 0.99),     // not a debater signal type
      edge('acc-goals-003', 'saf-goals-001', 'CONTRADICTS', 0.5, { status: 'proposed' }), // weak and unapproved
    ]);
    expect(formatDebaterEdgeContext('accelerationist').split('\n')).toEqual([
      '',
      '=== KNOWN TENSIONS WITH OPPOSING POSITIONS ===',
      'These are documented structural disagreements between your position and other perspectives.',
      'Use these to target your arguments at real fault lines rather than talking past opponents.',
      'skp-goals-001 (L-skp-goals-001) TENSION_WITH acc-goals-002 (L-acc-goals-002)',
      'acc-goals-001 (L-acc-goals-001) CONTRADICTS saf-goals-001 (L-saf-goals-001)',
      `  ${'r'.repeat(150)}`,
      'acc-goals-001 (L-acc-goals-001) WEAKENS saf-zzz-404 (saf-zzz-404)',
    ]);
  });

  it('debater tensions are empty without an edges file, an unknown debater or any relevant edge', () => {
    setEdges(null);
    expect(formatDebaterEdgeContext('accelerationist')).toBe('');
    setEdges([edge('acc-goals-001', 'saf-goals-001', 'CONTRADICTS', 0.9)]);
    expect(formatDebaterEdgeContext('nobody')).toBe('');
    setEdges([edge('saf-goals-001', 'skp-goals-001', 'CONTRADICTS', 0.9)]);
    expect(formatDebaterEdgeContext('accelerationist')).toBe('');
  });

  it('moderator tensions list only edges between two active debaters, strongest first', () => {
    setEdges([
      edge('acc-goals-001', 'saf-goals-001', 'CONTRADICTS', 0.9),
      edge('saf-goals-001', 'acc-goals-002', 'RESPONDS_TO', 0.95),
      edge('acc-goals-001', 'skp-goals-001', 'CONTRADICTS', 0.99),      // skeptic is not active
      edge('acc-goals-001', 'acc-goals-002', 'CONTRADICTS', 0.99),      // same POV
      edge('acc-goals-001', 'saf-goals-001', 'SUPPORTS', 0.99),         // not a signal type
      edge('acc-goals-003', 'saf-goals-001', 'WEAKENS', 0.5, { status: 'proposed' }),
    ]);
    expect(formatEdgeContext(['Prometheus', 'Sentinel']).split('\n')).toEqual([
      '',
      '=== KNOWN TENSIONS BETWEEN POSITIONS ===',
      'saf-goals-001 RESPONDS_TO acc-goals-002 (confidence: 0.95)',
      'acc-goals-001 CONTRADICTS saf-goals-001 (confidence: 0.90)',
    ]);
  });

  it('moderator tensions are empty without an edges file or any relevant edge', () => {
    setEdges(null);
    expect(formatEdgeContext(['Prometheus', 'Sentinel'])).toBe('');
    setEdges([edge('acc-goals-001', 'skp-goals-001', 'CONTRADICTS', 0.9)]);
    expect(formatEdgeContext(['Prometheus', 'Sentinel'])).toBe('');
  });
});

describe('buildLineageContext', () => {
  it('uses the critique lineage frame when there is one', () => {
    useDebateStore.setState({ activeDebate: debate({ topic: { critique: { lineage_frame: [{ cluster_id: 'c9', label: 'Frame One', percentage: 0.5 }] } } }) } as never);
    expect(buildLineageContext()).toBe('Dominant intellectual traditions:\n  - Frame One (50%)');
  });

  it('otherwise computes the distribution over every taxonomy node, across all three POVs', () => {
    lin.mapping = { Hobbes: { l1: 'x', l2: 'c1' }, Marx: { l1: 'y', l2: 'c2' } };
    lin.cats = [{ id: 'c1', label: 'Social Contract' }, { id: 'c2', label: 'Critical Theory' }];
    const withLineage = (id: string, lineage: string[]) => node(id, { graph_attributes: { intellectual_lineage: lineage } });
    useTaxonomyStore.setState({
      accelerationist: { nodes: [withLineage('acc-goals-001', ['Hobbes'])] },
      safetyist: { nodes: [withLineage('saf-goals-001', ['Marx'])] },
      skeptic: { nodes: [withLineage('skp-goals-001', ['Hobbes'])] },
    } as never);
    useDebateStore.setState({ activeDebate: debate({ topic: { critique: { lineage_frame: [] } } }) } as never);
    expect(buildLineageContext()).toBe('Dominant intellectual traditions:\n  - Social Contract (67%)\n  - Critical Theory (33%)');
  });

  it('is undefined when the lineage data is not loaded', () => {
    lin.loaded = false;
    useDebateStore.setState({ activeDebate: debate() } as never);
    expect(buildLineageContext()).toBeUndefined();
  });
});

describe('edge approval / confidence filter', () => {
  const edge = (source: string, target: string, type: string, confidence: number, status: string) => ({ source, target, type, confidence, status });
  const setEdges = (edges: AnyRec[]) => useTaxonomyStore.setState({ edgesFile: { edges } } as never);
  const EDGES = [
    edge('acc-goals-001', 'saf-goals-001', 'CONTRADICTS', 0.6, 'approved'),   // approved, below 0.75: kept
    edge('acc-goals-002', 'saf-goals-001', 'CONTRADICTS', 0.9, 'proposed'),   // unapproved, at or above 0.75: kept
    edge('acc-goals-003', 'saf-goals-001', 'CONTRADICTS', 0.5, 'proposed'),   // unapproved and below 0.75: dropped
  ];

  it('moderator context keeps approved low-confidence and unapproved high-confidence edges, and drops unapproved low-confidence ones', () => {
    setEdges(EDGES);
    expect(formatEdgeContext(['Prometheus', 'Sentinel']).split('\n')).toEqual([
      '',
      '=== KNOWN TENSIONS BETWEEN POSITIONS ===',
      'acc-goals-002 CONTRADICTS saf-goals-001 (confidence: 0.90)',
      'acc-goals-001 CONTRADICTS saf-goals-001 (confidence: 0.60)',
    ]);
  });

  it('debater context applies the same filter', () => {
    setEdges(EDGES);
    const out = formatDebaterEdgeContext('accelerationist');
    expect(out).toContain('acc-goals-001 (L-acc-goals-001) CONTRADICTS');
    expect(out).toContain('acc-goals-002 (L-acc-goals-002) CONTRADICTS');
    expect(out).not.toContain('acc-goals-003');
  });
});
