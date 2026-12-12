// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1643 (for t/1585): characterization of the REAL store's addToTaxonomy and runEnrichmentPipeline, written before
// any refactor so a behaviour-preserving change can be checked against them. Only the environment is stubbed:
// window.electronAPI (IPC) and localStorage. No production module is mocked; the prompt builders, similarity ranking,
// error mapping and the store's own actions all run for real.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearGlobalRecorder, setGlobalRecorder } from '@lib/flight-recorder/index';
import { mapErrorToUserMessage } from '../utils/errorMessages';
import { BUILTIN_AI_CONTEXT as topic } from '@lib/topic/browser';

type Fn = ReturnType<typeof vi.fn>;
interface Api {
  loadEmbeddings: Fn; computeQueryEmbedding: Fn; addTaxonomyNode: Fn; loadTaxonomy: Fn; loadSummary: Fn;
  updateNodeFields: Fn; getNodesByPovCategory: Fn; loadPrompt: Fn; generateContent: Fn; persistEdges: Fn;
}

const NODE = 'acc-beliefs-900';
const STEP_NAMES = ['source_linking', 'parent_placement', 'attribute_extraction', 'edge_discovery'];

let api: Api;
let useStore: typeof import('./useStore').useStore;
let logSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;

// generateContent answers by the system prompt name, which loadPrompt echoes back.
let replies: Record<string, string | Error>;

function node(label: string, extra: Record<string, unknown> = {}) {
  return { label, description: `${label} description`, category: 'Beliefs', ...extra };
}

function makeApi(): Api {
  return {
    loadEmbeddings: vi.fn(async () => ({})),
    computeQueryEmbedding: vi.fn(async () => [1, 0]),
    addTaxonomyNode: vi.fn(async () => ({ success: true, nodeId: NODE })),
    loadTaxonomy: vi.fn(async () => ({})),
    loadSummary: vi.fn(async () => null),
    updateNodeFields: vi.fn(async () => undefined),
    getNodesByPovCategory: vi.fn(async () => []),
    loadPrompt: vi.fn(async (name: string) => name),
    generateContent: vi.fn(async (system: string) => {
      const r = replies[system];
      if (r instanceof Error) throw r;
      return r ?? '{}';
    }),
    persistEdges: vi.fn(async () => undefined),
  };
}

beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
    removeItem: (k: string) => { storage.delete(k); },
  });
  api = makeApi();
  vi.stubGlobal('window', { electronAPI: api });
  replies = {};
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  ({ useStore } = await import('./useStore'));
  useStore.setState({ embeddingCache: new Map(), taxonomy: {}, summaries: {}, enrichment: new Map(), aiModel: 'test-model' });
}, 60_000);

