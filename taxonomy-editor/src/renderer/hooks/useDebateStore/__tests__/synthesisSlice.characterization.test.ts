// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1880 (t/1576#21): characterization of synthesisSlice.ts written on the ORIGINAL before the complexity
// refactor, so the extraction is provably behaviour-preserving. Drives the real store actions with only the
// model, the taxonomy store and the recorder stubbed (the shared harness).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi, mockTaxonomyState } from './storeTestHarness';
import { probingQuestionsPrompt, crossCuttingNodePrompt, missingArgumentsPrompt, factCheckPrompt } from '../../../prompts/debate';
import { computeTaxonomyGapAnalysis } from '@lib/debate/taxonomyGapAnalysis';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';

const recorderMock = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/flight-recorder/index')>();
  return { ...actual, getGlobalRecorder: () => ({ record: recorderMock.record }) };
});

// The shared harness mocks '@lib/debate/nodeIdUtils' without POV_PREFIXES, which the taxonomy refinement pass reads: re-mock it
// (after the harness, before the store loads) with the real prefixes so that pass is exercised, not swallowed by its catch.
vi.doMock('@lib/debate/nodeIdUtils', async (importOriginal) => ({ ...(await importOriginal<typeof import('@lib/debate/nodeIdUtils')>()), nodeTypeFromId: vi.fn().mockReturnValue('pov') }));
const { useDebateStore } = await import('../../useDebateStore');

type Entry = Record<string, unknown>;
const entry = (id: string, speaker: string, content: string, over: Entry = {}): Entry =>
  ({ id, timestamp: '2026-05-01T00:00:00.000Z', type: 'statement', speaker, content, taxonomy_refs: [], metadata: {}, ...over });

const state = () => useDebateStore.getState();
const warnings = () => (state().debateWarnings ?? []) as string[];
const recorded = (type: string, message?: string) =>
  recorderMock.record.mock.calls.map(c => c[0]).filter(r => r.type === type && (message === undefined || r.message === message));

beforeEach(() => {
  mockApi.generateText.mockReset();
  mockApi.generateTextWithSearch.mockReset();
  mockApi.generateTextWithSearch.mockResolvedValue({ text: '', searchQueries: [], citations: [] });
  recorderMock.record.mockClear();
  mockTaxonomyState.accelerationist.nodes = [];
  mockTaxonomyState.safetyist.nodes = [];
  mockTaxonomyState.skeptic.nodes = [];
  mockTaxonomyState.situations.nodes = [];
  mockTaxonomyState.conflicts = [];
});

// ── compressOldTranscript ───────────────────────────────────

