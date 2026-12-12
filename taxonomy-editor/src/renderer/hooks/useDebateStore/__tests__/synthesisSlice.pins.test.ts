// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1880 (t/1576): pins for the synthesisSlice.ts survivors of Quality's operator-mutation run on #6742 (p/418#11): the Resolution Analysis claim lookup,
// the argument map's string support, the evidence QBAF guard, the fact-check entry id, the policy lines and hasSourceDoc. Same harness as the
// characterization test.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi, mockTaxonomyState } from './storeTestHarness';
import { probingQuestionsPrompt } from '../../../prompts/debate';
import { synthEvaluatePrompt, synthMapPrompt } from '@lib/debate/prompts';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});
vi.doMock('@lib/debate/nodeIdUtils', async (importOriginal) => ({ ...(await importOriginal<typeof import('@lib/debate/nodeIdUtils')>()), nodeTypeFromId: vi.fn().mockReturnValue('pov') }));
const { useDebateStore } = await import('../../useDebateStore');

type Entry = Record<string, unknown>;
const entry = (id: string, speaker: string, content: string, over: Entry = {}): Entry =>
  ({ id, timestamp: '2026-05-01T00:00:00.000Z', type: 'statement', speaker, content, taxonomy_refs: [], metadata: {}, ...over });
const state = () => useDebateStore.getState();
const anNode = (id: string, text: string, over: Entry = {}) => ({ id, text, speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, base_strength: 0.5, scoring_method: 'unscored', bdi_category: 'belief', specificity: 'precise', ...over });

// One disagreement: the Resolution Analysis and the argument map are only kept when Phase 1 listed a disagreement (t/1895).
const SYNTH = { areas_of_agreement: [], areas_of_disagreement: [{ point: 'D', type: 'empirical' }], cruxes: [], unresolved_questions: [], taxonomy_coverage: [] };

/** Routes the synthesis passes by purpose; `prompts` collects every prompt sent to the model. */
function route(synth: unknown = SYNTH): string[] {
  const prompts: string[] = [];
  mockApi.generateText.mockImplementation(async (prompt: string, _m: string, _t: number, _x: unknown, opts?: { purpose?: string }) => {
    prompts.push(prompt);
    const purpose = opts?.purpose ?? '';
    const pick = (keys: string[]) => Object.fromEntries(Object.entries(synth as Record<string, unknown>).filter(([k]) => keys.includes(k)));
    if (/Extract/.test(purpose)) return { text: JSON.stringify(pick(['areas_of_agreement', 'areas_of_disagreement', 'cruxes', 'unresolved_questions'])) };
    if (/Map/.test(purpose)) return { text: JSON.stringify(pick(['taxonomy_coverage', 'argument_map'])) };
    if (/Evaluate/.test(purpose)) return { text: JSON.stringify(pick(['preferences'])) };
    if (prompt === 'mock-missing-args-prompt') return { text: JSON.stringify({ missing_arguments: [] }) };
    if (prompt === 'mock-taxonomy-refinement-prompt') return { text: JSON.stringify({ taxonomy_suggestions: [] }) };
    return { text: '{}' };
  });
  return prompts;
}

const seedDebate = (over: Record<string, unknown> = {}) =>
  useDebateStore.setState({
    debateModel: 'gemini-2.0-flash',
    activeDebate: makeSession({
      phase: 'debate',
      transcript: [entry('e1', 'accelerationist', 'Statement'), entry('e2', 'safetyist', 'Reply')],
      argument_network: { nodes: [anNode('AN-1', 'first claim')], edges: [] },
      ...over,
    }) as never,
  });

const concluding = () => state().activeDebate!.transcript.find(e => e.type === 'concluding')!.content as string;

beforeEach(() => {
  mockApi.generateText.mockReset();
  mockApi.generateTextWithSearch.mockReset();
  mockApi.generateTextWithSearch.mockResolvedValue({ text: '', searchQueries: [], citations: [] });
  mockApi.runEvidenceQbaf = vi.fn().mockResolvedValue(null);
  recorderMock.record.mockClear();
  mockTaxonomyState.accelerationist.nodes = [];
  mockTaxonomyState.safetyist.nodes = [];
  mockTaxonomyState.skeptic.nodes = [];
  mockTaxonomyState.situations.nodes = [];
  mockTaxonomyState.conflicts = [];
  mockTaxonomyState.policyRegistry = [];
});