afterEach(() => {
  clearGlobalRecorder();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The flight recorder is real; only its sink is replaced so a test can read what the store reported.
function captureRecorder(): Fn {
  const record = vi.fn();
  setGlobalRecorder({ record } as unknown as Parameters<typeof setGlobalRecorder>[0]);
  return record;
}

const store = () => useStore.getState();
const steps = (id = NODE) => store().enrichment.get(id)?.steps ?? [];
const statuses = (id = NODE) => steps(id).map(s => s.status);
const run = (pov = 'accelerationist', category = 'Beliefs', docId?: string, label?: string, description?: string) =>
  store().runEnrichmentPipelineIn(topic, NODE, pov, category, docId, label, description);
const sentUserPrompt = (system: string): string =>
  api.generateContent.mock.calls.find(c => c[0] === system)?.[1] as string;
const settled = () => vi.waitFor(() => {
  const s = statuses();
  expect(s.length).toBe(4);
  expect(s.every(x => x !== 'pending' && x !== 'running')).toBe(true);
});

describe('runEnrichmentPipeline: structure and step 0 (source linking)', () => {
  it('registers four named steps for the node and finishes them all on the happy path', async () => {
    replies['hierarchy-placement-single'] = '{"action":"none"}';
    api.getNodesByPovCategory.mockResolvedValue([{ id: 'acc-beliefs-001', label: 'x', description: 'y', category: 'Beliefs' }]);
    await run('accelerationist', 'Beliefs', 'doc-1', 'L', 'D');
    expect(steps().map(s => s.step)).toEqual(STEP_NAMES);
    expect(statuses()).toEqual(['done', 'done', 'done', 'done']);
    expect(store().enrichment.get(NODE)?.nodeId).toBe(NODE);
  });

  it('links the source document when a docId is given', async () => {
    await run('accelerationist', 'Beliefs', 'doc-1');
    expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, { source_refs: ['doc-1'] });
    expect(statuses()[0]).toBe('done');
  });

  it('skips linking without a docId and writes no source_refs', async () => {
    await run();
    expect(statuses()[0]).toBe('skipped');
    expect(api.updateNodeFields.mock.calls.some(c => 'source_refs' in (c[1] as object))).toBe(false);
  });

  it('records a linking failure with the raw error text and still runs the later steps', async () => {
    api.updateNodeFields.mockRejectedValueOnce(new Error('disk full'));
    replies['attribute-extraction-single'] = `{"${NODE}":{"epistemic_type":"x"}}`;
    await run('accelerationist', 'Beliefs', 'doc-1');
    expect(steps()[0].status).toBe('failed');
    expect(steps()[0].error).toBe('Error: disk full');
    expect(statuses().slice(1)).toEqual(['skipped', 'done', 'done']);
  });

  it('leaves no error on a step that did not fail', async () => {
    await run('accelerationist', 'Beliefs', 'doc-1');
    expect(steps()[0].error).toBeUndefined();
  });
});

describe('runEnrichmentPipeline: progress and failure reporting', () => {
  it('shows the running step with the rest still pending while a step is in flight', async () => {
    let release!: () => void;
    api.updateNodeFields.mockImplementation(() => new Promise<void>(r => { release = r; }));
    const p = run('accelerationist', 'Beliefs', 'doc-1');
    await vi.waitFor(() => expect(statuses()).toEqual(['running', 'pending', 'pending', 'pending']));
    api.updateNodeFields.mockImplementation(async () => undefined);
    release();
    await p;
  });

  it('shows edge discovery as running while the model call is in flight', async () => {
    let release!: (s: string) => void;
    api.generateContent.mockImplementation((system: string) => system === 'edge-discovery-single'
      ? new Promise<string>(r => { release = r; })
      : Promise.resolve('{}'));
    const p = run();
    await vi.waitFor(() => expect(statuses()[3]).toBe('running'));
    expect(statuses().slice(0, 3)).toEqual(['skipped', 'skipped', 'done']);
    release('{"edges":[]}');
    await p;
    expect(statuses()[3]).toBe('done');
  });

  it('reports each failed step to the flight recorder with its own message and error level', async () => {
    const record = captureRecorder();
    api.updateNodeFields.mockRejectedValueOnce(new Error('e0'));
    api.getNodesByPovCategory.mockRejectedValueOnce(new Error('e1'));
    replies['attribute-extraction-single'] = new Error('e2');
    replies['edge-discovery-single'] = new Error('e3');
    await run('accelerationist', 'Beliefs', 'doc-1');
    const reported = record.mock.calls.map(c => c[0] as { type: string; component: string; level: string; message: string; error: { name: string; message: string } });
    expect(reported.map(r => r.message)).toEqual([
      'Enrichment step 0 (source linking) failed',
      'Enrichment step 1 (parent placement) failed',
      'Enrichment attribute extraction failed',
      'Enrichment edge discovery failed',
    ]);
    for (const [i, r] of reported.entries()) {
      expect(r).toMatchObject({ type: 'system.error', component: 'store', level: 'error' });
      expect(r.error).toEqual({ name: 'Error', message: `Error: e${i}` });
    }
  });

  it('names the error "Error" when the thrown value has no name', async () => {
    const record = captureRecorder();
    api.getNodesByPovCategory.mockRejectedValueOnce({ message: 'plain object' });
    await run();
    expect((record.mock.calls[0][0] as { error: { name: string } }).error.name).toBe('Error');
  });

  it('logs each mapped failure to the console with the step name', async () => {
    api.getNodesByPovCategory.mockRejectedValueOnce(new Error('x1'));
    replies['attribute-extraction-single'] = new Error('x2');
    replies['edge-discovery-single'] = new Error('x3');
    await run();
    expect(errorSpy).toHaveBeenCalledWith('[Enrichment] Parent placement failed:', expect.any(Error));
    expect(errorSpy).toHaveBeenCalledWith('[Enrichment] Attribute extraction failed:', expect.any(Error));
    expect(errorSpy).toHaveBeenCalledWith('[Enrichment] Edge discovery failed:', expect.any(Error));
  });
});

describe('runEnrichmentPipeline: step 1 (parent placement)', () => {
  const siblings = [
    { id: NODE, label: 'new', description: 'n', category: 'Beliefs' },
    { id: 'acc-beliefs-001', label: 'Parent', description: 'p', category: 'Beliefs', parent_id: null, children: [] },
  ];

  it('skips when there is no pov and never asks for siblings', async () => {
    await run('');
    expect(statuses()[1]).toBe('skipped');
    expect(api.getNodesByPovCategory).not.toHaveBeenCalled();
  });

  it('asks for siblings of the pov and category', async () => {
    await run('safetyist', 'Goals');
    expect(api.getNodesByPovCategory).toHaveBeenCalledWith('safetyist', 'Goals');
  });

  it('situations are cross-cutting: siblings are asked without a category', async () => {
    await run('situations', 'Whatever');
    expect(api.getNodesByPovCategory).toHaveBeenCalledWith('situations', undefined);
  });

  it('skips when the node has no sibling to go under (the new node itself does not count)', async () => {
    api.getNodesByPovCategory.mockResolvedValue([siblings[0]]);
    await run();
    expect(statuses()[1]).toBe('skipped');
    expect(api.loadPrompt).not.toHaveBeenCalledWith('hierarchy-placement-single');
  });

  it('places the node under a valid parent with the model relationship and rationale, then reloads the taxonomy', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = '{"action":"place","parent_id":"acc-beliefs-001","relationship":"part_of","rationale":"because"}';
    api.loadTaxonomy.mockResolvedValue({ 'acc-beliefs-001': node('Parent') });
    await run('accelerationist', 'Beliefs', undefined, 'New', 'Desc');
    expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, { parent_id: 'acc-beliefs-001', parent_relationship: 'part_of', parent_rationale: 'because' });
    expect(Object.keys(store().taxonomy)).toContain('acc-beliefs-001');
    expect(statuses()[1]).toBe('done');
  });

  it('defaults the relationship to is_a and the rationale to empty', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = '{"action":"place","parent_id":"acc-beliefs-001"}';
    await run();
    expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, { parent_id: 'acc-beliefs-001', parent_relationship: 'is_a', parent_rationale: '' });
  });

  it('reads fenced JSON with trailing commas', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = '```json\n{"action":"place","parent_id":"acc-beliefs-001",}\n```';
    await run();
    expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, expect.objectContaining({ parent_id: 'acc-beliefs-001' }));
  });

  it('ignores a parent that is not among the siblings, but the step still finishes', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = '{"action":"place","parent_id":"acc-beliefs-777"}';
    await run();
    expect(api.updateNodeFields.mock.calls.some(c => 'parent_id' in (c[1] as object))).toBe(false);
    expect(api.loadTaxonomy).not.toHaveBeenCalled();
    expect(statuses()[1]).toBe('done');
  });

  it('writes nothing when the action is not place, or place has no parent_id', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = '{"action":"none","parent_id":"acc-beliefs-001"}';
    await run();
    replies['hierarchy-placement-single'] = '{"action":"place"}';
    await run();
    expect(api.updateNodeFields.mock.calls.some(c => 'parent_id' in (c[1] as object))).toBe(false);
  });

  it('sends the new node and only the OTHER nodes to the model, with the label and description (empty when absent)', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    await run('accelerationist', 'Beliefs', undefined, 'NewLabel', 'NewDesc');
    const prompt = sentUserPrompt('hierarchy-placement-single');
    expect(prompt).toContain('NewLabel');
    expect(prompt).toContain('NewDesc');
    expect(prompt).toContain('acc-beliefs-001');
    expect(api.generateContent).toHaveBeenCalledWith('hierarchy-placement-single', expect.any(String), 'test-model');
  });

  it('records a failure with the mapped user message', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = new Error('boom 429');
    await run();
    expect(steps()[1].status).toBe('failed');
    expect(steps()[1].error).toBe(mapErrorToUserMessage(new Error('boom 429')));
    expect(errorSpy).toHaveBeenCalled();
  });

  it('records a failure when the model reply is not JSON', async () => {
    api.getNodesByPovCategory.mockResolvedValue(siblings);
    replies['hierarchy-placement-single'] = 'not json';
    await run();
    expect(steps()[1].status).toBe('failed');
  });
});

