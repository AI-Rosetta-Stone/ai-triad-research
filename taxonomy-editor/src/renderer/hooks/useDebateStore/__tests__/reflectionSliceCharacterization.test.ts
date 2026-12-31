// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1882 (t/1576): characterization of debateReflectionSlice's apply/request/enrichment paths, written on the ORIGINAL
// before the complexity refactor, so the extraction is held to the same observable behaviour (results, taxonomy-store
// calls, recorder events, saved decisions). Complements reflectionDecisionsAndTags / reflectionTagGateStore / debateSlices.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mockApi, mockTaxonomyState, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { checkDolceCompliance } from '../../../utils/dolceCompliance';
import { resetDetailsQueue } from '../../../utils/detailsQueue';
import { saveInTurn } from '../../useTaxonomyStore/slices/fileTurns';
import type { ReflectionResult } from '../types';

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord, setEventContext: vi.fn() }),
}));

type Rec = { message: string; level: string; type: string; component?: string; data?: Record<string, unknown> };
const records = () => mockRecord.mock.calls.map(c => c[0] as Rec);
const recorded = (message: string) => records().filter(r => r.message === message);

const tax = mockTaxonomyState as Record<string, any>;

const edit = (over: Record<string, unknown> = {}) => ({
  edit_type: 'revise', node_id: 'acc-beliefs-001', category: 'Beliefs',
  current_label: 'Old', proposed_label: 'New label', current_description: 'Old desc', proposed_description: 'New desc',
  rationale: 'why', confidence: 'high', evidence_entries: ['e1'], status: 'pending', ...over,
});

function seedReflections(edits: Record<string, unknown>[], pover = 'accelerationist') {
  const result = { pover, label: pover, reflection_summary: 's', edits, new_item_proposals: [] };
  // The saved snapshot (a reflection transcript entry) is where decisions are written.
  const snapshot = { id: 'r1', timestamp: 't', type: 'reflection', speaker: 'system', content: '', taxonomy_refs: [], metadata: { reflection_results: [result] } };
  useDebateStore.setState({
    activeDebateId: 'debate-1',
    activeDebate: makeSession({ phase: 'debate', active_povers: [pover], transcript: [snapshot] }) as never,
    reflections: [result] as never,
    newItemProposalStatus: {},
  });
}

const status = (i = 0) => useDebateStore.getState().reflections[0].edits[i].status;
const savedDecision = () => {
  const entry = useDebateStore.getState().activeDebate!.transcript.filter(e => e.type === 'reflection').at(-1);
  return (entry?.metadata as { reflection_results: ReflectionResult[] } | undefined)?.reflection_results?.[0]?.edits[0]?.decision;
};

beforeEach(() => {
  mockRecord.mockClear();
  resetDetailsQueue();
  tax.saveError = null;
  tax.dirty = new Set();
  tax.validationErrors = null;
  tax.accelerationist = { nodes: [{ id: 'acc-beliefs-001', category: 'Beliefs', label: 'Old', description: 'Old desc' }] };
  tax.fixIntegrityErrors = vi.fn();
  tax.createPovNode.mockReset().mockReturnValue('new-node-id');
  tax.updatePovNode.mockClear();
  tax.save.mockClear();
  tax.loadAll.mockClear();
  mockApi.generateText.mockReset().mockResolvedValue({ text: '{}' });
  vi.mocked(checkDolceCompliance).mockReset().mockReturnValue([]);
});
afterEach(() => {
  tax.accelerationist = { nodes: [] };
  tax.safetyist = { nodes: [] };
  tax.skeptic = { nodes: [] };
});