describe('Resolution Analysis: the stronger side', () => {
  const prefs = (prevails: string, argument_map?: unknown[]) => ({
    ...SYNTH,
    preferences: [{ conflict: 'Cf', prevails, criterion: 'more_evidence', rationale: 'R' }],
    ...(argument_map ? { argument_map } : {}),
  });

  it('a C-id with a matching claim reads "<claimant>: "<claim>""', async () => {
    seedDebate(); route(prefs('C1', [{ claim_id: 'C1', claim: 'The claim', claimant: 'Safetyist' }]));
    await state().requestSynthesis();
    expect(concluding()).toContain('**Cf** — Stronger: Safetyist: "The claim" (more evidence)');
  });

  it('a C-id with no argument map is shown as is (the lookup needs both)', async () => {
    seedDebate(); route(prefs('C1'));
    await state().requestSynthesis();
    expect(concluding()).toContain('**Cf** — Stronger: C1 (more evidence)');
    expect(state().debateError).toBeNull();
  });

  it('a C-id with no matching claim is shown as is', async () => {
    seedDebate(); route(prefs('C7', [{ claim_id: 'C1', claim: 'The claim', claimant: 'Safetyist' }]));
    await state().requestSynthesis();
    expect(concluding()).toContain('**Cf** — Stronger: C7 (more evidence)');
  });

  it('a prevails that is not a C-id is never looked up, even when a claim carries that id', async () => {
    seedDebate(); route(prefs('the safetyist', [{ claim_id: 'the safetyist', claim: 'Looked up?', claimant: 'Safetyist' }]));
    await state().requestSynthesis();
    expect(concluding()).toContain('**Cf** — Stronger: the safetyist (more evidence)');
    expect(concluding()).not.toContain('Looked up?" (more');
  });
});

describe('argument map support lines', () => {
  it('a string support is printed as is, an object support by its claim id, scheme and warrant', async () => {
    seedDebate();
    route({ ...SYNTH, argument_map: [{ claim_id: 'C1', claim: 'X', claimant: 'Safetyist', supported_by: ['C2 plain', { claim_id: 'C3', scheme: 'from_example', warrant: 'W3' }, { claim_id: 'C4' }] }] });
    await state().requestSynthesis();
    const md = concluding();
    expect(md).toContain('  - Supported by: C2 plain\n');
    expect(md).toContain('  - Supported by C3 (from example): W3\n');
    expect(md).toMatch(/\n {2}- Supported by C4(\n|$)/);
    expect(md).not.toContain('Supported by undefined');
  });
});

describe('evidence QBAF pass guard', () => {
  it('runs for a network with nodes and not at all for an empty one or none', async () => {
    seedDebate({ argument_network: { nodes: [anNode('AN-1', 'first')], edges: [] } }); route();
    await state().requestSynthesis();
    expect(mockApi.runEvidenceQbaf).toHaveBeenCalledTimes(1);

    mockApi.runEvidenceQbaf = vi.fn().mockResolvedValue(null);
    seedDebate({ argument_network: { nodes: [], edges: [] } }); route();
    await state().requestSynthesis();
    expect(mockApi.runEvidenceQbaf).not.toHaveBeenCalled();

    seedDebate({ argument_network: undefined }); route();
    recorderMock.record.mockClear();
    await state().requestSynthesis();
    expect(mockApi.runEvidenceQbaf).not.toHaveBeenCalled();
    expect(state().debateError).toBeNull();
    expect(recorderMock.record.mock.calls.map(c => c[0]).filter(r => r.type === 'system.error' && /QBAF/.test(String(r.message)))).toEqual([]);
  });
});