describe('runEnrichmentPipeline: step 2 (attribute extraction)', () => {
  it('stores the node attributes and reloads the taxonomy', async () => {
    replies['attribute-extraction-single'] = `{"${NODE}":{"epistemic_type":"empirical"}}`;
    api.loadTaxonomy.mockResolvedValue({ [NODE]: node('Fresh') });
    await run('skeptic', 'Goals', undefined, 'Lbl', 'Dsc');
    expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, { graph_attributes: { epistemic_type: 'empirical' } });
    expect(store().taxonomy[NODE]).toBeDefined();
    expect(statuses()[2]).toBe('done');
  });

  it('describes the node (id, label, description, pov, category) to the model', async () => {
    await run('skeptic', 'Goals', undefined, 'Lbl', 'Dsc');
    const prompt = sentUserPrompt('attribute-extraction-single');
    for (const part of [NODE, 'Lbl', 'Dsc', 'skeptic', 'Goals']) expect(prompt).toContain(part);
    expect(api.generateContent).toHaveBeenCalledWith('attribute-extraction-single', expect.any(String), 'test-model');
  });

  it('finishes without writing when the reply has no entry for this node', async () => {
    replies['attribute-extraction-single'] = '{"someone-else":{"a":1}}';
    await run();
    expect(api.updateNodeFields.mock.calls.some(c => 'graph_attributes' in (c[1] as object))).toBe(false);
    expect(statuses()[2]).toBe('done');
  });

  it('records a failure with the mapped message and goes on to edge discovery', async () => {
    replies['attribute-extraction-single'] = new Error('quota exceeded');
    await run();
    expect(steps()[2].status).toBe('failed');
    expect(steps()[2].error).toBe(mapErrorToUserMessage(new Error('quota exceeded')));
    expect(statuses()[3]).toBe('done');
  });
});