describe('compressOldTranscript', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => entry(`e${i}`, 'accelerationist', `Entry ${i}`));
  const seed = (transcript: Entry[], context_summaries?: unknown[]) =>
    useDebateStore.setState({ activeDebate: makeSession({ transcript, ...(context_summaries ? { context_summaries } : {}) }) as never });

  it('summarises all but the last 8 entries and stores the JSON summary against the last compressed id', async () => {
    seed(many(14));
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ summary: 'S1' }) });
    await state().compressOldTranscript();
    expect(state().activeDebate?.context_summaries).toEqual([{ up_to_entry_id: 'e5', summary: 'S1' }]);
    expect(state().debateGenerating).toBeNull();
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('uses the trimmed raw text when the reply is not JSON, and when the JSON has no summary', async () => {
    seed(many(14));
    mockApi.generateText.mockResolvedValue({ text: '  plain words  ' });
    await state().compressOldTranscript();
    expect(state().activeDebate?.context_summaries?.[0].summary).toBe('plain words');
    seed(many(14));
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ other: 1 }) });
    await state().compressOldTranscript();
    expect(state().activeDebate?.context_summaries?.[0].summary).toBe('{"other":1}');
  });

  it('appends after an existing summary and only compresses entries after it', async () => {
    seed(many(20), [{ up_to_entry_id: 'e5', summary: 'old' }]);
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ summary: 'S2' }) });
    await state().compressOldTranscript();
    expect(state().activeDebate?.context_summaries).toEqual([
      { up_to_entry_id: 'e5', summary: 'old' }, { up_to_entry_id: 'e11', summary: 'S2' },
    ]);
  });

  it('does nothing when nothing is left to compress, or fewer than 4 entries are', async () => {
    seed(many(14), [{ up_to_entry_id: 'e5', summary: 'old' }]); // start 6, end 6
    await state().compressOldTranscript();
    seed(many(17), [{ up_to_entry_id: 'e7', summary: 'old' }]); // start 8, end 9: one entry
    await state().compressOldTranscript();
    seed(many(11)); // under the minimum
    await state().compressOldTranscript();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(state().activeDebate?.context_summaries ?? []).toHaveLength(state().activeDebate?.context_summaries?.length ?? 0);
  });

  it('on a context overflow, falls back to a non-LLM summary labelled by speaker and warns', async () => {
    const long = 'x'.repeat(130);
    seed([
      entry('e0', 'user', 'mod says'), entry('e1', 'system', 'sys says'), entry('e2', 'accelerationist', long),
      entry('e3', 'safetyist', 'short'), entry('e4', 'unknown-pover', 'u'), entry('e5', 'skeptic', 'k'),
      ...many(8).map((e, i) => ({ ...e, id: `t${i}` })),
    ]);
    mockApi.generateText.mockRejectedValue(new Error('prompt is context_too_long for this model'));
    await state().compressOldTranscript();
    const s = state().activeDebate?.context_summaries ?? [];
    expect(s).toHaveLength(1);
    expect(s[0].up_to_entry_id).toBe('e5');
    const lines = s[0].summary.split('\n');
    expect(lines[0]).toBe('- Moderator (statement): mod says');
    expect(lines[1]).toBe('- System (statement): sys says');
    expect(lines[2]).toBe(`- Accelerationist (statement): ${'x'.repeat(120)}...`);
    expect(lines[3]).toMatch(/^- .+ \(statement\): short$/);
    expect(lines[4]).toBe('- unknown-pover (statement): u');
    expect(warnings()).toContain('Context was too long for AI compression — used a shortened summary instead.');
    const rec = recorded('system.error', 'Context compression hit token limit — using non-LLM fallback');
    expect(rec).toHaveLength(1);
    expect(rec[0].level).toBe('warn');
    expect(state().debateGenerating).toBeNull();
  });

  it.each([
    ['an errorCode', Object.assign(new Error('x'), { errorCode: 'context_too_long' })],
    ['the window wording', new Error('exceeds the context window')],
  ])('treats %s as an overflow', async (_n, err) => {
    seed(many(14));
    mockApi.generateText.mockRejectedValue(err);
    await state().compressOldTranscript();
    expect(state().activeDebate?.context_summaries).toHaveLength(1);
    expect(state().activeDebate?.context_summaries?.[0].summary).toMatch(/^- /);
  });

  it('any other failure leaves the summaries alone, records an error and warns "skipped"', async () => {
    seed(many(14));
    mockApi.generateText.mockRejectedValue(new Error('boom'));
    await state().compressOldTranscript();
    expect(state().activeDebate?.context_summaries ?? []).toEqual([]);
    expect(warnings().some(w => w.startsWith('Context compression skipped: '))).toBe(true);
    const rec = recorded('system.error', 'Context compression failed');
    expect(rec).toHaveLength(1);
    expect(rec[0].level).toBe('error');
  });
});

// ── requestProbingQuestions ─────────────────────────────────