describe('the fact-check entry id', () => {
  const CLAIM = 'Several states passed the measure during the last legislative session.';
  it('the points attach under the fact-check entry just added (the last transcript entry), not the checked entry', async () => {
    mockTaxonomyState.accelerationist.nodes = [{ id: 'acc-beliefs-001', label: 'A1', category: 'Beliefs', description: 'dA' }];
    useDebateStore.setState({
      activeDebate: makeSession({
        phase: 'debate',
        transcript: [entry('e1', 'accelerationist', CLAIM), entry('e2', 'safetyist', 'Later reply')],
      }) as never,
    });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'ok', sources: [], points: [{ text: 'Point one' }] }) });
    await state().factCheckSelection(CLAIM, 'e1');
    const transcript = state().activeDebate!.transcript;
    const last = transcript[transcript.length - 1];
    const nodes = state().activeDebate!.argument_network!.nodes;
    const point = nodes.find(n => n.text === 'Point one')!;
    expect(last.id).not.toBe('e2');
    expect(point.source_entry_id).toBe(last.id);
    expect(nodes.find(n => n.speaker === 'system' && n.text !== 'Point one')!.source_entry_id).toBe('e1');
  });
});

describe('policy lines in the synthesis input', () => {
  it('the first 10 registry entries go to the evaluate prompt as "<id>: <action>" lines', async () => {
    mockTaxonomyState.policyRegistry = Array.from({ length: 12 }, (_, i) => ({ id: `pol-${String(i + 1).padStart(3, '0')}`, action: `Action ${i + 1}` }));
    seedDebate(); route(); vi.mocked(synthEvaluatePrompt).mockClear();
    await state().requestSynthesis();
    const ctx = String(vi.mocked(synthEvaluatePrompt).mock.calls[0][3]);
    expect(ctx).toContain('=== POLICY REGISTRY');
    expect(ctx).toContain('pol-001: Action 1\npol-002: Action 2');
    expect(ctx).toContain('pol-010: Action 10');
    expect(ctx).not.toContain('pol-011');
  });

  it('an empty registry sends no policy section', async () => {
    mockTaxonomyState.policyRegistry = [];
    seedDebate(); route(); vi.mocked(synthEvaluatePrompt).mockClear();
    await state().requestSynthesis();
    expect(vi.mocked(synthEvaluatePrompt).mock.calls[0][3]).toBe('');
  });
});

describe('hasSourceDoc', () => {
  const run = async (source_type: string) => {
    seedDebate({ source_type });
    vi.mocked(probingQuestionsPrompt).mockClear();
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ questions: [{ text: 'Q', targets: [] }] }) });
    await state().requestProbingQuestions();
    return vi.mocked(probingQuestionsPrompt).mock.calls[0];
  };

  it('probing questions: true for a document or a url, false for a typed topic', async () => {
    expect((await run('document'))[3]).toBe(true);
    expect((await run('url'))[3]).toBe(true);
    expect((await run('topic'))[3]).toBe(false);
  });

  it('synthesis: the map prompt gets true for a document or a url, false for a typed topic', async () => {
    const flag = async (source_type: string) => {
      seedDebate({ source_type }); route(); vi.mocked(synthMapPrompt).mockClear();
      await state().requestSynthesis();
      return vi.mocked(synthMapPrompt).mock.calls[0][3];
    };
    expect(await flag('document')).toBe(true);
    expect(await flag('url')).toBe(true);
    expect(await flag('topic')).toBe(false);
  });
});

describe('empty lists print no heading', () => {
  it('no disagreements, preferences or unresolved questions: none of their headings appear', async () => {
    seedDebate(); route({ ...SYNTH, areas_of_disagreement: [], preferences: [], unresolved_questions: [] });
    await state().requestSynthesis();
    const md = concluding();
    expect(md).not.toContain('## Areas of Disagreement');
    expect(md).not.toContain('## Resolution Analysis');
    expect(md).not.toContain('## Unresolved Questions');
  });

  it('a list that has entries prints its heading', async () => {
    seedDebate(); route({ ...SYNTH, preferences: [{ conflict: 'Cf', prevails: 'undecidable', rationale: 'R' }], unresolved_questions: ['U1'] });
    await state().requestSynthesis();
    const md = concluding();
    expect(md).toContain('## Areas of Disagreement');
    expect(md).toContain('## Resolution Analysis');
    expect(md).toContain('## Unresolved Questions');
  });
});