describe('runEnrichmentPipeline: step 3 (edge discovery)', () => {
  beforeEach(() => {
    useStore.setState({
      taxonomy: { [NODE]: node('Self', { graph_attributes: { epistemic_type: 'normative' } }), 'saf-beliefs-001': node('Safe One'), 'skp-beliefs-001': node('Skeptic One') } as never,
    });
  });
  const edge = (over: Record<string, unknown>) => ({ type: 'supports', target: 'saf-beliefs-001', bidirectional: false, confidence: 0.9, rationale: 'r', strength: 'strong', ...over });

  it('persists valid edges once, shaped with source, model and the model fields', async () => {
    replies['edge-discovery-single'] = JSON.stringify({ source_node_id: NODE, edges: [edge({ bidirectional: true, rationale: 'why', type: 'contradicts', strength: 'weak' })] });
    await run();
    expect(api.persistEdges).toHaveBeenCalledTimes(1);
    expect(api.persistEdges).toHaveBeenCalledWith([
      { source: NODE, target: 'saf-beliefs-001', type: 'contradicts', bidirectional: true, confidence: 0.9, rationale: 'why', model: 'test-model', strength: 'weak' },
    ]);
    expect(statuses()[3]).toBe('done');
  });

  it('keeps confidence 0.5 and drops 0.49, unknown targets and the node itself', async () => {
    replies['edge-discovery-single'] = JSON.stringify({ edges: [
      edge({ target: 'saf-beliefs-001', confidence: 0.5 }),
      edge({ target: 'skp-beliefs-001', confidence: 0.49 }),
      edge({ target: 'acc-beliefs-555', confidence: 0.99 }),
      edge({ target: NODE, confidence: 0.99 }),
    ] });
    await run();
    const sent = api.persistEdges.mock.calls[0][0] as Array<{ target: string }>;
    expect(sent.map(e => e.target)).toEqual(['saf-beliefs-001']);
  });

  it('does not persist when no edge survives or the reply has no edges list', async () => {
    replies['edge-discovery-single'] = JSON.stringify({ edges: [edge({ confidence: 0.1 })] });
    await run();
    replies['edge-discovery-single'] = '{}';
    await run();
    expect(api.persistEdges).not.toHaveBeenCalled();
    expect(statuses()[3]).toBe('done');
  });

  it('records a failure with the mapped message', async () => {
    replies['edge-discovery-single'] = new Error('network down');
    await run();
    expect(steps()[3].status).toBe('failed');
    expect(steps()[3].error).toBe(mapErrorToUserMessage(new Error('network down')));
  });

  it('records a failure when persisting throws', async () => {
    replies['edge-discovery-single'] = JSON.stringify({ edges: [edge({})] });
    api.persistEdges.mockRejectedValueOnce(new Error('cannot write'));
    await run();
    expect(steps()[3].status).toBe('failed');
  });

  it('gives the model the source node (with its graph attributes) and every other node when there are no embeddings', async () => {
    replies['edge-discovery-single'] = '{"edges":[]}';
    await run('accelerationist', 'Beliefs', undefined, 'SrcLabel', 'SrcDesc');
    const prompt = sentUserPrompt('edge-discovery-single');
    for (const part of [NODE, 'SrcLabel', 'SrcDesc', 'accelerationist', 'normative', 'saf-beliefs-001', 'skp-beliefs-001']) expect(prompt).toContain(part);
    expect(prompt).not.toContain('Self description');
    expect(api.computeQueryEmbedding).not.toHaveBeenCalled();
    expect(api.generateContent).toHaveBeenCalledWith('edge-discovery-single', expect.any(String), 'test-model');
  });

  it('gives an empty label and description when none are passed', async () => {
    await run();
    expect(api.generateContent.mock.calls.find(c => c[0] === 'edge-discovery-single')).toBeDefined();
    expect(sentUserPrompt('edge-discovery-single')).toContain('Label: \n');
  });

  describe('embedding pre-filter', () => {
    // 50 accelerationist nodes ranked best, then 5 safetyist, 2 skeptic, 1 situation, all in the embedding cache.
    function seed(): void {
      const taxonomy: Record<string, unknown> = { [NODE]: node('Self') };
      const cache = new Map<string, number[]>([[NODE, [1, 0]]]);
      const add = (id: string, score: number) => { taxonomy[id] = node(id); cache.set(id, [score, Math.sqrt(1 - score * score)]); };
      for (let i = 1; i <= 50; i++) add(`acc-beliefs-${String(i).padStart(3, '0')}`, 0.99 - i * 0.001);
      for (let i = 1; i <= 5; i++) add(`saf-beliefs-${String(i).padStart(3, '0')}`, 0.5 - i * 0.01);
      for (let i = 1; i <= 2; i++) add(`skp-beliefs-${String(i).padStart(3, '0')}`, 0.4 - i * 0.01);
      add('sit-001', 0.3);
      useStore.setState({ taxonomy: taxonomy as never, embeddingCache: cache });
    }
    const candidateIds = (): string[] => (sentUserPrompt('edge-discovery-single').match(/^ {2}((?:acc|saf|skp|sit)-[\w-]+) \[/gm) ?? []).map(l => l.trim().split(' ')[0]);

    it('takes the 40 most similar, then tops up each other pov to 4 (never the source pov, never the node itself)', async () => {
      seed();
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run('accelerationist', 'Beliefs', undefined, 'L', 'D');
      const ids = candidateIds();
      const acc = ids.filter(i => i.startsWith('acc-'));
      expect(acc.length).toBe(40);
      expect(acc).toContain('acc-beliefs-001');
      expect(acc).toContain('acc-beliefs-040');
      expect(acc).not.toContain('acc-beliefs-041');
      expect(ids).not.toContain(NODE);
      expect(ids.filter(i => i.startsWith('saf-')).sort()).toEqual(['saf-beliefs-001', 'saf-beliefs-002', 'saf-beliefs-003', 'saf-beliefs-004']);
      expect(ids.filter(i => i.startsWith('skp-')).sort()).toEqual(['skp-beliefs-001', 'skp-beliefs-002']);
      expect(ids).toContain('sit-001');
      expect(ids.length).toBe(47);
    });

    it('adds nothing for povs the top 40 already cover well enough', async () => {
      const taxonomy: Record<string, unknown> = { [NODE]: node('Self') };
      const cache = new Map<string, number[]>([[NODE, [1, 0]]]);
      const add = (id: string, score: number) => { taxonomy[id] = node(id); cache.set(id, [score, Math.sqrt(1 - score * score)]); };
      const pad = (n: number) => String(n).padStart(3, '0');
      for (let i = 1; i <= 35; i++) add(`acc-beliefs-${pad(i)}`, 0.99 - i * 0.001);
      for (let i = 1; i <= 5; i++) add(`saf-beliefs-${pad(i)}`, 0.9 - i * 0.001);
      for (let i = 36; i <= 40; i++) add(`acc-beliefs-${pad(i)}`, 0.8 - i * 0.001);
      add('saf-beliefs-006', 0.1);
      useStore.setState({ taxonomy: taxonomy as never, embeddingCache: cache });
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run('skeptic', 'Beliefs', undefined, 'L', 'D');
      const ids = candidateIds();
      expect(ids.length).toBe(40);
      expect(ids).not.toContain('saf-beliefs-006');
    });

    it('counts a pov already covered by the top 40 and adds nothing for it', async () => {
      seed();
      useStore.setState({ embeddingCache: new Map([...store().embeddingCache].filter(([id]) => !id.startsWith('acc-') || id <= 'acc-beliefs-003')) });
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run('safetyist', 'Beliefs', undefined, 'L', 'D');
      const ids = candidateIds();
      expect(ids.filter(i => i.startsWith('saf-')).length).toBe(5);
      expect(ids.filter(i => i.startsWith('acc-')).length).toBe(3);
    });

    it('tops up the camps of the context it is given: a topic without safetyist gets no safetyist candidates (t/1972 swap test)', async () => {
      seed();
      replies['edge-discovery-single'] = '{"edges":[]}';
      const noSaf = { ...topic, campKeys: ['accelerationist', 'skeptic'] } as unknown as typeof topic;
      store().runEnrichmentPipelineIn(noSaf, NODE, 'accelerationist', 'Beliefs', undefined, 'L', 'D');
      await settled();
      const ids = candidateIds();
      expect(ids.filter(i => i.startsWith('saf-'))).toEqual([]);
      expect(ids.filter(i => i.startsWith('skp-')).length).toBe(2);
      expect(ids).toContain('sit-001');
    });

    it('embeds "label: description" for the query', async () => {
      seed();
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run('accelerationist', 'Beliefs', undefined, 'Lab', 'Desc');
      expect(api.computeQueryEmbedding).toHaveBeenCalledWith('Lab: Desc');
    });

    it('embeds ": " when label and description are absent', async () => {
      seed();
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run();
      expect(api.computeQueryEmbedding).toHaveBeenCalledWith(': ');
    });

    it('loads the embeddings file when the cache is empty and keeps them in the store', async () => {
      useStore.setState({ taxonomy: { [NODE]: node('Self'), 'saf-beliefs-001': node('Safe') } as never });
      api.loadEmbeddings.mockResolvedValue({ 'saf-beliefs-001': [1, 0] });
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run();
      expect(store().embeddingCache.get('saf-beliefs-001')).toEqual([1, 0]);
      expect(api.computeQueryEmbedding).toHaveBeenCalled();
    });

    it('does not reload embeddings that are already cached', async () => {
      seed();
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run();
      expect(api.loadEmbeddings).not.toHaveBeenCalled();
    });

    it('treats an empty or null embeddings file as no embeddings (all nodes go to the model)', async () => {
      api.loadEmbeddings.mockResolvedValue(null);
      await run();
      expect(api.computeQueryEmbedding).not.toHaveBeenCalled();
      expect(candidateIds().sort()).toEqual(['saf-beliefs-001', 'skp-beliefs-001']);
    });

    it('falls back to the first 80 nodes when the embedding lookup fails, silently', async () => {
      const taxonomy: Record<string, unknown> = { [NODE]: node('Self') };
      for (let i = 1; i <= 90; i++) taxonomy[`acc-beliefs-${String(i).padStart(3, '0')}`] = node(`n${i}`);
      useStore.setState({ taxonomy: taxonomy as never });
      api.loadEmbeddings.mockRejectedValue(new Error('no file'));
      replies['edge-discovery-single'] = '{"edges":[]}';
      await run();
      const ids = candidateIds();
      expect(ids.length).toBe(80);
      expect(ids[0]).toBe('acc-beliefs-001');
      expect(statuses()[3]).toBe('done');
    });
  });
});

describe('addToTaxonomy', () => {
  const interpretations = { accelerationist: 'a', safetyist: 's', skeptic: 'k' };
  const add = (over: { docId?: string; conceptIndex?: number; interp?: typeof interpretations } = {}) =>
    store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc', over.interp, over.docId, over.conceptIndex);
  const flush = () => vi.waitFor(() => { expect(statuses().length).toBe(4); expect(statuses().every(s => s !== 'pending' && s !== 'running')).toBe(true); });

  describe('creation', () => {
    it('creates the node with every argument and returns the IPC result', async () => {
      const result = await add({ docId: 'doc-1', conceptIndex: 3, interp: interpretations });
      expect(api.addTaxonomyNode).toHaveBeenCalledWith({ pov: 'accelerationist', category: 'Beliefs', label: 'My Label', description: 'My Desc', interpretations, docId: 'doc-1', conceptIndex: 3 });
      expect(result).toEqual({ success: true, nodeId: NODE });
    });

    it('reloads the taxonomy and the document summary into the store, keeping other summaries', async () => {
      useStore.setState({ summaries: { other: { id: 'other' } } as never });
      api.loadTaxonomy.mockResolvedValue({ [NODE]: node('Created') });
      api.loadSummary.mockResolvedValue({ id: 'doc-1', fresh: true });
      await add({ docId: 'doc-1' });
      expect(api.loadSummary).toHaveBeenCalledWith('doc-1');
      expect(store().taxonomy[NODE]).toBeDefined();
      expect(store().summaries['doc-1']).toEqual({ id: 'doc-1', fresh: true });
      expect(store().summaries.other).toEqual({ id: 'other' });
      await flush();
    });

    it('updates only the taxonomy when the summary is missing', async () => {
      api.loadTaxonomy.mockResolvedValue({ [NODE]: node('Created') });
      api.loadSummary.mockResolvedValue(null);
      await add({ docId: 'doc-1' });
      expect(store().taxonomy[NODE]).toBeDefined();
      expect(store().summaries['doc-1']).toBeUndefined();
      await flush();
    });

    it('updates only the taxonomy and never loads a summary without a docId', async () => {
      api.loadTaxonomy.mockResolvedValue({ [NODE]: node('Created') });
      await add();
      expect(api.loadSummary).not.toHaveBeenCalled();
      expect(store().taxonomy[NODE]).toBeDefined();
      await flush();
    });

    it('clears the embedding cache after a creation so the next search reloads it', async () => {
      useStore.setState({ embeddingCache: new Map([['x', [0, 1]]]) });
      api.computeQueryEmbedding.mockResolvedValue([1, 0]);
      await add();
      expect(store().embeddingCache.size).toBe(0);
      await flush();
    });

    it('starts the enrichment pipeline in the background for the new node, without waiting for it', async () => {
      let release!: () => void;
      api.updateNodeFields.mockImplementation(() => new Promise<void>(r => { release = r; }));
      const result = await add({ docId: 'doc-1' });
      expect(result.success).toBe(true);
      expect(store().enrichment.get(NODE)?.steps.map(s => s.status)).not.toEqual(['done', 'done', 'done', 'done']);
      release();
      api.updateNodeFields.mockImplementation(async () => undefined);
      await vi.waitFor(() => expect(statuses()[0]).toBe('done'));
      await flush();
    });

    it('passes pov, category, docId, label and description to the pipeline', async () => {
      replies['attribute-extraction-single'] = '{}';
      await add({ docId: 'doc-9' });
      await flush();
      expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, { source_refs: ['doc-9'] });
      expect(api.getNodesByPovCategory).toHaveBeenCalledWith('accelerationist', 'Beliefs');
      const prompt = sentUserPrompt('attribute-extraction-single');
      expect(prompt).toContain('My Label');
      expect(prompt).toContain('My Desc');
    });

    it('returns a failed result untouched and does nothing else', async () => {
      api.addTaxonomyNode.mockResolvedValue({ success: false, nodeId: '', error: 'duplicate id' });
      const result = await add({ docId: 'doc-1' });
      expect(result).toEqual({ success: false, nodeId: '', error: 'duplicate id' });
      expect(api.loadTaxonomy).not.toHaveBeenCalled();
      expect(store().enrichment.size).toBe(0);
    });

    it('keeps the embedding cache when creation fails', async () => {
      useStore.setState({ embeddingCache: new Map([['x', [0, 1]]]) });
      api.computeQueryEmbedding.mockResolvedValue([0, 1]);
      api.addTaxonomyNode.mockResolvedValue({ success: false, nodeId: '' });
      await add();
      expect(store().embeddingCache.size).toBe(1);
    });
  });

  describe('semantic dedup', () => {
    it('uses the existing node when a near-duplicate is found, creating nothing', async () => {
      useStore.setState({ taxonomy: { 'saf-beliefs-010': node('Existing') } as never, embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
      api.computeQueryEmbedding.mockResolvedValue([0.99, Math.sqrt(1 - 0.99 * 0.99)]);
      const result = await add({ docId: 'doc-1' });
      expect(result).toEqual({ success: true, nodeId: 'saf-beliefs-010' });
      expect(api.addTaxonomyNode).not.toHaveBeenCalled();
      expect(api.loadTaxonomy).not.toHaveBeenCalled();
      expect(store().enrichment.size).toBe(0);
      expect(api.computeQueryEmbedding).toHaveBeenCalledWith('My Label: My Desc');
      expect(api.loadEmbeddings).not.toHaveBeenCalled();
    });

    it('logs the label, the existing node label, its id and the score', async () => {
      useStore.setState({ taxonomy: { 'saf-beliefs-010': node('Existing') } as never, embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
      api.computeQueryEmbedding.mockResolvedValue([1, 0]);
      await add();
      const line = String(logSpy.mock.calls[0][0]);
      expect(line).toContain('"My Label"');
      expect(line).toContain('"Existing"');
      expect(line).toContain('saf-beliefs-010');
      expect(line).toContain('score 1.000');
      expect(line).toMatch(/\(saf-beliefs-010, score 1\.000\)\. Using existing node\.$/);
      expect(line).toMatch(/^\[addToTaxonomy\] Semantic near-duplicate detected: /);
    });

    it('logs the id when the matched node is not in the taxonomy', async () => {
      useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
      api.computeQueryEmbedding.mockResolvedValue([1, 0]);
      await add();
      expect(String(logSpy.mock.calls[0][0])).toContain('≈ "saf-beliefs-010"');
    });

    it('creates the node when the best match is below the 0.85 threshold', async () => {
      useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
      api.computeQueryEmbedding.mockResolvedValue([0.8, 0.6]);
      const result = await add();
      expect(api.addTaxonomyNode).toHaveBeenCalled();
      expect(result.nodeId).toBe(NODE);
      await flush();
    });

    it('picks the single best match among several', async () => {
      useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [0.9, 0.436]], ['saf-beliefs-011', [1, 0]]]) });
      api.computeQueryEmbedding.mockResolvedValue([1, 0]);
      expect((await add()).nodeId).toBe('saf-beliefs-011');
    });

    it('loads the embeddings file when the cache is empty, stores it, and dedups against it', async () => {
      api.loadEmbeddings.mockResolvedValue({ 'saf-beliefs-010': [1, 0] });
      api.computeQueryEmbedding.mockResolvedValue([1, 0]);
      const result = await add();
      expect(result.nodeId).toBe('saf-beliefs-010');
      expect(store().embeddingCache.get('saf-beliefs-010')).toEqual([1, 0]);
    });

    it('an empty embeddings file leaves the cache in the store untouched (no notification, same Map)', async () => {
      const before = store().embeddingCache;
      api.loadEmbeddings.mockResolvedValue({});
      api.addTaxonomyNode.mockResolvedValue({ success: false, nodeId: '' });
      let notified = 0;
      const unsubscribe = useStore.subscribe(() => { notified++; });
      await add();
      unsubscribe();
      expect(notified).toBe(0);
      expect(store().embeddingCache).toBe(before);
    });

    it('skips the check (no embedding computed) when the file is empty or null', async () => {
      api.loadEmbeddings.mockResolvedValue({});
      await add();
      api.loadEmbeddings.mockResolvedValue(null);
      await add();
      expect(api.computeQueryEmbedding).not.toHaveBeenCalled();
      expect(api.addTaxonomyNode).toHaveBeenCalledTimes(2);
      expect(warnSpy).not.toHaveBeenCalled();
      await flush();
    });

    it('proceeds with creation, and warns, when the dedup check fails', async () => {
      const record = captureRecorder();
      useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
      api.computeQueryEmbedding.mockRejectedValue(new Error('python missing'));
      const result = await add();
      expect(result).toEqual({ success: true, nodeId: NODE });
      expect(warnSpy).toHaveBeenCalledWith('[addToTaxonomy] Semantic dedup check failed, proceeding with creation:', expect.any(Error));
      expect(record).toHaveBeenCalledWith({
        type: 'system.error', component: 'store', level: 'warn',
        message: 'Semantic dedup check failed, proceeding with taxonomy node creation',
        error: { name: 'Error', message: 'Error: python missing' },
      });
      await flush();
    });

    it('proceeds with creation when loading the embeddings file fails', async () => {
      api.loadEmbeddings.mockRejectedValue(new Error('unreadable'));
      expect((await add()).success).toBe(true);
      expect(warnSpy).toHaveBeenCalled();
      await flush();
    });
  });
});