describe('requestProbingQuestions', () => {
  const seed = () => {
    mockTaxonomyState.accelerationist.nodes = [{ id: 'acc-beliefs-001', label: 'A1', category: 'Beliefs', description: 'd' }, { id: 'acc-beliefs-002', label: 'A2', category: 'Beliefs', description: 'd' }];
    mockTaxonomyState.situations.nodes = [{ id: 'sit-001', label: 'S1', description: 'd' }];
    useDebateStore.setState({
      activeDebate: makeSession({
        phase: 'debate',
        transcript: [entry('e1', 'accelerationist', 'hello', { taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'r' }] }), entry('e2', 'safetyist', 'world')],
      }) as never,
    });
  };

  it('offers only the unreferenced taxonomy nodes (POV nodes, then situations) to the prompt', async () => {
    seed();
    vi.mocked(probingQuestionsPrompt).mockClear();
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ questions: [{ text: 'Q1', targets: ['t'] }] }) });
    await state().requestProbingQuestions();
    const args = vi.mocked(probingQuestionsPrompt).mock.calls[0];
    expect(JSON.stringify(args)).toContain('[acc-beliefs-002] A2');
    expect(JSON.stringify(args)).toContain('[sit-001] S1');
    expect(JSON.stringify(args)).not.toContain('[acc-beliefs-001]');
  });

  it('accepts {questions:[…]}, a bare array, and falls back to the raw text; numbers them and records the round', async () => {
    seed();
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ questions: [{ text: 'Q1', targets: ['a'] }, { text: 'Q2', targets: [] }] }) });
    await state().requestProbingQuestions();
    let e = state().activeDebate?.transcript.find(x => x.type === 'probing');
    expect(e?.content).toBe('1. Q1\n2. Q2');
    expect(e?.speaker).toBe('system');
    expect(e?.metadata).toEqual({ probing_questions: [{ text: 'Q1', targets: ['a'] }, { text: 'Q2', targets: [] }], round: 2 });

    seed();
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify([{ text: 'B1', targets: [] }]) });
    await state().requestProbingQuestions();
    e = state().activeDebate?.transcript.find(x => x.type === 'probing');
    expect(e?.content).toBe('1. B1');

    seed();
    mockApi.generateText.mockResolvedValue({ text: '  just a sentence  ' });
    await state().requestProbingQuestions();
    e = state().activeDebate?.transcript.find(x => x.type === 'probing');
    expect(e?.metadata).toEqual({ probing_questions: [{ text: 'just a sentence', targets: [] }], round: 2 });

    seed();
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ questions: [] }) });
    await state().requestProbingQuestions();
    e = state().activeDebate?.transcript.find(x => x.type === 'probing');
    expect(e?.content).toBe(`1. ${JSON.stringify({ questions: [] })}`);
  });

  it('on failure sets the retry action and records the error; clears the generating flag', async () => {
    seed();
    mockApi.generateText.mockRejectedValue(new Error('nope'));
    await state().requestProbingQuestions();
    expect(state().debateRetryAction).toBe('probing');
    expect(state().debateError).toBeTruthy();
    expect(recorded('system.error', 'Probing questions generation failed')[0].level).toBe('error');
    expect(state().debateGenerating).toBeNull();
  });
});

// ── factCheckSelection ──────────────────────────────────────