describe('applyReflectionEdit: gates and refusals', () => {
  it('an unknown edit returns "Edit not found" with a warn record', async () => {
    seedReflections([edit()]);
    expect(await useDebateStore.getState().applyReflectionEdit('accelerationist', 5)).toEqual({ ok: false, error: 'Edit not found' });
    expect(recorded('applyReflectionEdit.result')[0]).toMatchObject({ level: 'warn', data: { ok: false, error: 'Edit not found', pover: 'accelerationist', editIndex: 5 } });
    expect(tax.updatePovNode).not.toHaveBeenCalled();
  });

  it('records applyReflectionEdit.called with the edit type, node id and whether overrides were passed', async () => {
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, { label: 'L' });
    expect(recorded('applyReflectionEdit.called')[0].data).toMatchObject({ pover: 'accelerationist', editIndex: 0, edit_type: 'revise', node_id: 'acc-beliefs-001', hasOverrides: true });
  });

  it('an unsupported-evidence edit is refused with its note, tagged refusedBy evidence, and nothing is written', async () => {
    seedReflections([edit({ evidence_supported: false, evidence_note: 'cites nothing', evidence_entries: ['x'], engagement: { injected: false } })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Unsupported by debate evidence — cites nothing. Review the rationale; apply anyway to override.', refusedBy: 'evidence' });
    expect(recorded('applyReflectionEdit.refused_unsupported_evidence')[0]).toMatchObject({ level: 'warn', type: 'state.error' });
    expect(tax.updatePovNode).not.toHaveBeenCalled();
    expect(status()).toBe('pending');
  });

  it('an unsupported edit with no note uses the default reason', async () => {
    seedReflections([edit({ evidence_supported: false })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r.error).toBe('Unsupported by debate evidence — no cited claim references this node. Review the rationale; apply anyway to override.');
  });

  it('allowUnsupportedEvidence applies it, records the override, and saves the decision as overridden [evidence]', async () => {
    seedReflections([edit({ evidence_supported: false, evidence_note: 'n' })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { allowUnsupportedEvidence: true });
    expect(r.ok).toBe(true);
    expect(recorded('applyReflectionEdit.unsupported_evidence_overridden')[0]).toMatchObject({ type: 'state.change', level: 'warn' });
    expect(status()).toBe('approved');
    expect(savedDecision()).toMatchObject({ outcome: 'overridden', overrides: ['evidence'] });
  });

  it('a supported edit with no overrides saves an applied decision and returns no note', async () => {
    seedReflections([edit({ evidence_supported: true })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r).toMatchObject({ ok: true });
    expect(r).not.toHaveProperty('note');
    expect(savedDecision()).toMatchObject({ outcome: 'applied' });
  });
});

describe('apply once (t/3030)', () => {
  it('a second approve of the same edit while the first is running is refused and writes once', async () => {
    seedReflections([edit()]);
    const apply = () => useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    const [first, second] = await Promise.all([apply(), apply()]);
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, error: 'This one is already being applied.' });
    expect(tax.save).toHaveBeenCalledTimes(1);
  });

  it('approving an edit that is already approved is refused and writes nothing more', async () => {
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    tax.save.mockClear();
    expect(await useDebateStore.getState().applyReflectionEdit('accelerationist', 0)).toEqual({ ok: false, error: 'This one was already approved or dismissed.' });
    expect(tax.save).not.toHaveBeenCalled();
  });

  it('a refused save leaves the edit free to approve again', async () => {
    seedReflections([edit()]);
    tax.saveError = 'disk full';
    expect((await useDebateStore.getState().applyReflectionEdit('accelerationist', 0)).ok).toBe(false);
    tax.saveError = null;
    expect((await useDebateStore.getState().applyReflectionEdit('accelerationist', 0)).ok).toBe(true);
  });
});

describe('applyReflectionEdit: node writes', () => {
  it('a deprecate with no text prefixes [DEPRECATED] to the current description and keeps the current label', async () => {
    seedReflections([edit({ edit_type: 'deprecate', proposed_label: '', proposed_description: '' })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-beliefs-001', { label: 'Old', description: '[DEPRECATED] Old desc' }, expect.objectContaining({ source: 'debate_reflection', reason: 'why' }));
    expect(r.enrichNodeId).toBeUndefined(); // deprecations are not enriched
  });

  it('a deprecate with explicit text writes that text', async () => {
    seedReflections([edit({ edit_type: 'deprecate' })]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.updatePovNode).toHaveBeenCalledWith('accelerationist', 'acc-beliefs-001', { label: 'New label', description: 'New desc' }, expect.anything());
  });

  it('an existing-node edit with no rationale passes reason undefined and the debate id', async () => {
    seedReflections([edit({ rationale: '' })]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.updatePovNode.mock.calls[0][3]).toEqual({ source: 'debate_reflection', debateId: 'debate-1', reason: undefined });
  });

  it('passes the left-out changes to the node update (t/3604)', async () => {
    seedReflections([edit({})]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { leftOut: ['drops X'] });
    expect(tax.updatePovNode.mock.calls[0][3]).toMatchObject({ source: 'debate_reflection', leftOut: ['drops X'] });
  });

  it.each([
    ['the first sentence was left as it was', 'A Belief that x. More.', 0],
    ['the new opening names another category', 'A Desire that x. More.', 1],
  ])('when %s, the idea moves %#: (t/3620)', async (_case, saved, moves) => {
    tax.accelerationist = { nodes: [{ id: 'acc-beliefs-001', category: 'Beliefs', description: 'A Belief that x.' }] };
    tax.movePovNodeCategory = vi.fn().mockReturnValue('acc-desires-001');
    seedReflections([edit({ category: 'Desires', proposed_description: saved })]); // the edit itself proposed a new category
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.movePovNodeCategory).toHaveBeenCalledTimes(moves);
  });

  it('an edit with no node id writes nothing and enriches nothing', async () => {
    seedReflections([edit({ node_id: null })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.updatePovNode).not.toHaveBeenCalled();
    expect(tax.save).toHaveBeenCalled();
    expect(r).toEqual({ ok: true, enrichNodeId: undefined });
  });

  it('the add path creates the node, stamps label/description/attrs/debate_refs, and returns the new id to enrich', async () => {
    seedReflections([edit({ edit_type: 'add', node_id: null, category: 'Beliefs' })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.createPovNode).toHaveBeenCalledWith('accelerationist', 'Beliefs');
    expect(tax.updatePovNode.mock.calls[0][1]).toBe('new-node-id');
    expect(tax.updatePovNode.mock.calls[0][2]).toMatchObject({ label: 'New label', description: 'New desc', debate_refs: ['debate-1'] });
    expect(r.enrichNodeId).toBe('new-node-id');
  });

  it('the add path with a null debate id stamps empty debate_refs', async () => {
    seedReflections([edit({ edit_type: 'add', node_id: null })]);
    useDebateStore.setState({ activeDebateId: null });
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.updatePovNode.mock.calls[0][2].debate_refs).toEqual([]);
    expect(tax.updatePovNode.mock.calls[0][3]).toMatchObject({ debateId: undefined });
  });

  it('the add path: an empty createPovNode with the pov file loaded fails without a retry, recording the error', async () => {
    tax.createPovNode.mockReturnValue('');
    seedReflections([edit({ edit_type: 'add', node_id: null })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Failed to create taxonomy node. Taxonomy data may not be loaded.' });
    expect(tax.loadAll).not.toHaveBeenCalled();
    expect(tax.createPovNode).toHaveBeenCalledTimes(1);
    expect(recorded('applyReflectionEdit.result')[0]).toMatchObject({ level: 'error', data: { ok: false, error: 'createPovNode returned empty', pov_loaded: true } });
  });

  it('the add path: when the pov file is absent it loadAlls once and retries createPovNode', async () => {
    tax.accelerationist = undefined;
    tax.createPovNode.mockReturnValueOnce('').mockReturnValueOnce('acc-beliefs-777');
    seedReflections([edit({ edit_type: 'add', node_id: null })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(tax.loadAll).toHaveBeenCalledWith(true);
    expect(tax.createPovNode).toHaveBeenCalledTimes(2);
    expect(r.ok).toBe(true);
    expect(r.enrichNodeId).toBe('acc-beliefs-777');
  });

  it('the add path: a still-empty retry reports pov_loaded false', async () => {
    tax.accelerationist = undefined;
    tax.createPovNode.mockReturnValue('');
    seedReflections([edit({ edit_type: 'add', node_id: null })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r.ok).toBe(false);
    expect(recorded('applyReflectionEdit.result')[0].data).toMatchObject({ pov_loaded: false });
  });

  it('the add path refuses a generated id that already exists in any pov file', async () => {
    tax.safetyist = { nodes: [{ id: 'saf-beliefs-009' }] };
    tax.createPovNode.mockReturnValue('saf-beliefs-009');
    seedReflections([edit({ edit_type: 'add', node_id: null })]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Generated ID saf-beliefs-009 already exists — refusing to overwrite. Please retry.' });
    expect(recorded('createPovNode generated colliding ID')[0]).toMatchObject({ type: 'system.error', level: 'error', data: { newId: 'saf-beliefs-009', pover: 'accelerationist' } });
    expect(tax.updatePovNode).not.toHaveBeenCalled();
  });

  it('a save error returns the message plus per-field details and records them; the edit stays pending', async () => {
    tax.saveError = 'Integrity';
    tax.validationErrors = { label: 'too long', desc: 'empty' };
    seedReflections([edit()]);
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Integrity\n• label: too long\n• desc: empty' });
    expect(recorded('applyReflectionEdit.result').at(-1)).toMatchObject({ level: 'error', data: { ok: false, error: 'Integrity', validationErrors: { label: 'too long', desc: 'empty' } } });
    expect(tax.loadAll).not.toHaveBeenCalled();
    expect(status()).toBe('pending');
  });

  it('a successful apply re-reads nothing and records applyReflectionEdit.result ok with the enriched node', async () => {
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: true });
    expect(tax.loadAll).not.toHaveBeenCalled();
    expect(recorded('applyReflectionEdit.result').at(-1)).toMatchObject({ level: 'info', data: { ok: true, pover: 'accelerationist', editIndex: 0, edit_type: 'revise', node_id: 'acc-beliefs-001', enrichNodeId: 'acc-beliefs-001' } });
  });

  it.each(['revise', 'qualify'])('t/3014: an unchecked %s applies the edit with no model call and nothing marked pending', async (type) => {
    seedReflections([edit({ edit_type: type })]);
    useDebateStore.setState({ enrichmentStatus: {} });
    const r = await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: false });
    expect(r).toEqual({ ok: true, enrichNodeId: undefined });
    expect(status()).toBe('approved');
    expect(recorded('enrichment.start')).toEqual([]);
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(JSON.stringify(tax.updatePovNode.mock.calls)).not.toContain('_phrase_regen_pending');
    expect(useDebateStore.getState().enrichmentStatus['acc-beliefs-001']).toBeUndefined();
  });

  it('a ticked edit starts details; an add starts them even unticked', async () => {
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: true });
    expect(recorded('enrichment.start')[0].data).toMatchObject({ node_id: 'acc-beliefs-001', pov: 'accelerationist' });
    mockRecord.mockClear();
    seedReflections([edit({ edit_type: 'add', node_id: null })]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: false });
    expect(recorded('enrichment.start')[0].data).toMatchObject({ node_id: 'new-node-id' }); // unticked, but a new item always gets details
  });
});

describe('retryReflectionEditAfterFix', () => {
  it('an unknown edit returns Edit not found without touching the store', async () => {
    seedReflections([edit()]);
    expect(await useDebateStore.getState().retryReflectionEditAfterFix('accelerationist', 3)).toEqual({ ok: false, error: 'Edit not found' });
    expect(tax.fixIntegrityErrors).not.toHaveBeenCalled();
  });

  it('fixes integrity, re-saves, marks the edit approved and saves an applied decision', async () => {
    seedReflections([edit()]);
    const r = await useDebateStore.getState().retryReflectionEditAfterFix('accelerationist', 0);
    expect(r).toEqual({ ok: true });
    expect(tax.fixIntegrityErrors).toHaveBeenCalledTimes(1);
    expect(tax.save).toHaveBeenCalledTimes(1);
    expect(status()).toBe('approved');
    expect(savedDecision()).toMatchObject({ outcome: 'applied' });
    expect(recorded('retryReflectionEditAfterFix.result')[0]).toMatchObject({ level: 'info', data: { ok: true, pover: 'accelerationist', editIndex: 0, edit_type: 'revise', node_id: 'acc-beliefs-001' } });
  });

  it('a still-failing save returns the detailed error and leaves the edit pending', async () => {
    tax.saveError = 'Still bad';
    tax.validationErrors = { f: 'm' };
    seedReflections([edit()]);
    const r = await useDebateStore.getState().retryReflectionEditAfterFix('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Still bad\n• f: m' });
    expect(recorded('retryReflectionEditAfterFix.result')[0]).toMatchObject({ level: 'error', data: { ok: false, error: 'Still bad', pover: 'accelerationist', editIndex: 0 } });
    expect(status()).toBe('pending');
  });

  it('an evidence-flagged edit is recorded as an evidence override on the retry', async () => {
    seedReflections([edit({ evidence_supported: false })]);
    await useDebateStore.getState().retryReflectionEditAfterFix('accelerationist', 0);
    expect(savedDecision()).toMatchObject({ outcome: 'overridden', overrides: ['evidence'] });
  });
});

describe('dismissals', () => {
  it('saves a shown meaning warning with the decision, figures only (t/3924)', async () => {
    seedReflections([edit()]);
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, { similarity: 0.4, rules: ['distance'] });
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 0);
    await vi.waitFor(() => expect((useDebateStore.getState().activeDebate!.transcript[0].metadata as { reflection_results: ReflectionResult[] }).reflection_results[0].edits[0].decision)
      .toMatchObject({ outcome: 'dismissed', meaning_warning: { similarity: 0.4, rules: ['distance'] } }));
    expect(recorded('meaning warning shown')).toHaveLength(1);
  });

  it('saves the similarity of a compared edit that did not warn, and drops it once nothing is compared (t/3935)', async () => {
    const saved = () => (useDebateStore.getState().activeDebate!.transcript[0].metadata as { reflection_results: ReflectionResult[] }).reflection_results[0].edits[0].decision;
    seedReflections([edit()]);
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, { similarity: 0.4, rules: ['distance'] });
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, { similarity: 0.9, rules: [] });
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 0);
    await vi.waitFor(() => expect(saved()).toMatchObject({ outcome: 'dismissed', meaning_similarity: 0.9 }));
    expect(saved()?.meaning_warning).toBeUndefined();
    expect(recorded('meaning warning shown')).toHaveLength(0);

    seedReflections([edit()]);
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, { similarity: 0.9, rules: [] });
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, null);
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 0);
    await vi.waitFor(() => expect(saved()?.outcome).toBe('dismissed'));
    expect(saved()?.meaning_similarity).toBeUndefined();
  });

  it('logs no warning and saves none once the wording stops warning (t/3924)', async () => {
    seedReflections([edit()]);
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, { similarity: 0.4, rules: ['distance'] });
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, { similarity: 0.5, rules: ['distance'] });
    useDebateStore.getState().noteMeaningCheck('accelerationist', 0, null);
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 0);
    await vi.waitFor(() => expect(mockApi.saveDebateSession).toHaveBeenCalled());
    expect((useDebateStore.getState().activeDebate!.transcript[0].metadata as { reflection_results: ReflectionResult[] }).reflection_results[0].edits[0].decision?.meaning_warning).toBeUndefined();
    expect(recorded('meaning warning shown')).toHaveLength(0);
  });

  it('dismissReflectionEdit marks only the targeted edit of the targeted pover and saves a dismissed decision', async () => {
    seedReflections([edit(), edit({ node_id: 'acc-beliefs-002' })]);
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 1);
    expect(status(0)).toBe('pending');
    expect(status(1)).toBe('dismissed');
    await vi.waitFor(() => expect((useDebateStore.getState().activeDebate!.transcript[0].metadata as { reflection_results: ReflectionResult[] }).reflection_results[0].edits[1].decision).toMatchObject({ outcome: 'dismissed' }));
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('a failing background decision save is recorded and not thrown', async () => {
    seedReflections([edit()]);
    const realSave = useDebateStore.getState().saveDebate;
    useDebateStore.setState({ saveDebate: vi.fn().mockRejectedValue(new Error('disk full')) as never });
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 0);
    await vi.waitFor(() => expect(recorded('saving a dismissed reflection decision failed')).toHaveLength(1));
    useDebateStore.setState({ saveDebate: realSave });
    expect(recorded('saving a dismissed reflection decision failed')[0]).toMatchObject({ type: 'system.error', level: 'error', data: { pover: 'accelerationist', kind: 'edit', index: 0 } });
  });

  it('a missing reflection snapshot logs a warn and keeps the in-memory dismissal', async () => {
    useDebateStore.setState({ activeDebate: null as never, reflections: [{ pover: 'accelerationist', label: 'a', reflection_summary: 's', edits: [edit()] }] as never });
    useDebateStore.getState().dismissReflectionEdit('accelerationist', 0);
    await vi.waitFor(() => expect(recorded('reflection decision not saved: the debate has no reflection snapshot for this seat')).toHaveLength(1));
    expect(status()).toBe('dismissed');
  });
});

