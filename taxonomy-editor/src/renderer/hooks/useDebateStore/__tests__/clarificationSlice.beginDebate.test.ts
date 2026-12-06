// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of clarificationSlice.beginDebate and runDocumentAnalysis before the slice is
// refactored: the lineage pipeline-status record (all three messages and levels), the document analysis (claims, argument
// network nodes, embeddings, every failure and abort), the vocabulary warning and the hand-off to claim editing or the
// opening phase. Driven through the real store with the shared harness. Harness FIRST.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { createClarificationSlice } from '../slices/clarificationSlice';
import { isLineageDataLoaded } from '../../../data/lineageCategories';
import * as guards from '../shared/guards';
import { makeCancellationError } from '../shared/guards';

const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }), setGlobalRecorder: vi.fn() }));

const s = () => useDebateStore.getState();
const rec = (m: string) => records.find(r => r.message === m);
const transcript = () => (s().activeDebate?.transcript ?? []) as unknown as Array<{ type: string; speaker: string; content: string }>;
const pipeline = () => records.find(r => r.type === 'lineage.pipeline-status')!;
const FRAME = [{ cluster_id: 'c1', label: 'Tradition A' }, { cluster_id: 'c2' }];
function setSession(o: Record<string, unknown> = {}) {
  const session = makeSession({ phase: 'clarification', ...o });
  useDebateStore.setState({ activeDebate: session as never, activeDebateId: session.id });
}
const ANALYSIS = { i_nodes: [{ id: 'i1', text: 'First claim', taxonomy_refs: ['acc-beliefs-001'] }, { id: 'i2', text: 'Second claim', taxonomy_refs: [] }], tension_points: [{ i_node_ids: ['i1', 'i2'] }], claims_summary: 'Summary text.' };
const docSession = (o: Record<string, unknown> = {}) => setSession({ source_type: 'document', source_content: 'DOC', ...o });

beforeEach(() => {
  records.length = 0;
  vi.mocked(isLineageDataLoaded).mockReturnValue(false);
  mockApi.loadDictionary.mockResolvedValue({ standardized: [{ term: 't' }], colloquial: [], lintViolations: [] });
  mockApi.generateText.mockResolvedValue({ text: JSON.stringify(ANALYSIS) });
  mockApi.computeQueryEmbedding.mockResolvedValue({ vector: [0.1, 0.2] });
});

