// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1634 (t/1633): after a fact check, argument strengths are recomputed at once with no model call; factChecksSinceSynthesis counts the
// fact checks after the latest synthesis; requestSynthesis works on a closed debate; a published community copy is left alone.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { computeQbafStrengths } from '@lib/debate/qbaf'; // after the harness: it registers the mock of this module
import { recomputeAnStrengths, refreshAnStrengths } from '../shared/anStrengths';
import { runInlineFactCheck } from '../shared/argumentNetwork';
import { NOT_SEARCHED } from '../shared/factCheckUnsearched';
import { NOT_SEARCHED as ENGINE_NOT_SEARCHED } from '@lib/debate/claimExtractionPipeline/gapAndDrift';
import { factChecksSinceSynthesis } from '../shared/synthesisFreshness';

// The shared harness stubs computeQbafStrengths to an empty result; these tests need the real propagation.
beforeEach(async () => {
  const actual = await vi.importActual<typeof import('@lib/debate/qbaf')>('@lib/debate/qbaf');
  vi.mocked(computeQbafStrengths).mockImplementation(actual.computeQbafStrengths);
});

const node = (id: string, over: Record<string, unknown> = {}) => ({
  id, text: `Claim ${id} about the measure passing in twelve states.`, speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: [] as string[],
  turn_number: 1, base_strength: 0.5, scoring_method: 'unscored', bdi_category: 'belief', specificity: 'precise', computed_strength: 0.5, ...over,
});
const entry = (id: string, type: string, extra: Record<string, unknown> = {}) => ({
  id, timestamp: '2026-05-01T00:00:00.000Z', type, speaker: 'accelerationist', content: 'The measure passed in twelve states across the country last year.', taxonomy_refs: [] as string[], metadata: {}, ...extra,
});
const concluding = (id: string) => entry(id, 'concluding', { speaker: 'system' });

function closedDebate() {
  return makeSession({
    phase: 'closed',
    transcript: [entry('e1', 'statement'), concluding('c1')],
    argument_network: { nodes: [node('AN-1')], edges: [] },
  });
}

describe('factChecksSinceSynthesis', () => {
  const dbg = (types: string[]) => ({ transcript: types.map((t, i) => entry(`x${i}`, t)) }) as never;
  it('counts only the fact-check entries after the LATEST synthesis', () => {
    expect(factChecksSinceSynthesis(dbg(['statement', 'fact-check', 'concluding', 'fact-check', 'statement', 'fact-check']))).toBe(2);
    expect(factChecksSinceSynthesis(dbg(['concluding', 'fact-check', 'concluding']))).toBe(0); // a regenerated synthesis resets the count
    expect(factChecksSinceSynthesis(dbg(['concluding', 'statement']))).toBe(0);
  });
  it('is 0 with no synthesis (nothing to be out of date), no debate, or no transcript', () => {
    expect(factChecksSinceSynthesis(dbg(['statement', 'fact-check', 'fact-check']))).toBe(0);
    expect(factChecksSinceSynthesis(null)).toBe(0);
    expect(factChecksSinceSynthesis({} as never)).toBe(0);
  });
});

describe('recomputeAnStrengths', () => {
  it('returns null with no network, and fresh computed_strength when an attack is added; nothing else on a node changes', () => {
    expect(recomputeAnStrengths(makeSession() as never)).toBeNull();
    const an = { nodes: [node('AN-1'), node('AN-2', { base_strength: 0.9, source_entry_id: 'fc' })], edges: [{ id: 'AE-1', source: 'AN-2', target: 'AN-1', type: 'attacks', weight: 0.8 }] };
    const out = recomputeAnStrengths(makeSession({ argument_network: an }) as never)!;
    const target = out.nodes.find(n => n.id === 'AN-1')!;
    expect(target.computed_strength).toBeLessThan(0.5);
    expect(target.text).toBe(an.nodes[0].text);
    expect(an.nodes[0].computed_strength).toBe(0.5); // the input is not mutated
  });
});