describe('applyReflectionProposal: result paths', () => {
  const proposal = (over: Record<string, unknown> = {}) => ({
    kind: 'propose_new', source: 'reflection_new_item', node_id: '', reason: 'r', debate_id: 'debate-1', requires_human_review: true,
    pov: 'accelerationist', category: 'Beliefs', label: 'New Belief', description: 'A new belief', rationale: 'why',
    proposed_edges: [
      { target_node_id: 'acc-beliefs-001', edge_type: 'SUPPORTS', new_node_role: 'source', rationale: 'e1', confidence: 0.8 },
      { target_node_id: 'acc-beliefs-001', edge_type: 'CONTRADICTS', new_node_role: 'target', confidence: 'x' },
      { target_node_id: 'gone-001', edge_type: 'SUPPORTS', new_node_role: 'source', rationale: 'dead' },
    ],
    ...over,
  });
  function seed(p = proposal()) {
    tax.edgesFile = { edges: [{ source: 'a', target: 'b' }], last_modified: 'x' };
    useDebateStore.setState({
      activeDebateId: 'debate-1',
      activeDebate: makeSession({ active_povers: ['accelerationist'], transcript: [{ id: 'r1', timestamp: 't', type: 'reflection', speaker: 'system', content: '', taxonomy_refs: [], metadata: { reflection_results: [{ pover: 'accelerationist', label: 'a', reflection_summary: 's', edits: [], new_item_proposals: [p] }] } }] }) as never,
      reflections: [{ pover: 'accelerationist', label: 'a', reflection_summary: 's', edits: [], new_item_proposals: [p] }] as never,
      newItemProposalStatus: {},
    });
  }
  afterEach(() => { tax.edgesFile = { edges: [] }; });

  it('an unknown proposal returns Proposal not found with a warn record', async () => {
    seed();
    expect(await useDebateStore.getState().applyReflectionProposal('accelerationist', 4)).toEqual({ ok: false, error: 'Proposal not found' });
    expect(recorded('applyReflectionProposal.result')[0]).toMatchObject({ level: 'warn', data: { ok: false, error: 'Proposal not found', proposalIndex: 4 } });
    expect(recorded('applyReflectionProposal.start')[0].data).toMatchObject({ pover: 'accelerationist', proposalIndex: 4, edgesFileLoaded: true });
  });

  it('drops dead edge targets, defaults a non-numeric confidence to 0.7, and orients each edge by new_node_role', async () => {
    seed();
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(r).toEqual({ ok: true, createdNodeId: 'new-node-id' });
    const setCall = vi.mocked((await import('../../useTaxonomyStore')).useTaxonomyStore.setState).mock.calls.map(c => c[0] as any).find(a => a?.edgesFile);
    const edges = setCall.edgesFile.edges;
    expect(edges).toHaveLength(3); // 1 pre-existing + 2 live
    expect(edges[1]).toMatchObject({ source: 'new-node-id', target: 'acc-beliefs-001', type: 'SUPPORTS', confidence: 0.8, weight: 0.8, rationale: 'e1', rationale_source: 'reflection', status: 'proposed', model: 'debate-reflection', bidirectional: false });
    expect(edges[2]).toMatchObject({ source: 'acc-beliefs-001', target: 'new-node-id', type: 'CONTRADICTS', confidence: 0.7, weight: 0.7 });
    expect(edges[2]).not.toHaveProperty('rationale_source');
    expect(setCall.dirty.has('edges')).toBe(true);
    expect(recorded('applyReflectionProposal.result').at(-1)).toMatchObject({ level: 'info', data: { ok: true, createdNodeId: 'new-node-id', edges: 2 } });
  });

  it('records the no-live-edge refusal', async () => {
    seed(proposal({ proposed_edges: [{ target_node_id: 'gone-001', edge_type: 'SUPPORTS', new_node_role: 'source' }] }));
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'All proposed edge targets no longer exist — cannot create an unconnected node.' });
    expect(recorded('applyReflectionProposal.result').at(-1)).toMatchObject({ level: 'warn', data: { ok: false, error: 'no live edge targets' } });
  });

  it('records the edges-file-not-loaded refusal as an error and creates nothing', async () => {
    seed();
    tax.edgesFile = null;
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Edges file not loaded — cannot persist proposed edges.' });
    expect(recorded('applyReflectionProposal.result').at(-1)).toMatchObject({ level: 'error', data: { ok: false, error: 'edges file not loaded' } });
    expect(tax.createPovNode).not.toHaveBeenCalled();
  });

  it('an empty createPovNode fails with the actionable error and records it; no retry while the pov file is loaded', async () => {
    seed();
    tax.createPovNode.mockReturnValue('');
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Failed to create taxonomy node. Taxonomy data may not be loaded.' });
    expect(tax.loadAll).not.toHaveBeenCalled();
    expect(recorded('applyReflectionProposal.result').at(-1)).toMatchObject({ level: 'error', data: { ok: false, error: 'createPovNode returned empty', proposalIndex: 0 } });
  });

  it('retries createPovNode after loadAll when the pov file is absent', async () => {
    seed();
    tax.createPovNode.mockReturnValueOnce('').mockReturnValueOnce('acc-beliefs-555');
    // The pov file is read for edge validation first, so drop it only for the create step.
    let reads = 0;
    const original = tax.accelerationist;
    Object.defineProperty(tax, 'accelerationist', { configurable: true, get: () => (++reads > 3 ? undefined : original), set: (v) => { Object.defineProperty(tax, 'accelerationist', { configurable: true, writable: true, value: v }); } });
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    Object.defineProperty(tax, 'accelerationist', { configurable: true, writable: true, value: original });
    expect(r.ok).toBe(true);
    expect(tax.loadAll).toHaveBeenCalledWith(true);
    expect(tax.createPovNode).toHaveBeenCalledTimes(2);
  });

  it('refuses a generated id that collides with an existing pov node', async () => {
    seed();
    tax.createPovNode.mockReturnValue('acc-beliefs-001');
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Generated ID acc-beliefs-001 already exists — refusing to overwrite. Please retry.' });
    expect(recorded('createPovNode generated colliding ID')[0]).toMatchObject({ component: 'reflection-proposal', data: { newId: 'acc-beliefs-001', pover: 'accelerationist' } });
  });

  it('a save error returns details, records the error and leaves the proposal unapproved', async () => {
    seed();
    tax.saveError = 'Nope';
    tax.validationErrors = { x: 'y' };
    const r = await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(r).toEqual({ ok: false, error: 'Nope\n• x: y' });
    expect(recorded('applyReflectionProposal.result').at(-1)).toMatchObject({ level: 'error', data: { ok: false, error: 'Nope', validationErrors: { x: 'y' } } });
    expect(useDebateStore.getState().newItemProposalStatus['accelerationist#0']).toBeUndefined();
    expect(tax.loadAll).not.toHaveBeenCalled();
  });

  it('success starts details for the new node, approves the proposal and saves an applied decision with no overrides', async () => {
    seed();
    await useDebateStore.getState().applyReflectionProposal('accelerationist', 0);
    expect(recorded('enrichment.start')[0].data).toMatchObject({ node_id: 'new-node-id' });
    expect(useDebateStore.getState().newItemProposalStatus['accelerationist#0']).toBe('approved');
    const entry = useDebateStore.getState().activeDebate!.transcript.at(-1)!;
    expect((entry.metadata as { reflection_results: ReflectionResult[] }).reflection_results[0].proposal_decisions?.[0]).toMatchObject({ outcome: 'applied' });
    expect((entry.metadata as { reflection_results: ReflectionResult[] }).reflection_results[0].proposal_decisions?.[0]).not.toHaveProperty('overrides');
  });
});

