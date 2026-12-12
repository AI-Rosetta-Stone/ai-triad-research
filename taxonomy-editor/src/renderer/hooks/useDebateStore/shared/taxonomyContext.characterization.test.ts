// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1879 characterization: pins the observable behaviour of enrichPolicyRefs, getNodeLabelForFactCheck and
// getRelevantTaxonomyContext (real stores, mocked transport + recorder) BEFORE the CC refactor.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const record = vi.hoisted(() => vi.fn());
const fetchRelevantNodes = vi.hoisted(() => vi.fn());
const getGreatestHits = vi.hoisted(() => vi.fn());
const recorderOn = vi.hoisted(() => ({ on: true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => (recorderOn.on ? { record } : null) }));
vi.mock('@bridge', () => ({ api: { fetchRelevantNodes, loadSyntheticEmbeddings: vi.fn(), computeEmbeddings: vi.fn() } }));
vi.mock('./getGreatestHits', () => ({ getGreatestHits }));

const { enrichPolicyRefs, getNodeLabelForFactCheck, getRelevantTaxonomyContext } = await import('./taxonomyContext');
const { useTaxonomyStore } = await import('../../useTaxonomyStore');
const { useDebateStore } = await import('../store');

type AnyRec = Record<string, unknown>;
const node = (id: string, extra: AnyRec = {}) => ({ id, label: `L-${id}`, description: `D-${id}`, ...extra });

function seedTaxonomy(): { acc: AnyRec[]; saf: AnyRec[] } {
  const acc = [node('acc-goals-001', { confidence: 0.5, evidential_confidence: 0.5 }), node('acc-goals-002'), node('acc-goals-003')];
  const saf = [node('saf-goals-001')];
  useTaxonomyStore.setState({
    accelerationist: { nodes: acc },
    safetyist: { nodes: saf },
    skeptic: { nodes: [node('skp-goals-001')] },
    situations: { nodes: [node('sit-001'), node('sit-002')] },
    policyRegistry: [{ id: 'pol-001', action: 'A', source_povs: ['acc'], extra: 'dropped' }],
  } as never);
  return { acc, saf };
}

const baseResult = (over: AnyRec = {}) => ({
  povNodes: [{ nodeId: 'acc-goals-002', score: 0.9 }, { nodeId: 'acc-goals-missing', score: 0.8 }],
  situationNodes: [{ nodeId: 'sit-002', score: 0.7 }],
  anchoring: [],
  nodeSourceMap: { 'acc-goals-002': { source: 'topic' } },
  injectionManifest: { marker: 1 },
  policyRegistry: [{ id: 'pol-x', action: 'X', source_povs: [] }],
  ...over,
});

beforeEach(() => {
  recorderOn.on = true;
  record.mockClear();
  fetchRelevantNodes.mockReset();
  getGreatestHits.mockReset();
  useDebateStore.setState({ activeDebate: null, debateWarnings: [] } as never);
});

describe('enrichPolicyRefs', () => {
  const drafts = { policy_refs: [{ policy_id: 'pol-1', relevance: 'rich text' }, { policy_id: 'pol-2', relevance: '' }, null, { policy_id: '', relevance: 'x' }] };
  it('returns the input untouched when refs are undefined/empty', () => {
    expect(enrichPolicyRefs(undefined, drafts)).toBeUndefined();
    const empty: string[] = [];
    expect(enrichPolicyRefs(empty, drafts)).toBe(empty);
  });
  it('returns the same array when the draft has no usable policy_refs', () => {
    const refs = ['pol-1'];
    expect(enrichPolicyRefs(refs, undefined)).toBe(refs);
    expect(enrichPolicyRefs(refs, {})).toBe(refs);
    expect(enrichPolicyRefs(refs, { policy_refs: 'nope' })).toBe(refs);
    expect(enrichPolicyRefs(refs, { policy_refs: [] })).toBe(refs);
  });
  it('returns the same array when no draft ref has both id and relevance', () => {
    const refs = ['pol-2'];
    expect(enrichPolicyRefs(refs, drafts as never)).toBeDefined();
    expect(enrichPolicyRefs(refs, { policy_refs: [{ policy_id: 'pol-2', relevance: '' }, null, 5] })).toBe(refs);
  });
  it('upgrades string refs found in the draft, keeps others and object refs', () => {
    const obj = { policy_id: 'pol-1', relevance: 'mine' };
    const out = enrichPolicyRefs(['pol-1', 'pol-9', obj], drafts as never);
    expect(out).toEqual([{ policy_id: 'pol-1', relevance: 'rich text' }, 'pol-9', obj]);
    expect(out![2]).toBe(obj);
  });
});