describe('after a fact check on a closed debate', () => {
  it('manual fact check: the checked claim\'s strength changes, phase stays closed, and recompute makes no model call', async () => {
    useDebateStore.setState({ activeDebate: closedDebate() as never, activeDebateId: 'session-1', communityReadOnly: false });
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ verdict: 'disputed', explanation: 'Ten states, not twelve.', sources: [], points: [{ text: 'The record lists ten enactments.', type: 'attacks', evidence_basis: 'mixed' }] }),
    });
    await useDebateStore.getState().factCheckSelection('The measure passed in twelve states across the country.', 'e1');
    const calls = mockApi.generateText.mock.calls.length;
    const d = useDebateStore.getState().activeDebate!;
    const target = d.argument_network!.nodes.find(n => n.id === 'AN-1')!;
    expect(target.computed_strength).toBeLessThan(0.5);
    expect(d.phase).toBe('closed');
    expect(factChecksSinceSynthesis(d as never)).toBe(1);
    // the recompute adds no call: the same count as the fact check itself (search pass + verdict pass)
    refreshAnStrengths(() => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'test');
    expect(mockApi.generateText.mock.calls.length).toBe(calls);
  });

  it('a published community copy is left alone (no strengths written)', () => {
    const base = closedDebate();
    base.argument_network = { nodes: [node('AN-1'), node('AN-2', { base_strength: 0.9 })], edges: [{ id: 'AE-1', source: 'AN-2', target: 'AN-1', type: 'attacks', weight: 0.8 }] } as never;
    useDebateStore.setState({ activeDebate: base as never, communityReadOnly: true });
    expect(refreshAnStrengths(() => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'test')).toBe(false);
    expect(useDebateStore.getState().activeDebate!.argument_network!.nodes[0].computed_strength).toBe(0.5);
    useDebateStore.setState({ communityReadOnly: false });
  });

  it('requestSynthesis works on a closed debate: a new synthesis entry is added, the phase ends closed, and the count is 0 again', async () => {
    const d = closedDebate();
    d.transcript.push(entry('f1', 'fact-check'));
    useDebateStore.setState({ activeDebate: d as never, debateModel: 'gemini-2.0-flash', communityReadOnly: false });
    expect(factChecksSinceSynthesis(useDebateStore.getState().activeDebate as never)).toBe(1);
    mockApi.generateText.mockResolvedValue({
      text: JSON.stringify({ areas_of_agreement: [], areas_of_disagreement: [], cruxes: [], unresolved_questions: [] }),
    });
    await useDebateStore.getState().requestSynthesis();
    const after = useDebateStore.getState().activeDebate!;
    expect(after.transcript.filter(e => e.type === 'concluding')).toHaveLength(2);
    expect(after.phase).toBe('closed');
    expect(factChecksSinceSynthesis(after as never)).toBe(0);
  });

  describe('the inline fact-check path (runInlineFactCheck)', () => {
    // AN-2 (strong) attacks AN-1 but AN-1's stored strength is stale (0.5): a recompute moves it down.
    const staleDebate = () => makeSession({
      phase: 'closed',
      transcript: [entry('e1', 'statement'), concluding('c1')],
      argument_network: { nodes: [node('AN-1'), node('AN-2', { base_strength: 0.9 })], edges: [{ id: 'AE-1', source: 'AN-2', target: 'AN-1', type: 'attacks', weight: 0.8 }] },
    });
    const pNode = () => ({ id: 'p1', text: 'The measure passed in twelve states.', bdi_category: 'belief', specificity: 'precise' });
    const run = (nodes: unknown[]) => runInlineFactCheck(nodes as never, () => useDebateStore.getState() as never, (p: never) => useDebateStore.setState(p), 'e1', useDebateStore.getState().activeDebate as never);
    const strengthOfAn1 = () => useDebateStore.getState().activeDebate!.argument_network!.nodes.find(n => n.id === 'AN-1')!.computed_strength;

    it('a verified claim refreshes the strengths at once, with the phase left closed', async () => {
      useDebateStore.setState({ activeDebate: staleDebate() as never, communityReadOnly: false });
      mockApi.generateTextWithSearch.mockResolvedValue({ text: 'evidence', searchQueries: ['measure states'], citations: [] });
      mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
      await run([pNode()]);
      expect(strengthOfAn1()).toBeLessThan(0.5);
      expect(useDebateStore.getState().activeDebate!.phase).toBe('closed');
    });

    it('nothing verified (no precise belief, or a verdict-less answer) leaves the stored strengths alone', async () => {
      useDebateStore.setState({ activeDebate: staleDebate() as never, communityReadOnly: false });
      await run([{ id: 'p9', text: 'a policy', bdi_category: 'desire', specificity: 'precise' }]);
      expect(strengthOfAn1()).toBe(0.5);
      mockApi.generateTextWithSearch.mockResolvedValue({ text: 'evidence', searchQueries: ['measure states'], citations: [] });
      mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ explanation: 'no verdict given' }) });
      await run([pNode()]);
      expect(strengthOfAn1()).toBe(0.5);
    });

    it('a published community copy keeps its strengths even when a claim is verified', async () => {
      useDebateStore.setState({ activeDebate: staleDebate() as never, communityReadOnly: true });
      mockApi.generateTextWithSearch.mockResolvedValue({ text: 'evidence', searchQueries: ['measure states'], citations: [] });
      mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'confirmed' }) });
      await run([pNode()]);
      expect(strengthOfAn1()).toBe(0.5);
      useDebateStore.setState({ communityReadOnly: false });
    });
  });
});

describe('a fact check that ran no web search (t/3418)', () => {
  const run = async () => {
    useDebateStore.setState({ activeDebate: closedDebate() as never, activeDebateId: 'session-1', communityReadOnly: false });
    await runInlineFactCheck([node('AN-1')] as never, () => useDebateStore.getState(), (p: unknown) => useDebateStore.setState(p as never), 'e1', useDebateStore.getState().activeDebate as never);
    return useDebateStore.getState().activeDebate!;
  };

  it('records the claim unverifiable, keeps its strength and asks for no verdict, even when text came back', async () => {
    mockApi.generateTextWithSearch.mockResolvedValue({ text: 'It did pass in twelve states.', searchQueries: [], citations: [] });
    mockApi.generateText.mockClear();
    const d = await run();
    expect(d.argument_network!.nodes).toHaveLength(1); // no fact-check argument added
    expect(d.argument_network!.edges).toEqual([]);
    expect(d.argument_network!.nodes[0]).toMatchObject({ verification_status: 'unverifiable', verification_evidence: NOT_SEARCHED, base_strength: 0.5, scoring_method: 'unscored' });
    expect(d.transcript.at(-1)!.metadata).toMatchObject({ fact_check: { verdict: 'unverifiable', web_search_used: false, model_answer: 'It did pass in twelve states.', target_an_id: 'AN-1' } });
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('a search that fails is unsearched too', async () => {
    mockApi.generateTextWithSearch.mockRejectedValue(new Error('down'));
    const d = await run();
    expect(d.argument_network!.nodes[0]).toMatchObject({ verification_status: 'unverifiable', base_strength: 0.5 });
  });

  it('says the same words as the engine', () => {
    expect(NOT_SEARCHED).toBe(ENGINE_NOT_SEARCHED);
  });
});