describe('enrichment (retryEnrichment and the post-apply start)', () => {
  const enrichedJson = { epistemic_type: 'empirical', rhetorical_strategy: '', assumes: ['a'], falsifiability: 'f', audience: undefined, emotional_register: 'calm', intellectual_lineage: [], steelman_vulnerability: 'sv', node_scope: 'broad', attribution_text: 'at' };
  const liveNode = (extra: Record<string, unknown> = {}) => ({ id: 'acc-beliefs-001', category: 'Beliefs', label: 'Old', description: 'Old desc', graph_attributes: { existing: 1, ...extra } });

  it('retryEnrichment is a no-op for an unknown node', async () => {
    tax.accelerationist = { nodes: [] };
    await useDebateStore.getState().retryEnrichment('nope', 'accelerationist');
    expect(tax.updatePovNode).not.toHaveBeenCalled();
    expect(useDebateStore.getState().enrichmentStatus['nope']).toBeUndefined();
  });

  const statusOf = () => useDebateStore.getState().enrichmentStatus['acc-beliefs-001'];
  const settled = (status: string) => vi.waitFor(() => expect(statusOf()?.status).toBe(status));
  const writtenAttrs = () => tax.updatePovNode.mock.calls.map((c: any[]) => c[2].graph_attributes);

  it('retryEnrichment on a marked node merges only the present fields, clears the mark and saves once', async () => {
    tax.accelerationist = { nodes: [liveNode({ _phrase_regen_pending: true })] };
    mockApi.generateText.mockResolvedValue({ text: '```json\n' + JSON.stringify(enrichedJson) + '\n```' });
    await useDebateStore.getState().retryEnrichment('acc-beliefs-001', 'accelerationist');
    await settled('success');
    const [attrs] = writtenAttrs();
    expect(attrs).toMatchObject({ existing: 1, epistemic_type: 'empirical', assumes: ['a'], falsifiability: 'f', emotional_register: 'calm', steelman_vulnerability: 'sv', node_scope: 'broad', attribution_text: 'at' });
    for (const absent of ['rhetorical_strategy', 'audience', 'intellectual_lineage', '_phrase_regen_pending']) expect(attrs).not.toHaveProperty(absent);
    expect(tax.save).toHaveBeenCalledTimes(1);
    expect(recorded('enrichment.retry')).toHaveLength(1);
    expect(recorded('enrichment.complete')[0].data).toEqual({ node_id: 'acc-beliefs-001' });
  });

  it('retryEnrichment on an unmarked node saves the mark first', async () => {
    tax.accelerationist = { nodes: [liveNode()] };
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ epistemic_type: 'e' }) });
    await useDebateStore.getState().retryEnrichment('acc-beliefs-001', 'accelerationist');
    await settled('success');
    expect(writtenAttrs()[0]).toMatchObject({ existing: 1, _phrase_regen_pending: true });
    expect(tax.save).toHaveBeenCalledTimes(2);
  });

  it('a reply that is not JSON is recorded, keeps the mark and reports the error', async () => {
    tax.accelerationist = { nodes: [liveNode({ _phrase_regen_pending: true })] };
    mockApi.generateText.mockResolvedValue({ text: 'not json' });
    await useDebateStore.getState().retryEnrichment('acc-beliefs-001', 'accelerationist');
    await settled('error');
    expect(statusOf().error).toMatch(/SyntaxError/);
    expect(writtenAttrs()[0]).toHaveProperty('_phrase_regen_pending', true);
    expect(recorded('enrichment.failed: details')[0]).toMatchObject({ type: 'system.error', level: 'error', data: { node_id: 'acc-beliefs-001', pov: 'accelerationist' } });
  });

  it('writes nothing when the node vanished during the AI call', async () => {
    tax.accelerationist = { nodes: [liveNode({ _phrase_regen_pending: true })] };
    mockApi.generateText.mockImplementation(async () => { tax.accelerationist = { nodes: [] }; return { text: '{}' }; });
    await useDebateStore.getState().retryEnrichment('acc-beliefs-001', 'accelerationist');
    await vi.waitFor(() => expect(mockApi.generateText).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tax.updatePovNode).not.toHaveBeenCalled();
  });

  it('an approval returns before its details, which finish in the background and keep other nodes\' statuses', async () => {
    tax.accelerationist = { nodes: [liveNode()] };
    useDebateStore.setState({ enrichmentStatus: { other: { status: 'error', error: 'x' } } as never });
    let reply!: (r: { text: string }) => void;
    mockApi.generateText.mockReturnValue(new Promise(resolve => { reply = resolve; }));
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: true });
    expect(status()).toBe('approved');
    expect(statusOf()).toEqual({ status: 'pending' });
    await vi.waitFor(() => expect(mockApi.generateText).toHaveBeenCalled());
    reply({ text: JSON.stringify({ epistemic_type: 'e' }) });
    await settled('success');
    expect(useDebateStore.getState().enrichmentStatus['other']).toEqual({ status: 'error', error: 'x' });
  });

  it('saves the pending mark in the approval\'s own save, so a close before the details leaves it to resume', async () => {
    tax.accelerationist = { nodes: [liveNode()] };
    mockApi.generateText.mockReturnValue(new Promise(() => {}));
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: true });
    expect(tax.save).toHaveBeenCalledTimes(1);
    const mark = writtenAttrs().findIndex((attrs: any) => attrs?._phrase_regen_pending);
    expect(tax.updatePovNode.mock.invocationCallOrder[mark]).toBeLessThan(tax.save.mock.invocationCallOrder[0]);
  });

  it('waits for a running save before deciding whose the unsaved marks are', async () => {
    tax.accelerationist = { nodes: [liveNode({ _phrase_regen_pending: true })] };
    tax.dirty = new Set(['accelerationist']); // the running save's, cleared when it ends
    let done!: () => void;
    void saveInTurn(() => new Promise<void>(resolve => { done = () => { tax.dirty = new Set(); resolve(); }; }));
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ epistemic_type: 'e' }) });
    await useDebateStore.getState().retryEnrichment('acc-beliefs-001', 'accelerationist');
    await new Promise(resolve => setTimeout(resolve, 0));
    done();
    await settled('success');
    expect(tax.save).toHaveBeenCalledTimes(1);
  });

  it('leaves the person\'s own unsaved work for them to save', async () => {
    tax.accelerationist = { nodes: [liveNode({ _phrase_regen_pending: true })] };
    tax.dirty = new Set(['skeptic']);
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ epistemic_type: 'e' }) });
    await useDebateStore.getState().retryEnrichment('acc-beliefs-001', 'accelerationist');
    await settled('success');
    expect(writtenAttrs()[0]).toMatchObject({ epistemic_type: 'e' });
    expect(tax.save).not.toHaveBeenCalled();
  });

  it('a failed details call leaves the approval and shows the error', async () => {
    tax.accelerationist = { nodes: [liveNode()] };
    mockApi.generateText.mockRejectedValue(new Error('boom'));
    seedReflections([edit()]);
    await useDebateStore.getState().applyReflectionEdit('accelerationist', 0, undefined, { regeneratePhrases: true });
    await settled('error');
    expect(status()).toBe('approved');
    expect(recorded('enrichment.failed: details')[0]).toMatchObject({ type: 'system.error', data: { node_id: 'acc-beliefs-001', pov: 'accelerationist' } });
  });
});

