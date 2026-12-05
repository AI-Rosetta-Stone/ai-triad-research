// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of clarificationSlice.submitAnswersAndSynthesize and the helpers it drives
// (runTopicRefinementLoop, scoreTopicRefinementAttempt, scoreRefinedTopicCandidate, extractAndStoreTopicClauses,
// embedTopicResolution, embedAndStoreClauses, extractAndStoreUserSeedClaims) before the slice is refactored. beginDebate is
// stubbed on the store. The AI replies are chosen by prompt. Harness FIRST.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { createClarificationSlice } from '../slices/clarificationSlice';
import { makeCancellationError } from '../shared/guards';
import { parseTopicCritique } from '@lib/debate/topicCritique';
import { userSeedClaimsPrompt } from '../../../prompts/debate';

const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }), setGlobalRecorder: vi.fn() }));

type Entry = { id: string; type: string; speaker: string; content: string; metadata?: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const s = () => useDebateStore.getState();
const transcript = (): Entry[] => (s().activeDebate?.transcript ?? []) as unknown as Entry[];
const rec = (m: string) => records.find(r => r.message === m);
const clar = (questions: unknown, id = 'c1') => ({ id, timestamp: 't', type: 'clarification', speaker: 'system', content: '1. Q?', taxonomy_refs: [], metadata: { questions } });

interface Replies { synth?: string | Error | Array<string | Error>; critique?: string | Error; clauses?: string | Error; seed?: string | Error }
function arrange(r: Replies = {}) {
  let synthN = 0;
  mockApi.generateText.mockImplementation(async (prompt: string) => {
    const pick = (v: string | Error | undefined, dflt: string) => { if (v instanceof Error) throw v; return { text: v ?? dflt }; };
    if (prompt === 'mock-critique-prompt') return pick(r.critique, '{}');
    if (prompt === 'mock-decompose-prompt') return pick(r.clauses, '{"clauses":[]}');
    if (prompt === 'mock-seed-prompt') return pick(r.seed, '{}');
    const list = Array.isArray(r.synth) ? r.synth : [r.synth];
    const v = list[Math.min(synthN++, list.length - 1)];
    return pick(v, '{"refined_topic":"Refined topic text"}');
  });
  mockApi.computeQueryEmbedding.mockResolvedValue({ vector: [0.5, 0.5] });
}
function setSession(o: Record<string, unknown> = {}) {
  const session = makeSession({ phase: 'clarification', transcript: [clar(['What scope?'])], ...o });
  useDebateStore.setState({ activeDebate: session as never, activeDebateId: session.id });
}
let begin: ReturnType<typeof vi.fn>;
beforeEach(() => {
  records.length = 0;
  begin = vi.fn().mockResolvedValue(undefined);
  useDebateStore.setState({ beginDebate: begin as never });
  vi.mocked(parseTopicCritique).mockReturnValue({ rating: 'good', composite_score: 14, frame_score: { total: 6 }, structural_score: { total: 8, activated_nodes: [], coverage: {} }, rewritten_topic: null, lineage_frame: [] } as never);
});

describe('submitAnswersAndSynthesize (t/1035)', () => {
  it('the slice factory is exported', () => { expect(typeof createClarificationSlice).toBe('function'); });

  it('does nothing without an active debate', async () => {
    await s().submitAnswersAndSynthesize('a');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
  });

  it('records the answer, refines the topic, notes it, and starts the debate', async () => {
    arrange();
    setSession();
    await s().submitAnswersAndSynthesize('My answers');
    const t = transcript();
    expect(t.find(e => e.type === 'answer')).toMatchObject({ speaker: 'user', content: 'My answers' });
    expect(s().activeDebate!.topic).toMatchObject({ refined: 'Refined topic text', final: 'Refined topic text', original: 'AI governance' });
    const note = t.find(e => e.type === 'system' && e.content.startsWith('Refined topic:'))!;
    expect(note.content).toBe('Refined topic: "Refined topic text"');
    expect(note.metadata).toMatchObject({ refined_topic: 'Refined topic text' });
    expect(note.metadata!.refinement_kept_original).toBeUndefined();
    expect(begin).toHaveBeenCalledTimes(1);
    expect(s().debateGenerating).toBeNull();
    expect(s().debateError).toBeNull();
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('uses the reply text when it is not JSON, trimmed', async () => {
    arrange({ synth: '  A plain refined topic.  ' });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.final).toBe('A plain refined topic.');
  });

  it('with no baseline critique, a single attempt is used without scoring', async () => {
    arrange();
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(mockApi.generateText.mock.calls.filter(c => c[0] === 'mock-critique-prompt')).toHaveLength(0);
    expect(s().activeDebate!.topic.refined_critique).toBeUndefined();
  });

  it('a candidate that scores at least the baseline is accepted, stored with its critique and the score noted', async () => {
    arrange();
    setSession({ topic: { original: 'AI governance', refined: null, final: 'AI governance', critique: { composite_score: 10, structural_score: { total: 8 } } } });
    vi.mocked(parseTopicCritique).mockReturnValue({ composite_score: 16, structural_score: { total: 8 } } as never);
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.refined_critique).toMatchObject({ composite_score: 16 });
    const note = transcript().find(e => e.content.startsWith('Refined topic:'))!;
    expect(note.content).toBe('Refined topic: "Refined topic text" (score: 16/20, was 10/20)');
    expect(note.metadata).toMatchObject({ refinement_score: 16 });
  });

  it('a candidate that scores equal to the baseline is accepted without a score note', async () => {
    arrange();
    setSession({ topic: { original: 'AI governance', refined: null, final: 'AI governance', critique: { composite_score: 14, structural_score: { total: 8 } } } });
    await s().submitAnswersAndSynthesize('a');
    expect(transcript().find(e => e.content.startsWith('Refined topic:'))!.content).toBe('Refined topic: "Refined topic text"');
    expect(s().activeDebate!.topic.refined_critique).toBeTruthy();
  });

  it('three candidates below the baseline keep the original topic and say so', async () => {
    arrange();
    setSession({ topic: { original: 'AI governance', refined: null, final: 'Original final', critique: { composite_score: 18, structural_score: { total: 8 } } } });
    await s().submitAnswersAndSynthesize('a');
    expect(mockApi.generateText.mock.calls.filter(c => c[0] === 'mock-critique-prompt')).toHaveLength(3);
    expect(s().activeDebate!.topic.final).toBe('Original final');
    const note = transcript().find(e => e.content.startsWith('Topic refinement:'))!;
    expect(note.content).toBe('Topic refinement: all 3 attempts scored below baseline (18/20). Keeping original topic.');
    expect(note.metadata).toMatchObject({ refined_topic: 'Original final', refinement_kept_original: true });
    expect(s().activeDebate!.topic.refined_critique).toBeUndefined();
    expect(begin).toHaveBeenCalled();
  });

  it('a failed scoring accepts the candidate and records a warning', async () => {
    arrange({ critique: new TypeError('critique down') });
    setSession({ topic: { original: 'AI governance', refined: null, final: 'AI governance', critique: { composite_score: 10, structural_score: { total: 8 } } } });
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.final).toBe('Refined topic text');
    expect(rec('Topic refinement scoring failed, accepting candidate')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: critique down' } });
  });

  it('a failed synthesis attempt keeps the current topic, records the error and still starts the debate', async () => {
    arrange({ synth: new TypeError('synth down') });
    setSession();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s().submitAnswersAndSynthesize('a');
    expect(rec('Topic refinement attempt 1 generation failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'error', error: { name: 'TypeError', message: 'TypeError: synth down' } });
    expect(warn).toHaveBeenCalledWith('[TopicRefinement] Attempt 1 generation failed:', expect.any(TypeError));
    expect(s().activeDebate!.topic.final).toBe('AI governance');
    expect(transcript().find(e => e.content.startsWith('Refined topic:'))!.content).toBe('Refined topic: "AI governance"');
    warn.mockRestore();
    expect(begin).toHaveBeenCalledTimes(1);
  });

  it('a second attempt can succeed after the first scored too low', async () => {
    arrange({ synth: ['{"refined_topic":"First"}', '{"refined_topic":"Second"}'] });
    setSession({ topic: { original: 'AI governance', refined: null, final: 'AI governance', critique: { composite_score: 15, structural_score: { total: 8 } } } });
    vi.mocked(parseTopicCritique).mockReturnValueOnce({ composite_score: 5, structural_score: { total: 8 } } as never).mockReturnValue({ composite_score: 17, structural_score: { total: 8 } } as never);
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.final).toBe('Second');
    expect(mockApi.generateText.mock.calls.filter(c => c[0] === 'mock-critique-prompt')).toHaveLength(2);
  });

  it('a run superseded while synthesising stops without starting the debate and records why', async () => {
    arrange();
    setSession();
    mockApi.generateText.mockImplementation(async () => { useDebateStore.setState({ activeDebateId: 'other' }); return { text: '{"refined_topic":"X"}' }; });
    await s().submitAnswersAndSynthesize('a');
    expect(rec('submitAnswersAndSynthesize aborted: guard failed after topic refinement')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect(begin).not.toHaveBeenCalled();
    expect(s().debateError).toBeNull();
    expect(rec('Topic synthesis failed')).toBeUndefined();
    expect(s().debateGenerating).toBeNull();
  });

  it('a run superseded while scoring stops and records the critique abort', async () => {
    arrange();
    setSession({ topic: { original: 'AI governance', refined: null, final: 'AI governance', critique: { composite_score: 10, structural_score: { total: 8 } } } });
    mockApi.generateText.mockImplementation(async (p: string) => { if (p === 'mock-critique-prompt') useDebateStore.setState({ activeDebateId: 'other' }); return { text: '{"refined_topic":"X"}' }; });
    await s().submitAnswersAndSynthesize('a');
    expect(rec('submitAnswersAndSynthesize aborted: guard failed after critique scoring')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect(begin).not.toHaveBeenCalled();
    expect(s().debateError).toBeNull();
    expect(rec('Topic synthesis failed')).toBeUndefined();
  });

  it('a failure later in the run shows the synthesis error, records it, and still clears the state and saves', async () => {
    arrange();
    setSession();
    begin.mockRejectedValue(new TypeError('begin broke'));
    await s().submitAnswersAndSynthesize('a');
    expect(s().debateError).toBe('Topic synthesis failed: begin broke');
    expect(rec('Topic synthesis failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'error', error: { name: 'TypeError', message: 'TypeError: begin broke' } });
    expect(s().debateGenerating).toBeNull();
  });

  it('a cancellation later in the run is quiet', async () => {
    arrange();
    setSession();
    begin.mockRejectedValue(makeCancellationError());
    await s().submitAnswersAndSynthesize('a');
    expect(s().debateError).toBeNull();
    expect(rec('Topic synthesis failed')).toBeUndefined();
    expect(s().debateGenerating).toBeNull();
  });

  it('clears an earlier error and warnings and marks the step generating', async () => {
    arrange();
    setSession();
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] as never });
    let during: Record<string, unknown> = {};
    const base = mockApi.generateText.getMockImplementation()!;
    mockApi.generateText.mockImplementation(async (p: string, ...rest: unknown[]) => { during = { err: s().debateError, gen: s().debateGenerating }; return (base as (...a: unknown[]) => Promise<unknown>)(p, ...rest); });
    await s().submitAnswersAndSynthesize('a');
    expect(during).toEqual({ err: null, gen: 'system' });
  });
});

describe('resolution clauses and anchor embeddings (t/1035)', () => {
  it('stores the trimmed non-empty string clauses', async () => {
    arrange({ clauses: '{"clauses":[" first ","","  ",7,"second"]}' });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.clauses).toEqual(['first', 'second']);
  });

  it('no usable clauses leaves them unset; an empty refined topic skips the decomposition', async () => {
    arrange({ clauses: '{"clauses":["  "]}' });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.clauses).toBeUndefined();
  });

  it('a clause decomposition failure is a non-fatal warning', async () => {
    arrange({ clauses: new TypeError('clauses down') });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(rec('Resolution clause decomposition failed (non-fatal)')).toMatchObject({ type: 'system.error', debate_id: 'session-1', level: 'warn', error: { name: 'TypeError', message: 'TypeError: clauses down' } });
    expect(begin).toHaveBeenCalled();
  });

  it('embeds the topic (first 1000 characters) and each clause (first 500) and stores the vectors', async () => {
    arrange({ synth: `{"refined_topic":"${'T'.repeat(1200)}"}`, clauses: `{"clauses":["${'c'.repeat(600)}","d"]}` });
    setSession();
    mockApi.computeQueryEmbedding.mockImplementation(async (t: string) => ({ vector: [t.length] }));
    await s().submitAnswersAndSynthesize('a');
    expect(mockApi.computeQueryEmbedding.mock.calls.map(c => (c[0] as string).length)).toEqual([1000, 500, 1]);
    expect(s().activeDebate!.topic.embedding).toEqual([1000]);
    expect(s().activeDebate!.topic.clause_embeddings).toEqual([[500], [1]]);
  });

  it('clause embeddings are stored only when every clause embedded; an empty vector or a failing clause is skipped', async () => {
    arrange({ clauses: '{"clauses":["a","b"]}' });
    setSession();
    mockApi.computeQueryEmbedding.mockImplementation(async (t: string) => (t === 'b' ? { vector: [] } : { vector: [1] }));
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.clause_embeddings).toBeUndefined();
    setSession();
    arrange({ clauses: '{"clauses":["a","b"]}' });
    mockApi.computeQueryEmbedding.mockImplementation(async (t: string) => { if (t === 'b') throw new TypeError('embed b'); return { vector: [1] }; });
    await s().submitAnswersAndSynthesize('a');
    expect(rec('Clause embedding failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'debug', error: { name: 'TypeError', message: 'TypeError: embed b' } });
    expect(s().activeDebate!.topic.clause_embeddings).toBeUndefined();
  });

  it('a blank refined topic is neither decomposed nor embedded', async () => {
    arrange({ synth: '{"refined_topic":"   "}' });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(mockApi.generateText.mock.calls.some(c => c[0] === 'mock-decompose-prompt')).toBe(false);
    expect(mockApi.computeQueryEmbedding).not.toHaveBeenCalled();
    expect(begin).toHaveBeenCalled();
  });

  it('an empty embedding vector leaves the topic embedding unset', async () => {
    arrange();
    setSession();
    mockApi.computeQueryEmbedding.mockResolvedValue({ vector: [] });
    await s().submitAnswersAndSynthesize('a');
    expect(s().activeDebate!.topic.embedding).toBeUndefined();
  });

  it('an embedding failure is a warning and the run goes on', async () => {
    arrange();
    setSession();
    mockApi.computeQueryEmbedding.mockRejectedValue(new TypeError('embed down'));
    await s().submitAnswersAndSynthesize('a');
    expect(rec('Resolution anchor embedding failed — ArCo drift signal unavailable')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: embed down' } });
    expect(begin).toHaveBeenCalled();
  });
});

describe('user seed claims (t/1035)', () => {
  const claims = (n: number) => JSON.stringify({ claims: Array.from({ length: n }, (_, i) => ({ claim: `claim ${i + 1}`, bdi_category: i === 0 ? 'belief' : i === 1 ? 'desire' : i === 2 ? 'intention' : 'other' })) });

  it('builds the question-and-answer text for the prompt from every clarification, old and new question formats', async () => {
    arrange();
    setSession({ transcript: [clar(['Q one', { question: 'Q two' }]), clar(undefined, 'c2')] });
    await s().submitAnswersAndSynthesize('My answer');
    const call = vi.mocked(userSeedClaimsPrompt).mock.calls[0];
    expect(call[0]).toBe('Refined topic text');
    expect(call[1]).toBe('\nQuestions:\n  - Q one\n  - Q two\nUser answered: My answer\n\nQuestions:\n  - 1. Q?\nUser answered: My answer\n');
    expect(call[2]).toBe('policymakers');
  });

  it('adds up to five seed nodes to the argument network with ids, strengths, bdi categories and the answer entry as source', async () => {
    arrange({ seed: claims(7) });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    const nodes = s().activeDebate!.argument_network!.nodes as unknown as Array<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(nodes.map(n => n.id)).toEqual(['user-seed-001', 'user-seed-002', 'user-seed-003', 'user-seed-004', 'user-seed-005']);
    expect(nodes[0]).toMatchObject({ text: 'claim 1', speaker: 'user', taxonomy_refs: [], turn_number: 0, bdi_category: 'belief', base_strength: 0.5 });
    expect(nodes.map(n => n.bdi_category)).toEqual(['belief', 'desire', 'intention', undefined, undefined]);
    const answer = transcript().find(e => e.type === 'answer')!;
    expect(nodes[0].source_entry_id).toBe(answer.id);
    const note = transcript().find(e => e.content.startsWith('Extracted '))!;
    expect(note.content).toBe(`Extracted 5 user positions into the argument network:\n${nodes.map(n => `- [${n.id}] ${n.text}`).join('\n')}`);
    expect(note.metadata!.user_seed_claims).toHaveLength(5);
    expect(note.metadata!.user_seed_claims[0]).toEqual({ id: 'user-seed-001', text: 'claim 1', bdi_category: 'belief' });
  });

  it('a single claim says "position", and existing network nodes are kept', async () => {
    arrange({ seed: claims(1) });
    setSession({ argument_network: { nodes: [{ id: 'n1', text: 'x', speaker: 'skeptic' }], edges: [{ from: 'a', to: 'b' }] } });
    await s().submitAnswersAndSynthesize('a');
    expect(transcript().find(e => e.content.startsWith('Extracted '))!.content).toMatch(/^Extracted 1 user position into the argument network:/);
    const net = s().activeDebate!.argument_network as unknown as { nodes: Array<{ id: string }>; edges: unknown[] };
    expect(net.nodes.map(n => n.id)).toEqual(['n1', 'user-seed-001']);
    expect(net.edges).toEqual([{ from: 'a', to: 'b' }]);
  });

  it('no claims adds nothing', async () => {
    arrange({ seed: '{"claims":[]}' });
    setSession();
    await s().submitAnswersAndSynthesize('a');
    expect(transcript().some(e => e.content.startsWith('Extracted '))).toBe(false);
    expect(s().activeDebate!.argument_network?.nodes ?? []).toEqual([]);
  });

  it('a failure is a warning with a visible note and the run goes on', async () => {
    arrange({ seed: new TypeError('seed down') });
    setSession();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await s().submitAnswersAndSynthesize('a');
    expect(rec('User seed claim extraction failed')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'warn', error: { name: 'TypeError', message: 'TypeError: seed down' } });
    expect(warnSpy).toHaveBeenCalledWith('[debate] User seed claim extraction failed (non-fatal):', expect.any(TypeError));
    expect(s().debateWarnings.some(w => String(w).includes('User position extraction skipped — debaters will not see your stated positions in the graph'))).toBe(true);
    expect(begin).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('a run superseded while extracting adds no seed nodes', async () => {
    arrange({ seed: claims(2) });
    setSession();
    const base = mockApi.generateText.getMockImplementation()!;
    mockApi.generateText.mockImplementation(async (p: string, ...rest: unknown[]) => { const out = await (base as (...a: unknown[]) => Promise<unknown>)(p, ...rest); if (p === 'mock-seed-prompt') useDebateStore.setState({ activeDebateId: 'other' }); return out; });
    await s().submitAnswersAndSynthesize('a');
    expect(transcript().some(e => e.content.startsWith('Extracted '))).toBe(false);
  });
});