// Review of t/1643 (RefactorerComplex, t/1643#5): what a caller or a store subscriber can see BEFORE the first await,
// the order of IPC calls, and the exact sequence of store notifications. Pinned on the original code.
describe('observable timing and ordering', () => {
  const stepStates = (): string => statuses().join(',');

  describe('before the first await (synchronous prefix)', () => {
    it('without docId and pov, steps 0 and 1 are already skipped and step 2 is running, with its prompt requested', async () => {
      const p = run('');
      expect(stepStates()).toBe('skipped,skipped,running,pending');
      expect(api.loadPrompt).toHaveBeenCalledWith('attribute-extraction-single');
      expect(api.getNodesByPovCategory).not.toHaveBeenCalled();
      await p;
    });

    it('with a docId, step 0 is running with the update already sent and nothing else has started', async () => {
      const p = run('accelerationist', 'Beliefs', 'doc-1');
      expect(stepStates()).toBe('running,pending,pending,pending');
      expect(api.updateNodeFields).toHaveBeenCalledWith(NODE, { source_refs: ['doc-1'] });
      expect(api.getNodesByPovCategory).not.toHaveBeenCalled();
      await p;
    });

    it('with a pov but no docId, step 0 is skipped and step 1 is running with the sibling request already sent', async () => {
      const p = run('accelerationist');
      expect(stepStates()).toBe('skipped,running,pending,pending');
      expect(api.getNodesByPovCategory).toHaveBeenCalledWith('accelerationist', 'Beliefs');
      await p;
    });

    it('the enrichment entry exists, all pending, as soon as the call starts', async () => {
      const seen: string[] = [];
      const unsubscribe = useStore.subscribe(s => { const e = s.enrichment.get(NODE); if (e && seen.length === 0) seen.push(e.steps.map(x => x.status).join(',')); });
      const p = run('accelerationist', 'Beliefs', 'doc-1');
      unsubscribe();
      expect(seen).toEqual(['pending,pending,pending,pending']);
      await p;
    });

    it('addToTaxonomy asks for the query embedding at once when the cache is already loaded', async () => {
      useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [0, 1]]]) });
      const p = store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc');
      expect(api.computeQueryEmbedding).toHaveBeenCalledWith('My Label: My Desc');
      expect(api.loadEmbeddings).not.toHaveBeenCalled();
      await p;
      await vi.waitFor(() => expect(statuses().length).toBe(4));
      await vi.waitFor(() => expect(statuses().every(s => s !== 'pending' && s !== 'running')).toBe(true));
    });

    it('addToTaxonomy loads the embeddings file at once, and asks for no query embedding yet, when the cache is empty', async () => {
      let release!: (v: unknown) => void;
      api.loadEmbeddings.mockImplementation(() => new Promise(r => { release = r; }));
      const p = store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc');
      expect(api.loadEmbeddings).toHaveBeenCalledTimes(1);
      expect(api.computeQueryEmbedding).not.toHaveBeenCalled();
      api.loadEmbeddings.mockImplementation(async () => ({}));
      release({});
      await p;
      await vi.waitFor(() => expect(statuses().length).toBe(4));
      await vi.waitFor(() => expect(statuses().every(s => s !== 'pending' && s !== 'running')).toBe(true));
    });
  });

  describe('order of IPC calls', () => {
    it('a full run with a docId, a pov, siblings and embeddings calls the IPC in the original order', async () => {
      useStore.setState({ taxonomy: { [NODE]: node('Self'), 'saf-beliefs-001': node('Safe') } as never });
      api.getNodesByPovCategory.mockResolvedValue([{ id: NODE, label: 'n', description: 'n', category: 'Beliefs' }, { id: 'acc-beliefs-001', label: 'P', description: 'p', category: 'Beliefs' }]);
      api.loadEmbeddings.mockResolvedValue({ 'saf-beliefs-001': [1, 0] });
      api.loadTaxonomy.mockResolvedValue({ [NODE]: node('Self'), 'saf-beliefs-001': node('Safe') });
      const order: string[] = [];
      for (const name of ['updateNodeFields', 'getNodesByPovCategory', 'loadPrompt', 'generateContent', 'loadTaxonomy', 'loadEmbeddings', 'computeQueryEmbedding', 'persistEdges'] as const) {
        const inner = api[name].getMockImplementation() as (...a: unknown[]) => unknown;
        api[name].mockImplementation((...args: unknown[]) => { order.push(name === 'loadPrompt' || name === 'generateContent' ? `${name}:${String(args[0]).slice(0, 10)}` : name); return inner(...args); });
      }
      replies['hierarchy-placement-single'] = '{"action":"place","parent_id":"acc-beliefs-001"}';
      replies['attribute-extraction-single'] = `{"${NODE}":{"a":1}}`;
      replies['edge-discovery-single'] = '{"edges":[{"type":"supports","target":"saf-beliefs-001","bidirectional":false,"confidence":0.9,"rationale":"r"}]}';
      await run('accelerationist', 'Beliefs', 'doc-1', 'L', 'D');
      expect(order).toEqual([
        'updateNodeFields',
        'getNodesByPovCategory', 'loadPrompt:hierarchy-', 'generateContent:hierarchy-', 'updateNodeFields', 'loadTaxonomy',
        'loadPrompt:attribute-', 'generateContent:attribute-', 'updateNodeFields', 'loadTaxonomy',
        'loadEmbeddings', 'computeQueryEmbedding', 'loadPrompt:edge-disco', 'generateContent:edge-disco', 'persistEdges',
      ]);
    });
  });

  describe('store notifications', () => {
    const snapshot = (): string => {
      const s = store();
      return `tax=${NODE in s.taxonomy} sum=${'doc-1' in s.summaries} cache=${s.embeddingCache.size} enr=${s.enrichment.has(NODE) ? statuses().join('/') : 'none'}`;
    };

    it('the enrichment progress notifies once per step transition, starting with every step pending', async () => {
      const seen: string[] = [];
      const unsubscribe = useStore.subscribe(s => { const e = s.enrichment.get(NODE); const line = e?.steps.map(x => x.status).join(','); if (line && seen[seen.length - 1] !== line) seen.push(line); });
      replies['attribute-extraction-single'] = `{"${NODE}":{"a":1}}`;
      await run('accelerationist', 'Beliefs', 'doc-1');
      unsubscribe();
      expect(seen).toEqual([
        'pending,pending,pending,pending',
        'running,pending,pending,pending', 'done,pending,pending,pending',
        'done,running,pending,pending', 'done,skipped,pending,pending',
        'done,skipped,running,pending', 'done,skipped,done,pending',
        'done,skipped,done,running', 'done,skipped,done,done',
      ]);
    });

    it('creating a node notifies in order: taxonomy and summary, cache reset, enrichment start, then steps', async () => {
      useStore.setState({ embeddingCache: new Map([['x', [0, 1]]]) });
      api.computeQueryEmbedding.mockResolvedValue([1, 0]);
      api.loadTaxonomy.mockResolvedValue({ [NODE]: node('Created') });
      api.loadSummary.mockResolvedValue({ id: 'doc-1' });
      const seen: string[] = [];
      const unsubscribe = useStore.subscribe(() => { const line = snapshot(); if (seen[seen.length - 1] !== line) seen.push(line); });
      await store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc', undefined, 'doc-1');
      await vi.waitFor(() => expect(statuses().every(s => s !== 'pending' && s !== 'running')).toBe(true));
      unsubscribe();
      expect(seen.slice(0, 4)).toEqual([
        'tax=true sum=true cache=1 enr=none',
        'tax=true sum=true cache=0 enr=none',
        'tax=true sum=true cache=0 enr=pending/pending/pending/pending',
        'tax=true sum=true cache=0 enr=running/pending/pending/pending',
      ]);
    });
  });
});

