// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1590 step 5: characterisation of createSituationDebate, written BEFORE the complexity refactor and passing on the
// unchanged code. It pins what the action hands to the prompt builders (the formatted situation context and the topic
// synthesis prompt are mocked by the harness, so their ARGUMENTS are the contract), what it records when the topic
// synthesis falls back, the createDebate call it makes, and the order of create, load, phase decision and save.
// The harness is imported FIRST so its hoisted mocks register before the store import resolves.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, mockTaxonomyState } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { formatSituationDebateContext, situationTopicSynthesisPrompt } from '../../../prompts/debate';
import { makeSession } from './storeTestHarness';

const { recorded } = vi.hoisted(() => ({ recorded: [] as Array<Record<string, unknown>> }));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({
    record: (ev: Record<string, unknown>) => { recorded.push(ev); },
    setEventContext: vi.fn(),
  }),
}));

const node = (id: string, label: string, description: string) => ({ id, label, description });
const baseSituation = () => ({
  id: 'sit-1',
  label: 'The situation',
  description: 'The situation description',
  disagreement_type: 'values',
  // both stored shapes: a plain string and an object with a summary (interpretationText reads either)
  interpretations: {
    accelerationist: 'acc view',
    safetyist: { summary: 'saf view' },
    skeptic: 'skp view',
  },
  linked_nodes: [] as string[],
  conflict_ids: [] as string[],
});

let createDebate: ReturnType<typeof vi.fn>;
let loadDebate: ReturnType<typeof vi.fn>;
let saveDebate: ReturnType<typeof vi.fn>;
let order: string[];

beforeEach(() => {
  recorded.length = 0;
  order = [];
  createDebate = vi.fn(async () => { order.push('create'); return 'new-id'; });
  loadDebate = vi.fn(async () => { order.push('load'); });
  saveDebate = vi.fn(async () => { order.push('save'); });
  useDebateStore.setState({ createDebate, loadDebate, saveDebate, activeDebate: null, audience: 'general' } as never);
  mockTaxonomyState.accelerationist = { nodes: [] };
  mockTaxonomyState.safetyist = { nodes: [] };
  mockTaxonomyState.skeptic = { nodes: [] };
  mockTaxonomyState.situations = { nodes: [baseSituation()] } as never;
  mockTaxonomyState.conflicts = [];
  mockTaxonomyState.geminiModel = 'synthesis-model';
  mockApi.generateText.mockReset();
  mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ proposition: '  A contestable resolution.  ' }) });
  vi.mocked(formatSituationDebateContext).mockClear();
  vi.mocked(situationTopicSynthesisPrompt).mockClear();
});