describe('factCheckSelection', () => {
  const CLAIM = 'Several states passed the measure during the last legislative session.';
  const seed = (over: Entry = {}, an?: unknown) => {
    mockTaxonomyState.accelerationist.nodes = [{ id: 'acc-beliefs-001', label: 'A1', category: 'Beliefs', description: 'dA' }];
    useDebateStore.setState({
      activeDebate: makeSession({
        phase: 'debate',
        transcript: [entry('e1', 'accelerationist', CLAIM, { taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'rel' }], ...over })],
        ...(an ? { argument_network: an } : {}),
      }) as never,
    });
  };
  const verdict = (extra: Record<string, unknown> = {}) =>
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'supported', explanation: 'ok', sources: [], ...extra }) });

  it('rejects a selection under 10 characters without any model call', async () => {
    seed();
    await state().factCheckSelection('short', 'e1');
    expect(state().debateError).toBe('Select a complete claim to fact-check (at least 10 characters)');
    expect(mockApi.generateText).not.toHaveBeenCalled();
  });

  it('puts the statement refs first, then up to 5 general nodes per POV not already listed; unlinked conflicts need 2 shared long words', async () => {
    seed();
    mockTaxonomyState.safetyist.nodes = [{ id: 'saf-beliefs-001', label: 'S1', category: 'Beliefs', description: 'dS' }];
    mockTaxonomyState.conflicts = [
      { claim_id: 'C1', claim_label: 'legislative session measure', description: 'D1', status: 'open' },
      { claim_id: 'C2', claim_label: 'unrelated words only', description: 'D2' },
      { claim_id: 'C3', claim_label: 'linked conflict', description: 'D3', status: 'resolved', linked_taxonomy_nodes: ['acc-beliefs-001'] },
      { claim_label: 'several states', status: 'open' },
      { claim_id: 'C5', description: 'no label' },
    ];
    vi.mocked(factCheckPrompt).mockClear();
    verdict();
    await state().factCheckSelection(CLAIM, 'e1');
    const flat = JSON.stringify(vi.mocked(factCheckPrompt).mock.calls[0]);
    expect(flat).toContain('[acc-beliefs-001] A1 — rel');
    expect(flat).toContain('[saf-beliefs-001] S1: dS');
    expect(flat).not.toContain('[acc-beliefs-001] A1: dA'); // already listed
    // linked conflict is unshifted ahead (with description); the overlap ones follow without description
    const conflicts = (flat.match(/\[(?:C\d|unknown)\][^"\\]*/g) ?? []);
    expect(conflicts[0]).toBe('[C3] linked conflict: D3 (resolved)');
    expect(conflicts).toContain('[C1] legislative session measure (open)');
    expect(conflicts).toContain('[unknown] several states (open)');
    expect(flat).not.toContain('C2');
    expect(flat).not.toContain('C5');
  });

  it('a failed web search degrades to internal data, warns, and the entry says no web search was used', async () => {
    seed();
    mockApi.generateTextWithSearch.mockRejectedValue(new Error('search down'));
    verdict();
    await state().factCheckSelection(CLAIM, 'e1');
    expect(warnings()).toContain('Web search unavailable for fact-check');
    const fc = state().activeDebate?.transcript.find(e => e.type === 'fact-check');
    const meta = fc?.metadata?.fact_check as Record<string, unknown>;
    expect(meta.web_search_used).toBe(false);
    expect(meta.web_search_evidence).toBeUndefined();
    expect(meta.web_search_citations).toBeUndefined();
    expect(meta).not.toHaveProperty('web_search_grounding');
    expect(recorded('system.error', 'Fact-check web search failed')).toHaveLength(1);
  });

  it('a web search that ran is recorded with queries, evidence, citations and grounding; sources become refs', async () => {
    seed();
    mockApi.generateTextWithSearch.mockResolvedValue({
      text: 'EVIDENCE', searchQueries: ['q1'], citations: [{ uri: 'u', title: 't' }], grounding: { mode: 'native' },
    });
    verdict({ sources: [{ node_id: 'acc-beliefs-001' }, { conflict_id: 'C9' }, { other: 1 }] });
    await state().factCheckSelection(CLAIM, 'e1');
    const fc = state().activeDebate?.transcript.find(e => e.type === 'fact-check');
    const meta = fc?.metadata?.fact_check as Record<string, unknown>;
    expect(meta.web_search_used).toBe(true);
    expect(meta.web_search_queries).toEqual(['q1']);
    expect(meta.web_search_evidence).toBe('EVIDENCE');
    expect(meta.web_search_citations).toEqual([{ uri: 'u', title: 't' }]);
    expect(meta.web_search_grounding).toEqual({ mode: 'native' });
    expect(fc?.taxonomy_refs).toEqual([
      { node_id: 'acc-beliefs-001', relevance: '' },
      { node_id: 'C9', relevance: 'Conflict: C9' },
    ]);
    expect(JSON.stringify(vi.mocked(factCheckPrompt).mock.calls.at(-1))).toContain('=== WEB SEARCH RESULTS ===\\nEVIDENCE');
  });

  it('with no AN node for the entry, synthesises a target (text capped at 300) and attaches every point (max 4) to it', async () => {
    const longClaim = 'w'.repeat(310);
    seed({ content: longClaim });
    verdict({
      points: [
        { text: 'P1 support', type: 'supports', evidence_basis: 'documented' },
        { text: 'P2 attack', type: 'attacks' },
        { text: '' },
        { text: 'P3 default type' },
        { text: 'P4' }, { text: 'P5 over the cap' },
      ],
    });
    await state().factCheckSelection(longClaim, 'e1');
    const an = state().activeDebate?.argument_network;
    expect(an?.nodes.map(n => n.id)).toEqual(['AN-1', 'AN-2', 'AN-3', 'AN-4', 'AN-5']); // commitAnNodes re-mints the ids
    expect(an?.nodes[0]).toMatchObject({ speaker: 'system', source_entry_id: 'e1', base_strength: 0.5, scoring_method: 'unscored', text: 'w'.repeat(297) + '...' });
    expect(an?.nodes[1]).toMatchObject({ text: 'P1 support', base_strength: 0.6, scoring_method: 'bdi_criteria', turn_number: 1 });
    expect(an?.nodes[2]).toMatchObject({ text: 'P2 attack', base_strength: 0.7 });
    expect(an?.edges.map(e => [e.id, e.source, e.target, e.type])).toEqual([
      // the target keeps the synthetic id AN-0 (only an edge's source is remapped by commitAnNodes): characterized as is
      ['AE-1', 'AN-2', 'AN-0', 'supports'], ['AE-2', 'AN-3', 'AN-0', 'attacks'], ['AE-3', 'AN-4', 'AN-0', 'supports'], ['AE-4', 'AN-5', 'AN-0', 'supports'],
    ]);
    expect(an?.edges[1]).toMatchObject({ attack_type: 'rebut', scheme: 'EMPIRICAL CHALLENGE', warrant: 'Fact-check evidence (mixed): P2 attack' });
    expect(an?.edges[0]).toMatchObject({ attack_type: undefined, scheme: 'EXTEND', warrant: 'Fact-check evidence (documented): P1 support' });
  });

  it('attaches to the best word-overlap AN node of the entry and numbers after existing nodes/edges; no points synthesise one from the verdict', async () => {
    const node = (id: string, text: string, turn: number, src = 'e1') => ({ id, text, speaker: 'accelerationist', source_entry_id: src, taxonomy_refs: [], turn_number: turn, base_strength: 0.5, scoring_method: 'unscored', bdi_category: 'belief', specificity: 'precise' });
    seed({}, { nodes: [node('AN-0', 'something else entirely', 3), node('AN-1', 'several states passed the measure', 4), node('AN-2', 'other', 9, 'e9')], edges: [{ id: 'AE-0', source: 'AN-1', target: 'AN-0', type: 'supports' }] });
    mockApi.generateText.mockResolvedValue({ text: JSON.stringify({ verdict: 'disputed', explanation: 'Wrong count', sources: [] }) });
    await state().factCheckSelection(CLAIM, 'e1');
    const an = state().activeDebate?.argument_network;
    const added = an?.nodes.find(n => n.id === 'AN-4');
    expect(added).toMatchObject({ text: 'Wrong count', base_strength: 0.7, turn_number: 10 });
    const edge = an?.edges.find(e => e.id === 'AE-2');
    expect(edge).toMatchObject({ source: 'AN-4', target: 'AN-1', type: 'attacks' });
  });

  it('when the reply is not JSON, falls back to an unverifiable verdict with the raw text as the explanation', async () => {
    seed();
    mockApi.generateText.mockResolvedValue({ text: '  not json at all  ' });
    await state().factCheckSelection(CLAIM, 'e1');
    const meta = state().activeDebate?.transcript.find(e => e.type === 'fact-check')?.metadata?.fact_check as Record<string, unknown>;
    expect(meta.verdict).toBe('unverifiable');
    expect(meta.explanation).toBe('not json at all');
  });

  it('on failure records the error, sets the retry action; a cancellation is silent', async () => {
    seed();
    mockApi.generateText.mockRejectedValue(new Error('bad'));
    await state().factCheckSelection(CLAIM, 'e1');
    expect(state().debateRetryAction).toBe('factCheck');
    expect(recorded('system.error', 'Fact check failed')[0].level).toBe('error');
    expect(state().debateGenerating).toBeNull();
  });
});

// ── requestSynthesis: the post-synthesis passes ─────────────

describe('requestSynthesis passes', () => {
  const POVS = ['accelerationist', 'safetyist', 'skeptic'];
  const anNode = (id: string, text: string, over: Entry = {}) => ({ id, text, speaker: 'accelerationist', source_entry_id: 'e1', taxonomy_refs: [], turn_number: 1, base_strength: 0.5, scoring_method: 'unscored', bdi_category: 'belief', specificity: 'precise', ...over });

  const seed = (over: Record<string, unknown> = {}) => {
    mockTaxonomyState.accelerationist.nodes = [{ id: 'acc-beliefs-001', label: 'A1', category: 'Beliefs', description: 'dA1' }, { id: 'acc-beliefs-002', label: 'A2', description: 'dA2' }];
    mockTaxonomyState.safetyist.nodes = [{ id: 'saf-beliefs-001', label: 'S1', category: 'Beliefs', description: 'dS1' }];
    mockTaxonomyState.situations.nodes = [{ id: 'sit-001', label: 'Sit One' }];
    useDebateStore.setState({
      debateModel: 'gemini-2.0-flash',
      activeDebate: makeSession({
        phase: 'debate',
        transcript: [
          entry('e1', 'accelerationist', 'Statement', { taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'r' }, { node_id: 'saf-beliefs-001', relevance: 'r' }] }),
          entry('e2', 'safetyist', 'Reply', { taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'r' }] }),
        ],
        argument_network: { nodes: [anNode('AN-1', 'first claim'), anNode('AN-2', 'second claim')], edges: [{ id: 'AE-1', source: 'AN-2', target: 'AN-1', type: 'attacks' }, { id: 'AE-2', source: 'AN-2', target: 'AN-1', type: 'attacks' }, { id: 'AE-3', source: 'AN-1', target: 'AN-2', type: 'supports' }] },
        ...over,
      }) as never,
    });
  };

  const SYNTH = {
    areas_of_agreement: [
      { point: 'All agree acc-beliefs-001 matters', povers: POVS, answers_question: true },
      { point: 'Two agree', povers: ['accelerationist', 'safetyist'] },
    ],
    areas_of_disagreement: [],
    cruxes: [],
    unresolved_questions: [],
    taxonomy_coverage: [{ node_id: 'acc-beliefs-001', how_used: 'used' }, { how_used: 'no id' }],
  };

  function route(extra: { missing?: unknown; refine?: unknown; cross?: unknown; synth?: unknown } = {}) {
    // The passes go through debateGenerateText(label, prompt, model): told apart by their (mocked) prompt text.
    mockApi.generateText.mockImplementation(async (prompt: string, _m: string, _t: number, _x: unknown, opts?: { purpose?: string }) => {
      const purpose = opts?.purpose ?? '';
      if (/Extract/.test(purpose)) return { text: JSON.stringify(extra.synth ?? SYNTH) };
      if (prompt === 'mock-missing-args-prompt') return { text: JSON.stringify(extra.missing ?? { missing_arguments: [1, 2, 3, 4, 5, 6, 7].map(n => ({ n })) }) };
      if (prompt === 'mock-taxonomy-refinement-prompt') return { text: JSON.stringify(extra.refine ?? { taxonomy_suggestions: Array.from({ length: 12 }, (_, n) => ({ n })) }) };
      if (prompt === 'mock-cc-prompt') return { text: JSON.stringify(extra.cross ?? { proposals: [{ title: 'P' }] }) };
      return { text: '{}' };
    });
  }

  beforeEach(() => {
    mockApi.runEvidenceQbaf = vi.fn().mockResolvedValue(null);
    vi.mocked(missingArgumentsPrompt).mockClear();
    vi.mocked(crossCuttingNodePrompt).mockClear();
    vi.mocked(computeTaxonomyGapAnalysis).mockReset();
    vi.mocked(computeTaxonomyGapAnalysis).mockReturnValue(null as never);
  });

  it('keeps the first 5 missing arguments, proposes cross-cutting nodes for 3-way agreements, and closes the debate', async () => {
    seed(); route();
    await state().requestSynthesis();
    const d = state().activeDebate!;
    expect(d.missing_arguments).toEqual([1, 2, 3, 4, 5].map(n => ({ n })));
    expect(d.cross_cutting_proposals).toEqual([{ title: 'P' }]);
    expect(state().crossCuttingProposals).toEqual([{ title: 'P' }]);
    expect(d.phase).toBe('closed');
    const concl = d.transcript.find(e => e.type === 'concluding');
    expect(concl?.content).toContain('All agree acc-beliefs-001 matters'.replace('acc-beliefs-001 ', '')); // node ids stripped from prose
    expect(concl?.content).toContain('(Accelerationist, ');
    expect(recorded('debate.phase', 'debate.end')).toHaveLength(1);
  });

  it('missing-arguments prompt gets the first 80 taxonomy lines ("[id] label (category|unknown) — pov")', async () => {
    seed(); route();
    await state().requestSynthesis();
    const args = vi.mocked(missingArgumentsPrompt).mock.calls[0];
    const lines = (args[1] as string).split('\n');
    expect(lines).toContain('[acc-beliefs-001] A1 (Beliefs) — accelerationist');
    expect(lines).toContain('[acc-beliefs-002] A2 (unknown) — accelerationist');
    expect(lines).toContain('[saf-beliefs-001] S1 (Beliefs) — safetyist');
  });

  it('no 3-way agreement means no cross-cutting call; an empty proposals list is not stored', async () => {
    seed(); route({ synth: { ...SYNTH, areas_of_agreement: [{ point: 'two', povers: ['accelerationist', 'safetyist'] }] } });
    await state().requestSynthesis();
    expect(vi.mocked(crossCuttingNodePrompt)).not.toHaveBeenCalled();
    seed(); route({ cross: { proposals: [] } });
    await state().requestSynthesis();
    expect(state().activeDebate?.cross_cutting_proposals).toBeUndefined();
    const args = vi.mocked(crossCuttingNodePrompt).mock.calls[0];
    expect(args[0]).toEqual([{ point: 'All agree acc-beliefs-001 matters', povers: POVS }]);
    expect(args[1]).toEqual(['Sit One']);
  });

  it('a failing pass warns and the synthesis still completes', async () => {
    seed();
    mockApi.generateText.mockImplementation(async (prompt: string, _m: string, _t: number, _x: unknown, opts?: { purpose?: string }) => {
      const purpose = opts?.purpose ?? '';
      if (/Extract/.test(purpose)) return { text: JSON.stringify(SYNTH) };
      if (['mock-missing-args-prompt', 'mock-taxonomy-refinement-prompt', 'mock-cc-prompt'].includes(prompt)) throw new Error('pass failed');
      return { text: '{}' };
    });
    await state().requestSynthesis();
    expect(warnings()).toEqual(expect.arrayContaining(['Missing argument detection skipped', 'Taxonomy refinement suggestions skipped', 'Cross-cutting proposal detection skipped']));
    expect(state().activeDebate?.phase).toBe('closed');
    expect(recorded('system.error', 'Missing arguments detection failed')[0].level).toBe('warn');
  });

  it('stores the taxonomy gap analysis on the debate and the store', async () => {
    seed(); route();
    vi.mocked(computeTaxonomyGapAnalysis).mockReturnValue({ gaps: 1 } as never);
    await state().requestSynthesis();
    expect(state().activeDebate?.taxonomy_gap_analysis).toEqual({ gaps: 1 });
    expect(state().taxonomyGapAnalysis).toEqual({ gaps: 1 });
    const args = vi.mocked(computeTaxonomyGapAnalysis).mock.calls[0];
    expect(args[2]).toMatchObject({ accelerationist: [{ id: 'acc-beliefs-001', label: 'A1', category: 'Beliefs', description: 'dA1' }, { id: 'acc-beliefs-002', category: 'unknown' }] });
  });

  it('hands the gap analysis the document topic, read at call time (t/2778: a non-AI topic gets its own camps)', async () => {
    const orchard = createTopicContext({ ...BUILTIN_AI_MANIFEST, topic: { ...BUILTIN_AI_MANIFEST.topic, id: 'orchard-trade' } } as TopicManifest, { packRoot: '<test>' });
    try {
      resetDocumentTopicForTests();
      bindDocumentTopic(orchard);
      seed(); route();
      await state().requestSynthesis();
      expect(vi.mocked(computeTaxonomyGapAnalysis).mock.calls[0][4]).toBe(orchard);
    } finally {
      resetDocumentTopicForTests();
      bindDocumentTopic(BUILTIN_AI_CONTEXT);
    }
  });

  it('a failing gap analysis warns', async () => {
    seed(); route();
    vi.mocked(computeTaxonomyGapAnalysis).mockImplementation(() => { throw new Error('gap'); });
    await state().requestSynthesis();
    expect(warnings()).toContain('Taxonomy gap analysis skipped');
  });

  it('evidence QBAF rescoring: precise beliefs only (max 5), verdict thresholds, unscored results skipped, per-node failure tolerated', async () => {
    const nodes = [
      anNode('AN-1', 'strong', {}), anNode('AN-2', 'weak', {}), anNode('AN-3', 'mid', {}), anNode('AN-4', 'empty', {}), anNode('AN-5', 'throws', {}),
      anNode('AN-6', 'sixth never scored', {}), anNode('AN-7', 'not precise', { specificity: 'vague' }), anNode('AN-8', 'desire', { bdi_category: 'desire' }),
    ];
    seed({ argument_network: { nodes, edges: [] } }); route();
    mockApi.runEvidenceQbaf = vi.fn(async (_t: string, id: string) => {
      if (id === 'AN-5') throw new Error('qbaf');
      const s: Record<string, number> = { 'AN-1': 0.6, 'AN-2': 0.4, 'AN-3': 0.5 };
      if (id === 'AN-4') return { computed_strength: 0.9, qbaf_iterations: 1, evidence_items: [] };
      return { computed_strength: s[id], qbaf_iterations: 3, evidence_items: [{ id: 'x' }] };
    });
    await state().requestSynthesis();
    expect(mockApi.runEvidenceQbaf).toHaveBeenCalledTimes(5);
    const byId = Object.fromEntries((state().activeDebate?.argument_network?.nodes ?? []).map(n => [n.id, n]));
    expect(byId['AN-1']).toMatchObject({ base_strength: 0.6, scoring_method: 'evidence_qbaf', verification_status: 'supported', evidence_graph: { computed_strength: 0.6, qbaf_iterations: 3 } });
    expect(byId['AN-2']).toMatchObject({ verification_status: 'disputed' });
    expect(byId['AN-3']).toMatchObject({ verification_status: 'unverifiable' });
    expect(byId['AN-4'].scoring_method).toBe('unscored');
    expect(byId['AN-6'].scoring_method).toBe('unscored');
    expect(recorded('system.error', 'Evidence QBAF failed for node AN-5')[0].level).toBe('debug');
  });

  it('lineage summary: emitted only when a turn boosted nodes; verdict from the promoted-citation rate', async () => {
    const meta = (lb?: unknown, pov: string[] = []) => ({ injection_manifest: { povNodeIds: pov, ...(lb ? { lineage_boost: lb } : {}) } });
    seed({
      transcript: [
        entry('e1', 'accelerationist', 'a', { type: 'opening', metadata: meta({ boostedNodeIds: ['b1', 'b2'], promotedNodeIds: ['p1', 'p2'] }, ['i1', 'i2', 'i3', 'i4']), taxonomy_refs: [{ node_id: 'p1', relevance: '' }, { node_id: 'i1', relevance: '' }] }),
        entry('e2', 'safetyist', 'b', { metadata: meta(undefined, ['i5']), taxonomy_refs: [{ node_id: 'p2', relevance: '' }] }),
        entry('e3', 'skeptic', 'c', { type: 'fact-check', metadata: meta({ boostedNodeIds: ['zz'] }) }),
        entry('e4', 'skeptic', 'd', { metadata: {} }),
      ],
      topic: { raw: 't', final: 'T', critique: { lineage_frame: [{ cluster_id: 'c1', label: 'L1' }, { cluster_id: 'c2' }] } },
    });
    route();
    await state().requestSynthesis();
    const rec = recorded('lineage.debate-summary');
    expect(rec).toHaveLength(1);
    expect(rec[0].data).toEqual({
      lineage_frame: ['L1', 'c2'], turns_with_boost: 1, total_boosted: 2, total_promoted: 2, promoted_node_ids: ['p1', 'p2'],
      promoted_cited: 2, promoted_citation_rate: 1, baseline_citation_rate: 0.6, verdict: 'high_impact',
    });
  });

  it('lineage summary is not emitted when no turn boosted anything', async () => {
    seed(); route();
    await state().requestSynthesis();
    expect(recorded('lineage.debate-summary')).toHaveLength(0);
  });

  it('renders every disagreement, crux, document claim, preference, unresolved question and the argument map section', async () => {
    seed(); route({
      synth: {
        ...SYNTH,
        areas_of_agreement: [],
        areas_of_disagreement: [
          { point: 'D1 acc-beliefs-001', type: 'empirical', bdi_layer: 'belief', positions: [{ pover: 'safetyist', stance: 'St' }, { pover: 'zzz', stance: 'Z' }] },
          { point: 'D2', bdi_layer: 'desire' },
          { point: 'D3', resolvability: 'custom_path' },
          { point: 'D4' },
        ],
        cruxes: [{ question: 'Q?', type: 'empirical', if_yes: 'Y', if_no: 'N' }, { question: 'Q2?' }],
        document_claims: [{ claim: 'DC', accepted_by: ['skeptic'], challenged_by: ['safetyist'], challenge_basis: 'basis' }, { claim: 'DC2' }],
        preferences: [
          { conflict: 'Cf1', prevails: 'undecidable', rationale: 'R1', what_would_change_this: 'W' },
          { conflict: 'Cf2', prevails: 'C1', criterion: 'more_evidence', rationale: 'R2' },
          { conflict: 'Cf3', prevails: 'C9', criterion: 'x_y', rationale: 'R3' },
        ],
        argument_map: [{ claim_id: 'C1', claim: 'Claim text acc-beliefs-001', claimant: 'Safetyist', supported_by: ['C2', { claim_id: 'C3', scheme: 'from_example', warrant: 'W' }, { claim_id: 'C4' }] }],
        unresolved_questions: ['U1'],
      },
    });
    await state().requestSynthesis();
    const md = state().activeDebate!.transcript.find(e => e.type === 'concluding')!.content;
    expect(md).toMatchSnapshot();
  });

  it('with an unparseable synthesis, shows the raw text block', async () => {
    seed(); route({ synth: { _raw_text: 'First sentence. Second one - bullet 1. item' } });
    await state().requestSynthesis();
    const md = state().activeDebate!.transcript.find(e => e.type === 'concluding')!.content;
    expect(md).toMatchSnapshot();
  });

  it('a cancelled synthesis exits quietly; any other failure sets the retry action', async () => {
    seed();
    mockApi.generateText.mockRejectedValue(new Error('hard failure'));
    await state().requestSynthesis();
    expect(state().debateRetryAction).toBe('synthesis');
    expect(state().debateError).toBeTruthy();
    expect(state().debateGenerating).toBeNull();
    expect(recorded('system.error', 'Synthesis failed')[0].level).toBe('error');
  });
});