// Review of t/1643 (RefactorerComplex, t/1643#8): error boundaries around the skip updates, and where each
// continuation runs relative to other queued microtasks. Pinned on the original code.
describe('error boundaries and microtask interleaving', () => {
  describe('a store subscriber that throws on a skip update', () => {
    const throwOnce = (match: (statuses: string[]) => boolean): (() => void) => {
      let thrown = false;
      return useStore.subscribe(s => {
        const e = s.enrichment.get(NODE);
        if (!thrown && e && match(e.steps.map(x => x.status))) { thrown = true; throw new Error('subscriber boom'); }
      });
    };

    it('step 0: is reported as a failed step with the raw error, and the pipeline goes on', async () => {
      const record = captureRecorder();
      const unsubscribe = throwOnce(s => s[0] === 'skipped');
      await run('accelerationist');
      unsubscribe();
      expect(steps()[0].status).toBe('failed');
      expect(steps()[0].error).toBe('Error: subscriber boom');
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: 'Enrichment step 0 (source linking) failed' }));
      expect(statuses().slice(1)).toEqual(['skipped', 'done', 'done']);
    });

    it('step 1: is reported as a failed step with the mapped message, and the pipeline goes on', async () => {
      const record = captureRecorder();
      const unsubscribe = throwOnce(s => s[1] === 'skipped');
      await run('');
      unsubscribe();
      expect(steps()[1].status).toBe('failed');
      expect(steps()[1].error).toBe(mapErrorToUserMessage(new Error('subscriber boom')));
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: 'Enrichment step 1 (parent placement) failed' }));
      expect(errorSpy).toHaveBeenCalledWith('[Enrichment] Parent placement failed:', expect.any(Error));
      expect(statuses().filter((_, i) => i !== 1)).toEqual(['skipped', 'done', 'done']);
    });
  });

  describe('a continuation runs before microtasks queued after the awaited promise settled', () => {
    it('addToTaxonomy creates the node right after an empty embeddings read', async () => {
      const order: string[] = [];
      let release!: (v: unknown) => void;
      api.loadEmbeddings.mockImplementation(() => new Promise(r => { release = r; }));
      api.addTaxonomyNode.mockImplementation(async () => { order.push('addTaxonomyNode'); return { success: false, nodeId: '' }; });
      const p = store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc');
      release({});
      queueMicrotask(() => order.push('marker'));
      await p;
      expect(order).toEqual(['addTaxonomyNode', 'marker']);
    });

    it('addToTaxonomy returns the existing node right after the query embedding arrives', async () => {
      const order: string[] = [];
      useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
      let release!: (v: number[]) => void;
      api.computeQueryEmbedding.mockImplementation(() => new Promise<number[]>(r => { release = r; }));
      const p = store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc').then(() => order.push('resolved'));
      release([1, 0]);
      queueMicrotask(() => order.push('marker'));
      await p;
      await Promise.resolve();
      expect(order[0]).toBe('marker');
      expect(order).toContain('resolved');
    });

    it('step 1 starts in the same continuation that finishes step 0', async () => {
      const order: string[] = [];
      let release!: () => void;
      api.updateNodeFields.mockImplementation(() => new Promise<void>(r => { release = r; }));
      api.getNodesByPovCategory.mockImplementation(async () => { order.push('getNodes'); return []; });
      const p = run('accelerationist', 'Beliefs', 'doc-1');
      api.updateNodeFields.mockImplementation(async () => undefined);
      release();
      queueMicrotask(() => order.push('marker'));
      await p;
      expect(order.slice(0, 2)).toEqual(['getNodes', 'marker']);
    });

    it('step 2 starts in the same continuation that finishes step 1 when there is no sibling', async () => {
      const order: string[] = [];
      let release!: (v: unknown[]) => void;
      api.getNodesByPovCategory.mockImplementation(() => new Promise<unknown[]>(r => { release = r; }));
      api.loadPrompt.mockImplementation(async (name: string) => { order.push(`loadPrompt:${name.slice(0, 9)}`); return name; });
      const p = run('accelerationist');
      release([]);
      queueMicrotask(() => order.push('marker'));
      await p;
      expect(order.slice(0, 2)).toEqual(['loadPrompt:attribute', 'marker']);
    });

    it('the edge step asks for the model prompt in the continuation of an empty embeddings read', async () => {
      const order: string[] = [];
      useStore.setState({ taxonomy: { [NODE]: node('Self'), 'saf-beliefs-001': node('Safe') } as never });
      let release!: (v: unknown) => void;
      api.loadEmbeddings.mockImplementation(() => new Promise(r => { release = r; }));
      api.loadPrompt.mockImplementation(async (name: string) => { if (name === 'edge-discovery-single') order.push('edgePrompt'); return name; });
      const p = run();
      await vi.waitFor(() => expect(api.loadEmbeddings).toHaveBeenCalled());
      release({});
      queueMicrotask(() => order.push('marker'));
      await p;
      expect(order).toEqual(['edgePrompt', 'marker']);
    });
  });
});