describe('createSituationDebate: the context it builds (t/1590 step 5)', () => {
  it('an unknown situation id throws "Situation node <id> not found" and creates, loads and saves nothing', async () => {
    await expect(useDebateStore.getState().createSituationDebate('nope')).rejects.toThrow('Situation node nope not found');
    expect(createDebate).not.toHaveBeenCalled();
    expect(loadDebate).not.toHaveBeenCalled();
    expect(saveDebate).not.toHaveBeenCalled();
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('hands the formatter the situation, its three interpretation texts and its graph attributes, with empty linked and conflict lists', async () => {
    const s = baseSituation() as Record<string, unknown>;
    s.graph_attributes = {
      assumes: ['an assumption'],
      steelman_vulnerability: 'the weak point',
      possible_fallacies: [{ fallacy: 'strawman', confidence: 'high', explanation: 'why' }],
    };
    mockTaxonomyState.situations = { nodes: [s] } as never;

    await useDebateStore.getState().createSituationDebate('sit-1');

    expect(formatSituationDebateContext).toHaveBeenCalledTimes(1);
    expect(vi.mocked(formatSituationDebateContext).mock.calls[0][1]).toEqual({
      id: 'sit-1',
      label: 'The situation',
      description: 'The situation description',
      interpretations: { accelerationist: 'acc view', safetyist: 'saf view', skeptic: 'skp view' },
      assumes: ['an assumption'],
      steelmanVulnerability: 'the weak point',
      possibleFallacies: [{ fallacy: 'strawman', confidence: 'high', explanation: 'why' }],
      linkedNodeDescriptions: [],
      conflictSummaries: [],
    });
  });

  it('a situation with no graph attributes passes undefined for the three attribute fields', async () => {
    await useDebateStore.getState().createSituationDebate('sit-1');
    const arg = vi.mocked(formatSituationDebateContext).mock.calls[0][1];
    expect(arg.assumes).toBeUndefined();
    expect(arg.steelmanVulnerability).toBeUndefined();
    expect(arg.possibleFallacies).toBeUndefined();
  });

  it('linked nodes are described "[id] label: description" in order, a repeated id once, and an id no camp holds is skipped', async () => {
    mockTaxonomyState.accelerationist = { nodes: [node('acc-1', 'A one', 'acc desc')] };
    mockTaxonomyState.safetyist = { nodes: [node('saf-1', 'S one', 'saf desc')] };
    const s = baseSituation();
    s.linked_nodes = ['saf-1', 'acc-1', 'saf-1', 'ghost-9'];
    mockTaxonomyState.situations = { nodes: [s] } as never;

    await useDebateStore.getState().createSituationDebate('sit-1');

    expect(vi.mocked(formatSituationDebateContext).mock.calls[0][1].linkedNodeDescriptions).toEqual([
      '[saf-1] S one: saf desc',
      '[acc-1] A one: acc desc',
    ]);
  });

  it('conflict summaries are "[claim_id] label — description (doc: stance; doc: stance)" in the situation\'s order; an unknown conflict id is skipped', async () => {
    mockTaxonomyState.conflicts = [
      { claim_id: 'c-1', claim_label: 'Claim one', description: 'Desc one', instances: [{ doc_id: 'd1', stance: 'for' }, { doc_id: 'd2', stance: 'against' }] },
      { claim_id: 'c-2', claim_label: 'Claim two', description: 'Desc two', instances: [] },
    ] as never;
    const s = baseSituation();
    s.conflict_ids = ['c-2', 'missing', 'c-1'];
    mockTaxonomyState.situations = { nodes: [s] } as never;

    await useDebateStore.getState().createSituationDebate('sit-1');

    expect(vi.mocked(formatSituationDebateContext).mock.calls[0][1].conflictSummaries).toEqual([
      '[c-2] Claim two — Desc two ()',
      '[c-1] Claim one — Desc one (d1: for; d2: against)',
    ]);
  });
});

describe('createSituationDebate: the topic synthesis and its fallbacks (t/1590 step 5)', () => {
  it('asks the synthesis prompt for the situation (label, description, interpretations, disagreement type, assumes, conflict summaries) and the store audience, with the taxonomy gemini model', async () => {
    const s = baseSituation() as Record<string, unknown>;
    s.graph_attributes = { assumes: ['an assumption'] };
    mockTaxonomyState.situations = { nodes: [s] } as never;
    useDebateStore.setState({ audience: 'policy' } as never);

    await useDebateStore.getState().createSituationDebate('sit-1');

    expect(situationTopicSynthesisPrompt).toHaveBeenCalledTimes(1);
    const [, arg, audience] = vi.mocked(situationTopicSynthesisPrompt).mock.calls[0];
    expect(arg).toEqual({
      label: 'The situation',
      description: 'The situation description',
      interpretations: baseSituation().interpretations,
      disagreementType: 'values',
      assumes: ['an assumption'],
      conflictSummaries: [],
    });
    expect(audience).toBe('policy');
    expect(mockApi.generateText).toHaveBeenCalledTimes(1);
    expect(mockApi.generateText.mock.calls[0][0]).toBe('mock-situation-topic-synthesis-prompt');
    expect(mockApi.generateText.mock.calls[0][1]).toBe('synthesis-model');
  });

  it('a synthesized proposition (trimmed) becomes the topic; the label stays the title; nothing is recorded', async () => {
    await useDebateStore.getState().createSituationDebate('sit-1');
    expect(createDebate.mock.calls[0][0]).toBe('A contestable resolution.');
    expect(createDebate.mock.calls[0][10]).toMatchObject({ title: 'The situation' });
    expect(recorded.filter(e => String(e.message).includes('Situation topic synthesis failed'))).toHaveLength(0);
  });

  it.each([
    ['an empty proposition', JSON.stringify({ proposition: '' })],
    ['a whitespace-only proposition', JSON.stringify({ proposition: '   ' })],
    ['no proposition field', JSON.stringify({ other: 'x' })],
    ['an unparseable response', 'not json at all'],
  ])('%s: the topic falls back to the label and ONE warn is recorded with the SituationTopicSynthesisFallback error', async (_n, text) => {
    mockApi.generateText.mockResolvedValue({ text });

    await useDebateStore.getState().createSituationDebate('sit-1');

    expect(createDebate.mock.calls[0][0]).toBe('The situation');
    const warns = recorded.filter(e => e.message === 'Situation topic synthesis failed — falling back to situation label');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({
      type: 'system.error', component: 'debate-store', level: 'warn',
      error: { name: 'SituationTopicSynthesisFallback', message: 'empty or malformed synthesis response', stack: undefined },
    });
  });

  it('a throwing synthesis falls back to the label and records the thrown error (name, String(err), stack) as a warn', async () => {
    const boom = new RangeError('backend down');
    mockApi.generateText.mockRejectedValue(boom);

    const id = await useDebateStore.getState().createSituationDebate('sit-1');

    expect(id).toBe('new-id');
    expect(createDebate.mock.calls[0][0]).toBe('The situation');
    const warns = recorded.filter(e => e.message === 'Situation topic synthesis failed — falling back to situation label');
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatchObject({
      type: 'system.error', component: 'debate-store', level: 'warn',
      error: { name: 'RangeError', message: String(boom), stack: boom.stack },
    });
  });
});

describe('createSituationDebate: the create, load, phase decision and save (t/1590 step 5)', () => {
  it('creates the debate with all three AI povers, user_is_pover false, the situations source type, the node id, the formatted context and the config, then loads it', async () => {
    const bounds = { maxConfrontationRounds: 1, maxArgumentationRounds: 2, maxConcludingRounds: 1 };

    await useDebateStore.getState().createSituationDebate('sit-1', {
      effectiveModel: 'm-x', protocolId: 'p-x', temperature: 0.3, audience: 'policy',
      useAdaptiveStaging: true, pacing: 'tight', phaseBoundsOverride: bounds,
    } as never);

    expect(createDebate).toHaveBeenCalledTimes(1);
    expect(createDebate.mock.calls[0]).toEqual([
      'A contestable resolution.',
      ['accelerationist', 'safetyist', 'skeptic'],
      false,
      'situations',
      'sit-1',
      'mock-situation-context',
      'm-x', 'p-x', 0.3, 'policy',
      { title: 'The situation', useAdaptiveStaging: true, pacing: 'tight', phaseBoundsOverride: bounds },
    ]);
    expect(loadDebate).toHaveBeenCalledWith('new-id');
  });

  it('without a config the optional arguments are undefined', async () => {
    await useDebateStore.getState().createSituationDebate('sit-1');
    expect(createDebate.mock.calls[0].slice(6)).toEqual([
      undefined, undefined, undefined, undefined,
      { title: 'The situation', useAdaptiveStaging: undefined, pacing: undefined, phaseBoundsOverride: undefined },
    ]);
  });

  // Quality (p/57#875): removing `await enterClarificationOrBegin(get)` passed every test.
  it('a watch-only debate begins and runs the opening statements, in order, between the load and the save, and returns the id', async () => {
    const beginDebate = vi.fn(async () => { order.push('begin'); });
    const runOpeningStatements = vi.fn(async () => { order.push('openings'); });
    const updatePhase = vi.fn();
    useDebateStore.setState({ activeDebate: makeSession({ id: 'new-id', user_is_pover: false }), beginDebate, runOpeningStatements, updatePhase } as never);

    const id = await useDebateStore.getState().createSituationDebate('sit-1');

    expect(id).toBe('new-id');
    expect(order).toEqual(['create', 'load', 'begin', 'openings', 'save']);
    expect(runOpeningStatements).toHaveBeenCalledWith('enterClarificationOrBegin');
    expect(updatePhase).not.toHaveBeenCalled();
    expect(saveDebate).toHaveBeenCalledWith('createSituationDebate');
  });

  it('a debate with a human seat waits in clarification: the phase is set, nothing begins, then the save', async () => {
    const beginDebate = vi.fn();
    const runOpeningStatements = vi.fn();
    const updatePhase = vi.fn((phase: string) => { order.push(`phase:${phase}`); });
    useDebateStore.setState({ activeDebate: makeSession({ id: 'new-id', user_is_pover: true }), beginDebate, runOpeningStatements, updatePhase } as never);

    await useDebateStore.getState().createSituationDebate('sit-1');

    expect(order).toEqual(['create', 'load', 'phase:clarification', 'save']);
    expect(beginDebate).not.toHaveBeenCalled();
    expect(runOpeningStatements).not.toHaveBeenCalled();
  });

  it('a failing createDebate stops the flow: no load, no save', async () => {
    createDebate.mockRejectedValue(new Error('create failed'));
    await expect(useDebateStore.getState().createSituationDebate('sit-1')).rejects.toThrow('create failed');
    expect(loadDebate).not.toHaveBeenCalled();
    expect(saveDebate).not.toHaveBeenCalled();
  });
});