describe('getNodeLabelForFactCheck', () => {
  beforeEach(() => { seedTaxonomy(); });
  it('resolves situations, POV nodes by prefix, and falls back to the id', () => {
    expect(getNodeLabelForFactCheck('sit-001')).toBe('L-sit-001');
    expect(getNodeLabelForFactCheck('acc-goals-002')).toBe('L-acc-goals-002');
    expect(getNodeLabelForFactCheck('saf-goals-001')).toBe('L-saf-goals-001');
    expect(getNodeLabelForFactCheck('skp-goals-001')).toBe('L-skp-goals-001');
  });
  it('falls back to the id for unknown nodes, empty labels and unknown prefixes', () => {
    expect(getNodeLabelForFactCheck('sit-999')).toBe('sit-999');
    expect(getNodeLabelForFactCheck('acc-goals-999')).toBe('acc-goals-999');
    expect(getNodeLabelForFactCheck('zzz-1')).toBe('zzz-1');
    useTaxonomyStore.setState({ situations: { nodes: [{ id: 'sit-001', label: '' }] } } as never);
    expect(getNodeLabelForFactCheck('sit-001')).toBe('sit-001');
    useTaxonomyStore.setState({ situations: null, accelerationist: null } as never);
    expect(getNodeLabelForFactCheck('sit-001')).toBe('sit-001');
    expect(getNodeLabelForFactCheck('acc-goals-001')).toBe('acc-goals-001');
  });
});