describe('requestReflections', () => {
  const seedDebate = (extra: Record<string, unknown> = {}) => {
    tax.accelerationist = { nodes: [
      { id: 'acc-beliefs-001', category: 'Beliefs', label: 'One', description: 'D1' },
      { id: 'acc-beliefs-002', category: 'Beliefs', label: 'Two', description: 'D2' },
    ] };
    useDebateStore.setState({
      activeDebate: makeSession({
        phase: 'debate', active_povers: ['accelerationist'],
        transcript: [{ id: 'e1', timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'X', taxonomy_refs: [{ node_id: 'acc-beliefs-002' }], metadata: { injection_manifest: { povNodeIds: ['acc-beliefs-002'] } } }],
        ...extra,
      }) as never,
    });
  };
  const answer = (edits: Record<string, unknown>[], summary = 'sum') => mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ reflection_summary: summary, edits }) });
  const rawEdit = (over: Record<string, unknown> = {}) => ({ disposition: 'edit_existing', edit_type: 'revise', node_id: 'acc-beliefs-002', category: 'Beliefs', current_label: 'Hallucinated', proposed_label: 'P', current_description: 'd', proposed_description: 'pd', rationale: 'r', confidence: 'high', evidence_entries: ['AN-x'], ...over });
  const reflectionEntry = () => useDebateStore.getState().activeDebate!.transcript.filter(e => e.type === 'reflection').at(-1)!;

  it('warns once when called with no caller tag, and not when tagged', async () => {
    seedDebate(); answer([]);
    await useDebateStore.getState().requestReflections();
    expect(recorded('WARN: requestReflections called with no caller tag (t/1374); proceeding, the stack names the caller')).toHaveLength(1);
    mockRecord.mockClear();
    seedDebate();
    await useDebateStore.getState().requestReflections({ caller: 'menu' });
    expect(recorded('WARN: requestReflections called with no caller tag (t/1374); proceeding, the stack names the caller')).toHaveLength(0);
    expect(recorded('requestReflections.called')[0].data).toEqual({ caller: 'menu' });
  });

  it('records requestReflections.called with caller unknown when untagged', async () => {
    seedDebate(); answer([]);
    await useDebateStore.getState().requestReflections();
    expect(recorded('requestReflections.called')[0].data).toEqual({ caller: 'unknown' });
  });

  it('grounds current label/description against the live taxonomy, clears an add node id, defaults missing fields, and clamps confidence', async () => {
    seedDebate();
    tax.getLabelForId.mockImplementation((id: string) => (id === 'acc-beliefs-002' ? 'Live label' : id));
    tax.getDescriptionForId.mockImplementation((id: string) => (id === 'acc-beliefs-002' ? 'Live desc' : ''));
    answer([
      rawEdit(),
      rawEdit({ edit_type: 'add', node_id: 'acc-beliefs-001', proposed_label: undefined, proposed_description: undefined, rationale: undefined, category: undefined, confidence: 'weird', evidence_entries: 'nope', edit_type_default: 1 }),
      rawEdit({ edit_type: undefined, node_id: 'acc-beliefs-001', current_label: 'keep', current_description: 'keepd' }),
    ]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    tax.getLabelForId.mockReset().mockReturnValue('mock-label');
    tax.getDescriptionForId.mockReset().mockReturnValue('mock-description');
    const [a, b, c] = useDebateStore.getState().reflections[0].edits;
    expect(a).toMatchObject({ current_label: 'Live label', current_description: 'Live desc', confidence: 'high', status: 'pending', node_id: 'acc-beliefs-002' });
    expect(b).toMatchObject({ edit_type: 'add', node_id: null, proposed_label: '', proposed_description: '', rationale: '', category: 'Beliefs', confidence: 'medium', evidence_entries: [] });
    // getLabelForId returns the id itself for acc-beliefs-001: not a real label, so the AI's label stays; empty desc keeps the AI's
    expect(c).toMatchObject({ edit_type: 'revise', current_label: 'keep', current_description: 'keepd' });
  });

  it('flags an edit whose cited claims do not reference its node, with a zero engagement record, and records a warn', async () => {
    seedDebate();
    answer([rawEdit({ node_id: 'acc-beliefs-001', evidence_entries: [] })]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    const e = useDebateStore.getState().reflections[0].edits[0];
    expect(e.evidence_supported).toBe(false);
    expect(e.engagement).toEqual({ injected: false, citations: 0, claim_count: 0, attacked_count: 0 });
    expect(records().some(r => r.level === 'warn' && r.message.startsWith('Reflection edit flagged unsupported: acc-beliefs-001'))).toBe(true);
  });

  it('an engaged node carries its engagement counts', async () => {
    seedDebate();
    answer([rawEdit()]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(useDebateStore.getState().reflections[0].edits[0].engagement).toMatchObject({ injected: true });
  });

  it('records the engaged-scope info line when the debate engaged nodes, and the fallback warn when it engaged none', async () => {
    seedDebate(); answer([]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(records().find(r => r.message.startsWith('Reflection scope: 1 engaged node(s) of 2'))).toMatchObject({ level: 'info', data: { engaged: 1, total: 2, swept: 0, top_engaged: ['acc-beliefs-002'] } });
    mockRecord.mockClear();
    seedDebate({ transcript: [] });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(recorded('Reflection scope: no engaged nodes for this camp — falling back to the full taxonomy')[0]).toMatchObject({ level: 'warn', data: { pov_prefix: 'acc-', pov_node_count: 2, reason: 'no_injected_or_cited_nodes' } });
  });

  it('fullTaxonomySweep reports the swept count', async () => {
    seedDebate(); answer([]);
    await useDebateStore.getState().requestReflections({ caller: 't', fullTaxonomySweep: true });
    expect(records().find(r => r.message.startsWith('Reflection scope: 1 engaged node(s) of 2'))!.message).toBe('Reflection scope: 1 engaged node(s) of 2 (+1 swept)');
  });

  it('a generation failure yields an Error reflection with no edits and a recorded error, and the run continues', async () => {
    seedDebate({ active_povers: ['accelerationist', 'safetyist'] });
    tax.safetyist = { nodes: [] };
    // Twice: the harness debate runs on Flash-Lite, so a failed call is tried again on the debate's own model (t/3634).
    mockApi.generateText.mockRejectedValueOnce(new Error('model down')).mockRejectedValueOnce(new Error('model down')).mockResolvedValue({ text: JSON.stringify({ reflection_summary: 'ok', edits: [] }) });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    const rs = useDebateStore.getState().reflections;
    expect(rs).toHaveLength(2);
    expect(rs[0]).toMatchObject({ pover: 'accelerationist', edits: [] });
    expect(rs[0].reflection_summary).toMatch(/^Error: /);
    expect(rs[0]).not.toHaveProperty('new_item_proposals');
    expect(rs[1]).toMatchObject({ pover: 'safetyist', reflection_summary: 'ok' });
    expect(records().some(r => r.type === 'system.error' && r.level === 'error' && r.message.startsWith('Reflection generation failed for '))).toBe(true);
  });

  it('writes one reflection transcript entry summarising every camp, with plural/singular counts, and clears debateGenerating', async () => {
    seedDebate();
    answer([rawEdit(), rawEdit({ node_id: 'acc-beliefs-001' })], 'The summary');
    await useDebateStore.getState().requestReflections({ caller: 't' });
    const entry = reflectionEntry();
    expect(entry.content).toMatch(/^## Reflections\n\n\*\*.*:\*\* The summary \(2 edits proposed\)$/);
    expect(entry.speaker).toBe('system');
    expect((entry.metadata as any).reflection_results).toHaveLength(1);
    expect(useDebateStore.getState().debateGenerating).toBeNull();
    answer([rawEdit()], 'S2');
    seedDebate();
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(reflectionEntry().content).toMatch(/\(1 edit proposed\)$/);
  });

  it('does nothing and keeps state when there is no active debate', async () => {
    useDebateStore.setState({ activeDebate: null as never });
    await useDebateStore.getState().requestReflections();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('skips an unknown pover without generating', async () => {
    seedDebate({ active_povers: ['accelerationist', 'user'] });
    answer([]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(mockApi.generateText).toHaveBeenCalledTimes(1);
  });

  it('a stale run (the debate was swapped during generation) stops without writing reflections or a transcript entry', async () => {
    seedDebate();
    useDebateStore.setState({ activeDebateId: 'debate-1' });
    mockApi.generateText.mockImplementation(async () => { useDebateStore.setState({ activeDebateId: 'other-debate' }); return { text: '{}' }; });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(useDebateStore.getState().reflections).toEqual([]);
    expect(useDebateStore.getState().activeDebate!.transcript.some(e => e.type === 'reflection')).toBe(false);
  });

  it('resets debateError, warnings, reflections and proposal statuses at the start', async () => {
    seedDebate(); answer([]);
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] as never, reflections: [{ pover: 'x' }] as never, newItemProposalStatus: { a: 'approved' } as never });
    await useDebateStore.getState().requestReflections({ caller: 't' });
    const s = useDebateStore.getState();
    expect(s.debateError).toBeNull();
    expect(s.debateWarnings).toEqual([]);
    expect(s.newItemProposalStatus).toEqual({});
    expect(s.reflections.map(r => r.pover)).toEqual(['accelerationist']);
  });

  it('DOLCE: a description with an error violation triggers a retry; a failing retry is recorded as a warn and the loop moves on without throwing', async () => {
    seedDebate();
    vi.mocked(checkDolceCompliance).mockReturnValue([{ rule: 'R', severity: 'error', message: 'm' } as never]);
    answer([rawEdit(), rawEdit({ node_id: 'acc-beliefs-001' })]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(recorded('DOLCE compliance retry 1 failed for edit 0')[0]).toMatchObject({ type: 'system.error', level: 'warn' });
    expect(recorded('DOLCE compliance retry 1 failed for edit 1')).toHaveLength(1);
    expect(recorded('DOLCE compliance retry 2 failed for edit 0')).toHaveLength(0); // a failed retry breaks the attempt loop
    expect(useDebateStore.getState().reflections[0].edits).toHaveLength(2);
  });

  it('DOLCE: warning-only violations do not retry', async () => {
    seedDebate();
    vi.mocked(checkDolceCompliance).mockReturnValue([{ rule: 'R', severity: 'warning', message: 'm' } as never]);
    answer([rawEdit()]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    expect(records().some(r => r.message.startsWith('DOLCE compliance retry'))).toBe(false);
  });

  it('the proposals array is attached for a successful camp, even when empty', async () => {
    seedDebate(); answer([rawEdit({ disposition: 'propose_new' })]);
    await useDebateStore.getState().requestReflections({ caller: 't' });
    const r = useDebateStore.getState().reflections[0];
    expect(r.edits).toEqual([]);
    expect(Array.isArray(r.new_item_proposals)).toBe(true);
  });
});