// Mutation survivors closed (t/1643#18, Quality t/1643#16 rule 4): fallbacks and guards that no test observed yet.
// All of these pass on the ORIGINAL source as well.
describe('fallbacks and guards observed by the mutation gate', () => {
  const nameless = { message: 'no name on this thrown value' };

  it('every failure report names a nameless thrown value "Error" (steps 0, 2, 3 and the dedup check)', async () => {
    const record = captureRecorder();
    api.updateNodeFields.mockRejectedValueOnce(nameless);
    api.generateContent.mockImplementation(async (system: string) => {
      if (system === 'attribute-extraction-single' || system === 'edge-discovery-single') throw nameless;
      return '{}';
    });
    await run('accelerationist', 'Beliefs', 'doc-1');
    const messages = record.mock.calls.map(c => (c[0] as { message: string }).message);
    expect(messages).toEqual([
      'Enrichment step 0 (source linking) failed',
      'Enrichment attribute extraction failed',
      'Enrichment edge discovery failed',
    ]);
    for (const c of record.mock.calls) expect((c[0] as { error: { name: string } }).error.name).toBe('Error');

    record.mockClear();
    useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
    api.computeQueryEmbedding.mockRejectedValue(nameless);
    await store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc');
    expect((record.mock.calls[0][0] as { error: { name: string }; level: string }).error.name).toBe('Error');
    expect((record.mock.calls[0][0] as { level: string }).level).toBe('warn');
  });

  it('a node whose id has no known prefix is shown to the model as a "situations" node', async () => {
    useStore.setState({ taxonomy: { [NODE]: node('Self'), 'zzz-001': node('Odd') } as never });
    replies['edge-discovery-single'] = '{"edges":[]}';
    await run();
    expect(sentUserPrompt('edge-discovery-single')).toContain('  zzz-001 [situations/Beliefs]');
  });

  it('a best match below the threshold creates the node without any warning', async () => {
    useStore.setState({ embeddingCache: new Map([['saf-beliefs-010', [1, 0]]]) });
    api.computeQueryEmbedding.mockResolvedValue([0.5, Math.sqrt(0.75)]);
    api.addTaxonomyNode.mockResolvedValue({ success: false, nodeId: '' });
    await store().addToTaxonomyIn(topic, 'accelerationist', 'Beliefs', 'My Label', 'My Desc');
    expect(api.addTaxonomyNode).toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('tops up the accelerationist pov to 4 when another pov is the source and it is missing from the top 40', async () => {
    const taxonomy: Record<string, unknown> = { [NODE]: node('Self') };
    const cache = new Map<string, number[]>([[NODE, [1, 0]]]);
    const add = (id: string, score: number) => { taxonomy[id] = node(id); cache.set(id, [score, Math.sqrt(1 - score * score)]); };
    const pad = (n: number) => String(n).padStart(3, '0');
    for (let i = 1; i <= 45; i++) add(`saf-beliefs-${pad(i)}`, 0.99 - i * 0.001);
    for (let i = 1; i <= 6; i++) add(`acc-beliefs-${pad(i)}`, 0.3 - i * 0.01);
    useStore.setState({ taxonomy: taxonomy as never, embeddingCache: cache });
    replies['edge-discovery-single'] = '{"edges":[]}';
    await run('skeptic', 'Beliefs', undefined, 'L', 'D');
    const ids = (sentUserPrompt('edge-discovery-single').match(/^ {2}((?:acc|saf|skp|sit)-[\w-]+) \[/gm) ?? []).map(l => l.trim().split(' ')[0]);
    expect(ids.filter(i => i.startsWith('saf-')).length).toBe(40);
    expect(ids.filter(i => i.startsWith('acc-')).sort()).toEqual(['acc-beliefs-001', 'acc-beliefs-002', 'acc-beliefs-003', 'acc-beliefs-004']);
  });
});