describe('getRelevantTaxonomyContext', () => {
  it('maps the result to nodes, scores and sources, and passes the session payload', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult());
    useDebateStore.setState({
      activeDebate: {
        transcript: [],
        source_type: 'topic',
        exclude_greatest_hits: false,
        argument_network: { nodes: [
          { id: 'a1', embedding: [1, 2], computed_strength: 0.4, text: 't1' },
          { id: 'a2', embedding: [], computed_strength: 0.1, text: 't2' },
          { id: 'a3', computed_strength: 0.1, text: 't3' },
        ] },
        topic: { critique: { lineage_frame: [{ cluster_id: 'c1' }] } },
      },
    } as never);
    const ctx = await getRelevantTaxonomyContext('accelerationist', 'T', 'R', 0.3);
    expect(fetchRelevantNodes).toHaveBeenCalledWith({
      pov: 'accelerationist', topic: 'T', recentTranscript: 'R', threshold: 0.3,
      session: {
        anClaimEmbeddings: [{ id: 'a1', vector: [1, 2], strength: 0.4, text: 't1' }],
        lineageFrame: [{ cluster_id: 'c1' }], sourceType: 'topic', excludeGreatestHits: false, greatestHitsList: undefined,
      },
    });
    expect(getGreatestHits).not.toHaveBeenCalled();
    expect(ctx.povNodes.map(n => n.id)).toEqual(['acc-goals-002']);
    expect(ctx.situationNodes.map(n => n.id)).toEqual(['sit-002']);
    expect(ctx.policyRegistry).toEqual([{ id: 'pol-x', action: 'X', source_povs: [] }]);
    expect([...ctx.nodeScores!]).toEqual([['acc-goals-002', 0.9], ['acc-goals-missing', 0.8], ['sit-002', 0.7]]);
    expect([...ctx.nodeSourceMap!]).toEqual([['acc-goals-002', { source: 'topic' }]]);
    expect(ctx.injectionManifest).toEqual({ marker: 1 });
    const types = record.mock.calls.map(c => c[0].type);
    expect(types).toContain('lineage.boost-check');
    expect(types).not.toContain('system.error');
  });

  it('defaults the threshold to 0.45 and tolerates a missing debate', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult());
    await getRelevantTaxonomyContext('safetyist', 'T', 'R');
    expect(fetchRelevantNodes.mock.calls[0][0]).toMatchObject({ threshold: 0.45, session: { anClaimEmbeddings: [], excludeGreatestHits: false } });
  });

  it('fetches greatest-hits when excluded and warns once if the list is unavailable', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult());
    getGreatestHits.mockResolvedValue([]);
    useDebateStore.setState({ activeDebate: { transcript: [], source_type: 'url', exclude_greatest_hits: true } } as never);
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(fetchRelevantNodes.mock.calls[0][0].session.greatestHitsList).toEqual([]);
    const w = (useDebateStore.getState() as unknown as { debateWarnings: string[] }).debateWarnings;
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/Well-tested exclusion is On/);
  });

  it('no warning when the greatest-hits list is present', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult());
    getGreatestHits.mockResolvedValue(['acc-goals-001']);
    useDebateStore.setState({ activeDebate: { transcript: [], source_type: 'url', exclude_greatest_hits: true } } as never);
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect((useDebateStore.getState() as unknown as { debateWarnings: string[] }).debateWarnings).toEqual([]);
  });

  it('re-applies anchoring: flag always, confidence floor only when floorApplied, unknown ids skipped', async () => {
    const { acc } = seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult({
      anchoring: [
        { nodeId: 'acc-goals-001', doctrinallyAnchored: true, floorApplied: true, evidentialConfidence: 0.9, confidence: 0.8 },
        { nodeId: 'acc-goals-002', doctrinallyAnchored: false, floorApplied: false, evidentialConfidence: 0.1, confidence: 0.1 },
        { nodeId: 'acc-goals-zzz', doctrinallyAnchored: true, floorApplied: true, evidentialConfidence: 1, confidence: 1 },
      ],
    }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(acc[0]).toMatchObject({ doctrinally_anchored: true, evidential_confidence: 0.9, confidence: 0.8 });
    expect(acc[1].doctrinally_anchored).toBeUndefined();
    expect(acc[1].confidence).toBeUndefined();
  });

  it('empty selection: records a warn and returns the unfiltered fallback (21 POV / 10 CC) plus a debate warning', async () => {
    const many = Array.from({ length: 30 }, (_, i) => node(`acc-goals-${String(i).padStart(3, '0')}`));
    const ccMany = Array.from({ length: 15 }, (_, i) => node(`cc-${i}`));
    seedTaxonomy();
    useTaxonomyStore.setState({ accelerationist: { nodes: many }, situations: { nodes: ccMany } } as never);
    fetchRelevantNodes.mockResolvedValue(baseResult({ povNodes: [], situationNodes: [] }));
    useDebateStore.setState({ activeDebate: { transcript: [], source_type: 'topic', argument_network: { nodes: [{ id: 'a', embedding: [1], computed_strength: 1, text: 't' }] } } } as never);
    const ctx = await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(ctx.povNodes).toHaveLength(21);
    expect(ctx.situationNodes).toHaveLength(10);
    expect(ctx.nodeScores).toBeUndefined();
    expect(ctx.policyRegistry).toEqual([{ id: 'pol-001', action: 'A', source_povs: ['acc'] }]);
    const err = record.mock.calls.map(c => c[0]).find(e => e.type === 'system.error');
    expect(err).toMatchObject({ level: 'warn', component: 'debate-store', data: { pov: 'accelerationist', candidatePovNodes: 30, candidateCcNodes: 15, anClaims: 1, sourceType: 'topic' } });
    expect(err.message).toMatch(/graceful-empty/);
    expect((useDebateStore.getState() as unknown as { debateWarnings: string[] }).debateWarnings).toEqual(['Taxonomy relevance scoring unavailable']);
  });

  it('transport failure: records a system.error (with error fields) and returns the fallback', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockRejectedValue(new TypeError('boom'));
    const ctx = await getRelevantTaxonomyContext('safetyist', 'T', 'R');
    expect(ctx.povNodes.map(n => n.id)).toEqual(['saf-goals-001']);
    expect(ctx.situationNodes).toHaveLength(2);
    const err = record.mock.calls.map(c => c[0]).find(e => e.type === 'system.error');
    expect(err).toMatchObject({ level: 'warn', message: 'Taxonomy relevance scoring failed, using unfiltered fallback', error: { name: 'TypeError', message: 'TypeError: boom' } });
  });

  it('a pov with no file falls back to empty POV nodes', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult({ povNodes: [], situationNodes: [] }));
    const ctx = await getRelevantTaxonomyContext('nope', 'T', 'R');
    expect(ctx.povNodes).toEqual([]);
  });

  it('sequence: two calls with different povs do not leak anchoring or warnings across calls', async () => {
    const { acc } = seedTaxonomy();
    fetchRelevantNodes.mockResolvedValueOnce(baseResult({ anchoring: [{ nodeId: 'acc-goals-001', doctrinallyAnchored: true, floorApplied: false, evidentialConfidence: 0, confidence: 0 }] }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(acc[0].doctrinally_anchored).toBe(true);
    fetchRelevantNodes.mockResolvedValueOnce(baseResult({ anchoring: [{ nodeId: 'acc-goals-001', doctrinallyAnchored: false, floorApplied: false, evidentialConfidence: 0, confidence: 0 }] }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    expect(acc[0].doctrinally_anchored).toBeUndefined();
  });
});

describe('getRelevantTaxonomyContext — sparse inputs and recorder-less operation (t/1879)', () => {
  it('a debate without argument_network / topic / critique still selects (no throw, no fallback)', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult());
    for (const debate of [{ transcript: [] }, { transcript: [], topic: {} }, { transcript: [], topic: { critique: {} } }]) {
      useDebateStore.setState({ activeDebate: debate } as never);
      const ctx = await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
      expect(ctx.nodeScores).toBeDefined();
      expect(fetchRelevantNodes.mock.calls.at(-1)![0].session).toMatchObject({ anClaimEmbeddings: [], lineageFrame: undefined });
    }
    expect(record.mock.calls.some(c => c[0].type === 'system.error')).toBe(false);
  });

  it('missing situations in the store: selection still maps, fallback has no situations', async () => {
    seedTaxonomy();
    useTaxonomyStore.setState({ situations: null } as never);
    fetchRelevantNodes.mockResolvedValue(baseResult({ situationNodes: [{ nodeId: 'sit-002', score: 0.7 }] }));
    expect((await getRelevantTaxonomyContext('accelerationist', 'T', 'R')).situationNodes).toEqual([]);
    fetchRelevantNodes.mockResolvedValue(baseResult({ povNodes: [], situationNodes: [] }));
    expect((await getRelevantTaxonomyContext('accelerationist', 'T', 'R')).situationNodes).toEqual([]);
  });

  it('the empty-selection record carries the exact graceful-empty message', async () => {
    seedTaxonomy();
    fetchRelevantNodes.mockResolvedValue(baseResult({ povNodes: [], situationNodes: [] }));
    await getRelevantTaxonomyContext('accelerationist', 'T', 'R');
    const e = record.mock.calls.map(c => c[0]).find(x => x.type === 'system.error');
    expect(e.message).toBe('relevant-nodes returned 0 selected on a real debate — suspected server-side data-read gap (ADR-001 graceful-empty); using unfiltered fallback');
    expect(e.component).toBe('debate-store');
  });

  it('works with no flight recorder installed (empty selection, failure and success paths)', async () => {
    seedTaxonomy();
    recorderOn.on = false;
    fetchRelevantNodes.mockResolvedValueOnce(baseResult({ povNodes: [], situationNodes: [] }));
    expect((await getRelevantTaxonomyContext('accelerationist', 'T', 'R')).povNodes.length).toBe(3);
    fetchRelevantNodes.mockRejectedValueOnce(new Error('x'));
    expect((await getRelevantTaxonomyContext('accelerationist', 'T', 'R')).povNodes.length).toBe(3);
    fetchRelevantNodes.mockResolvedValueOnce(baseResult());
    expect((await getRelevantTaxonomyContext('accelerationist', 'T', 'R')).povNodes.length).toBe(1);
    expect(record).not.toHaveBeenCalled();
  });
});