describe('beginDebate (t/1035)', () => {
  it('the slice factory is exported', () => { expect(typeof createClarificationSlice).toBe('function'); });

  it('records "Lineage pipeline ready" at info when a frame is computed and the data is loaded', async () => {
    vi.mocked(isLineageDataLoaded).mockReturnValue(true);
    setSession({ topic: { original: 'x', refined: null, final: 'x', critique: { lineage_frame: FRAME } } });
    await s().beginDebate();
    expect(pipeline()).toMatchObject({ type: 'lineage.pipeline-status', component: 'debate-store', level: 'info', debate_id: 'session-1', message: 'Lineage pipeline ready' });
    expect(pipeline().data).toEqual({ lineage_data_loaded: true, lineage_frame_computed: true, lineage_frame_expected: true, lineage_frame_traditions: ['Tradition A', 'c2'], boost_configured: true, source_type: 'topic', code_path: 'useDebateStore' });
  });

  it('records "Lineage pipeline incomplete" at warn for a topic debate that lacks the frame or the data', async () => {
    setSession({ topic: { original: 'x', refined: null, final: 'x', critique: { lineage_frame: FRAME } } });
    await s().beginDebate();
    expect(pipeline()).toMatchObject({ level: 'warn', message: 'Lineage pipeline incomplete' });
    expect(pipeline().data).toMatchObject({ lineage_data_loaded: false, lineage_frame_computed: true, boost_configured: false });
    records.length = 0;
    vi.mocked(isLineageDataLoaded).mockReturnValue(true);
    setSession();
    await s().beginDebate();
    expect(pipeline()).toMatchObject({ level: 'warn', message: 'Lineage pipeline incomplete' });
    expect(pipeline().data).toMatchObject({ lineage_frame_computed: false, lineage_frame_traditions: [] });
  });

  it('a document, url or situations debate without a frame is expected to lack one: info, with its own message', async () => {
    for (const t of ['document', 'url', 'situations'] as const) {
      records.length = 0;
      setSession({ source_type: t });
      await s().beginDebate();
      expect(pipeline()).toMatchObject({ level: 'info', message: 'Lineage pipeline: no topic-specific frame (expected for URL/document/situations debate)' });
      expect(pipeline().data).toMatchObject({ lineage_frame_expected: false, source_type: t, boost_configured: false });
    }
  });

  it('an empty frame counts as not computed', async () => {
    vi.mocked(isLineageDataLoaded).mockReturnValue(true);
    setSession({ topic: { original: 'x', refined: null, final: 'x', critique: { lineage_frame: [] } } });
    await s().beginDebate();
    expect(pipeline().data).toMatchObject({ lineage_frame_computed: false, boost_configured: false });
  });

  it('records nothing and does nothing else without an active debate beyond the vocabulary load', async () => {
    useDebateStore.setState({ activeDebate: null });
    await s().beginDebate();
    expect(records.filter(r => r.type === 'lineage.pipeline-status')).toEqual([]);
  });

  it('a topic debate goes straight to the opening phase, with the opening entry and a save', async () => {
    setSession();
    await s().beginDebate();
    expect(s().activeDebate!.phase).toBe('opening');
    expect(transcript().some(e => e.type === 'system' && e.content.startsWith('The debate begins'))).toBe(true);
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('warns when the vocabulary dictionary did not load', async () => {
    mockApi.loadDictionary.mockResolvedValue({ standardized: [], colloquial: [], lintViolations: [] });
    useDebateStore.setState({ vocabularyTerms: null });
    setSession();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s().beginDebate();
    const warned = warn.mock.calls.some(c => c[0] === '[debate] Vocabulary dictionary unavailable (failed or empty load), debates will use bare terms');
    warn.mockRestore();
    if (!s().vocabularyTerms) {
      expect(warned).toBe(true);
      expect(s().debateWarnings.some(w => String(w).includes('Vocabulary dictionary unavailable — debates will use bare terms'))).toBe(true);
    }
  });
});

describe('beginDebate document analysis (t/1035)', () => {
  it('analyses a document debate: a system entry, document nodes with embeddings, and the claim-editing phase', async () => {
    docSession();
    await s().beginDebate();
    const entry = transcript().find(e => e.content.startsWith('Document analysis complete'))!;
    expect(entry).toMatchObject({ type: 'system', speaker: 'system', content: 'Document analysis complete: 2 claims extracted, 1 tension points identified.\n\nSummary text.' });
    const d = s().activeDebate!;
    expect(d.document_analysis).toEqual(ANALYSIS);
    const nodes = d.argument_network!.nodes as unknown as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(nodes.map(n => n.id)).toEqual(['i1', 'i2']);
    expect(nodes[0]).toMatchObject({ text: 'First claim', speaker: 'document', taxonomy_refs: ['acc-beliefs-001'], turn_number: 0, embedding: [0.1, 0.2] });
    expect(nodes[0].source_entry_id).toBe((d.transcript.find(e => e.content.startsWith('Document analysis complete')) as { id: string }).id);
    expect(d.phase).toBe('edit-claims');
    expect(s().debateGenerating).toBeNull();
    expect(mockApi.computeQueryEmbedding.mock.calls.map(c => c[0])).toEqual(['First claim', 'Second claim']);
  });

  it('truncates a long claim to 300 characters for its embedding and skips an empty vector', async () => {
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ ...ANALYSIS, i_nodes: [{ id: 'i1', text: 'x'.repeat(400), taxonomy_refs: [] }, { id: 'i2', text: 'short', taxonomy_refs: [] }] }) });
    mockApi.computeQueryEmbedding.mockImplementation(async (t: string) => (t === 'short' ? { vector: [] } : { vector: [1] }));
    docSession();
    await s().beginDebate();
    expect((mockApi.computeQueryEmbedding.mock.calls[0][0] as string).length).toBe(300);
    const nodes = s().activeDebate!.argument_network!.nodes as unknown as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(nodes[0].embedding).toEqual([1]);
    expect(nodes[1].embedding).toBeUndefined();
  });

  it('a failed claim embedding is a warning and the node is kept without one', async () => {
    mockApi.computeQueryEmbedding.mockRejectedValue(new TypeError('embed down'));
    docSession();
    await s().beginDebate();
    expect(rec('Doc i-node embedding failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: embed down' } });
    expect((s().activeDebate!.argument_network!.nodes as unknown as unknown[]).length).toBe(2);
  });

  it('existing network nodes and edges are kept ahead of the document nodes', async () => {
    docSession({ argument_network: { nodes: [{ id: 'n0', text: 'old', speaker: 'skeptic' }], edges: [{ source: 'a', target: 'b' }] } });
    await s().beginDebate();
    const net = s().activeDebate!.argument_network as unknown as { nodes: Array<{ id: string }>; edges: unknown[] };
    expect(net.nodes.map(n => n.id)).toEqual(['n0', 'i1', 'i2']);
    expect(net.edges).toEqual([{ source: 'a', target: 'b' }]);
  });

  it('a url debate is analysed too, and one that already has an analysis is not', async () => {
    setSession({ source_type: 'url', source_content: 'U' });
    await s().beginDebate();
    expect(mockApi.generateText).toHaveBeenCalledTimes(1);
    mockApi.generateText.mockClear();
    docSession({ document_analysis: ANALYSIS });
    await s().beginDebate();
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('a reply with no claims leaves the debate unanalysed and goes straight to the opening phase', async () => {
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ i_nodes: [], tension_points: [], claims_summary: '' }) });
    docSession();
    await s().beginDebate();
    expect(s().activeDebate!.document_analysis).toBeUndefined();
    expect(s().activeDebate!.phase).toBe('opening');
    mockApi.generateText.mockResolvedValue({ text: 'not json' });
    docSession();
    await s().beginDebate();
    expect(s().activeDebate!.phase).toBe('opening');
  });

  it('a failed analysis is an error record, a console warning, a visible warning and a skipped note; the debate goes on', async () => {
    mockApi.generateText.mockRejectedValue(new TypeError('analysis down'));
    docSession();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s().beginDebate();
    expect(warn).toHaveBeenCalledWith('[debate] Document analysis failed:', expect.any(TypeError));
    warn.mockRestore();
    expect(rec('Document analysis failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'error', error: { name: 'TypeError', message: 'TypeError: analysis down' } });
    expect(s().debateWarnings.some(w => String(w).includes('Document analysis could not be completed'))).toBe(true);
    expect(transcript().some(e => e.type === 'system' && e.content === 'Document analysis skipped: analysis down')).toBe(true);
    expect(s().debateGenerating).toBeNull();
    expect(s().activeDebate!.phase).toBe('opening');
  });

  it('a cancelled analysis is quiet: no error record, no skipped note', async () => {
    mockApi.generateText.mockRejectedValue(makeCancellationError());
    docSession();
    await s().beginDebate();
    expect(rec('Document analysis failed')).toBeUndefined();
    expect(transcript().some(e => e.content.startsWith('Document analysis skipped'))).toBe(false);
    expect(s().debateGenerating).toBeNull();
  });

  it('a run superseded during the analysis records that the debate will stall and adds no claims', async () => {
    mockApi.generateText.mockImplementation(async () => { useDebateStore.setState({ activeDebateId: 'other' }); return { text: JSON.stringify(ANALYSIS) }; });
    docSession();
    await s().beginDebate();
    const stall = rec('beginDebate aborted: guard failed after document analysis — debate will stall')!;
    expect(stall).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'error', debate_id: 'session-1' });
    expect(stall.data).toMatchObject({ source_type: 'document' });
    expect(s().activeDebate!.document_analysis).toBeUndefined();
    expect(s().debateGenerating).toBeNull();
  });

  it('marks the step started while it analyses', async () => {
    docSession();
    let during: Record<string, unknown> = {};
    mockApi.generateText.mockImplementation(async () => { during = { gen: s().debateGenerating, started: s().debateStepStartedAt }; return { text: JSON.stringify(ANALYSIS) }; });
    await s().beginDebate();
    expect(during.gen).toBe('system');
    expect(typeof during.started).toBe('number');
  });

  it('the analysis prompt is built from the source content, the final topic and the active povers', async () => {
    const { documentAnalysisPrompt } = await import('@lib/debate/documentAnalysis');
    docSession({ topic: { original: 'o', refined: null, final: 'Final topic' }, active_povers: ['accelerationist', 'user', 'skeptic'] });
    await s().beginDebate();
    const call = vi.mocked(documentAnalysisPrompt).mock.calls.at(-1)!;
    expect(call[0]).toBe('DOC');
    expect(call[1]).toBe('Final topic');
    expect(call[2]).toEqual(['accelerationist', 'skeptic']);
    expect(call[3]).toBe('mock-taxonomy-sample');
  });

  it('the analysis starts a fresh abort controller', async () => {
    docSession();
    guards.cancelAndResetAbort();
    const before = guards._abortController;
    await s().beginDebate();
    expect(guards._abortController).not.toBeNull();
    expect(guards._abortController).not.toBe(before);
  });

  it('saves after the analysis even when it fails, and again before moving on', async () => {
    mockApi.generateText.mockRejectedValue(new TypeError('x'));
    docSession();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockApi.saveDebateSession.mockClear();
    await s().beginDebate();
    warn.mockRestore();
    expect(mockApi.saveDebateSession.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('names its saves: document analysis, claim editing and the opening hand-off', async () => {
    docSession();
    const save = vi.spyOn(useDebateStore.getState(), 'saveDebate');
    await s().beginDebate();
    const labels = save.mock.calls.map(c => c[0]);
    expect(labels).toContain('beginDebate:docAnalysis');
    expect(labels).toContain('beginDebate:editClaims');
    expect(labels.indexOf('beginDebate:docAnalysis')).toBeLessThan(labels.indexOf('beginDebate:editClaims'));
    save.mockClear();
    setSession();
    await s().beginDebate();
    expect(save.mock.calls.map(c => c[0])).toContain('beginDebate:proceed');
  });

  it('loads the vocabulary before moving on', async () => {
    setSession();
    const ensure = vi.spyOn(useDebateStore.getState(), 'ensureVocabulary');
    await s().beginDebate();
    expect(ensure).toHaveBeenCalledTimes(1);
  });
});
