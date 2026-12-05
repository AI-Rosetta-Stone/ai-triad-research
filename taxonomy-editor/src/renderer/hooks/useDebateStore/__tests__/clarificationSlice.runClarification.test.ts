// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of clarificationSlice.runClarification (and its helpers
// selectClarificationPrompt, parseClarificationResponse, checkClarificationGuards, runClarificationCore) before the
// slice is refactored. Driven through the real store with the shared harness. Import the harness FIRST.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { createClarificationSlice } from '../slices/clarificationSlice';
import { makeCancellationError } from '../shared/guards';

const records = vi.hoisted(() => [] as Array<Record<string, any>>); // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { records.push(r); } }), setGlobalRecorder: vi.fn() }));

type Entry = { type: string; speaker: string; content: string; taxonomy_refs: string[]; metadata?: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const s = () => useDebateStore.getState();
const transcript = (): Entry[] => (s().activeDebate?.transcript ?? []) as unknown as Entry[];
const rec = (msg: string) => records.find(r => r.message === msg);
const setSession = (o: Record<string, unknown> = {}) => useDebateStore.setState({ activeDebate: makeSession(o) as never });
const ask = (text: string) => mockApi.generateText.mockResolvedValue({ text });

beforeEach(() => { records.length = 0; });

describe('runClarification (t/1035)', () => {
  it('the slice factory is exported', () => { expect(typeof createClarificationSlice).toBe('function'); });

  it('does nothing without an active debate', async () => {
    await s().runClarification();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(s().debateGenerating).toBeNull();
  });

  it('adds one numbered clarification entry carrying the questions, ends in the clarification phase and saves', async () => {
    setSession();
    ask('{"questions":["What scope?","Which stakeholders?"]}');
    await s().runClarification();
    const e = transcript().filter(x => x.type === 'clarification');
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ speaker: 'system', content: '1. What scope?\n2. Which stakeholders?', taxonomy_refs: [], metadata: { questions: ['What scope?', 'Which stakeholders?'] } });
    expect(s().debateGenerating).toBeNull();
    expect(s().activeDebate!.phase).toBe('clarification');
    expect(s().debateError).toBeNull();
    expect(s().debateWarnings).toEqual([]);
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
  });

  it('keeps at most three questions, from either the object or the bare-array shape', async () => {
    setSession();
    ask('{"questions":["a","b","c","d"]}');
    await s().runClarification();
    expect(transcript().find(x => x.type === 'clarification')!.metadata!.questions).toEqual(['a', 'b', 'c']);
    setSession();
    ask('["w","x","y","z"]');
    await s().runClarification();
    expect(transcript().find(x => x.type === 'clarification')!.metadata!.questions).toEqual(['w', 'x', 'y']);
  });

  it('turns structured question items into text and a non-object item into its string', async () => {
    setSession();
    ask('{"questions":[{"question":"Scope?","options":["a"]},7,null]}');
    await s().runClarification();
    expect(transcript().find(x => x.type === 'clarification')!.metadata!.questions).toEqual(['Scope?', '7', 'null']);
  });

  it('a reply that is not JSON becomes one question (trimmed)', async () => {
    setSession();
    ask('  Just tell me more.  ');
    await s().runClarification();
    expect(transcript().find(x => x.type === 'clarification')!.metadata!.questions).toEqual(['Just tell me more.']);
  });

  it('an empty questions list adds no clarification entry but still moves to the clarification phase', async () => {
    setSession();
    ask('{"questions":[]}');
    await s().runClarification();
    expect(transcript().some(x => x.type === 'clarification')).toBe(false);
    expect(s().activeDebate!.phase).toBe('clarification');
  });

  it('skips when a clarification already exists, or generation is already running, without calling the AI', async () => {
    setSession({ transcript: [{ id: 'c1', timestamp: 't', type: 'clarification', speaker: 'system', content: '1. q', taxonomy_refs: [] }] });
    await s().runClarification();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    setSession();
    useDebateStore.setState({ debateGenerating: 'skeptic' as never });
    await s().runClarification();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(s().debateGenerating).toBe('skeptic');
  });

  it('a situations debate records why it skipped, and its trigger event when it runs', async () => {
    setSession({ source_type: 'situations', transcript: [{ id: 'c1', timestamp: 't', type: 'clarification', speaker: 'system', content: '1. q', taxonomy_refs: [] }] });
    await s().runClarification();
    expect(rec('situation_debate.generation_skipped')).toMatchObject({ type: 'situation_debate.generation_skipped', component: 'debate-store', level: 'info', debate_id: 'session-1', data: { reason: 'clarification_exists' } });
    records.length = 0;
    setSession({ source_type: 'situations' });
    useDebateStore.setState({ debateGenerating: 'skeptic' as never });
    await s().runClarification();
    expect(rec('situation_debate.generation_skipped')!.data).toEqual({ reason: 'already_generating' });
    records.length = 0;
    setSession({ source_type: 'situations' });
    useDebateStore.setState({ debateGenerating: null });
    ask('{"questions":["q"]}');
    await s().runClarification();
    expect(rec('situation_debate.generation_trigger')).toMatchObject({ type: 'situation_debate.generation_trigger', level: 'info', debate_id: 'session-1', data: { phase: 'clarification' } });
    expect(typeof rec('situation_debate.generation_trigger')!.data.model).toBe('string');
  });

  it('a non-situations debate records neither situation event', async () => {
    setSession({ transcript: [{ id: 'c1', timestamp: 't', type: 'clarification', speaker: 'system', content: '1. q', taxonomy_refs: [] }] });
    await s().runClarification();
    setSession();
    ask('{"questions":["q"]}');
    await s().runClarification();
    expect(records.filter(r => String(r.type).startsWith('situation_debate.'))).toEqual([]);
  });

  it('picks the prompt by source type', async () => {
    ask('{"questions":["q"]}');
    setSession({ source_type: 'situations', source_content: 'S' });
    await s().runClarification();
    expect(mockApi.generateText.mock.calls.at(-1)![0]).toBe('mock-sit-clarification-prompt');
    for (const t of ['document', 'url'] as const) {
      setSession({ source_type: t, source_content: 'D' });
      await s().runClarification();
      expect(mockApi.generateText.mock.calls.at(-1)![0]).toBe('mock-doc-clarification-prompt');
    }
    setSession({ source_type: 'topic', source_content: '' });
    await s().runClarification();
    expect(mockApi.generateText.mock.calls.at(-1)![0]).toBe('mock-clarification-prompt');
  });

  it('a run superseded while generating adds nothing and records the aborted-guard warning', async () => {
    setSession();
    mockApi.generateText.mockImplementation(async () => { useDebateStore.setState({ activeDebateId: 'other-debate' }); return { text: '{"questions":["q"]}' }; });
    await s().runClarification();
    expect(transcript().some(x => x.type === 'clarification')).toBe(false);
    expect(rec('runClarification aborted: guard failed after question generation')).toMatchObject({ type: 'debate.lifecycle', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect(s().debateGenerating).toBeNull();
  });

  it('a failure adds a system entry with the mapped message and records the error', async () => {
    setSession();
    mockApi.generateText.mockRejectedValue(new TypeError('model down'));
    await s().runClarification();
    expect(transcript().at(-1)).toMatchObject({ type: 'system', speaker: 'system', content: 'Failed to generate clarifying questions: model down', taxonomy_refs: [] });
    expect(rec('Failed to generate clarifying questions')).toMatchObject({ type: 'system.error', debate_id: 'session-1', component: 'debate-store', level: 'error', error: { name: 'TypeError', message: 'TypeError: model down' } });
    expect(s().debateGenerating).toBeNull();
    expect(s().activeDebate!.phase).toBe('clarification');
  });

  it('a failure on a situations debate also records the situation error marker; other types do not', async () => {
    setSession({ source_type: 'situations' });
    mockApi.generateText.mockRejectedValue(new TypeError('x'));
    await s().runClarification();
    expect(rec('situation_debate.generation_error')).toMatchObject({ type: 'situation_debate.generation_error', level: 'error', error: { name: 'TypeError', message: 'TypeError: x' } });
    records.length = 0;
    setSession();
    await s().runClarification();
    expect(rec('situation_debate.generation_error')).toBeUndefined();
  });

  it('a user cancel bails quietly: no entry, no error record, generating and activity cleared', async () => {
    setSession();
    useDebateStore.setState({ debateActivity: 'busy' });
    mockApi.generateText.mockRejectedValue(makeCancellationError());
    await s().runClarification();
    expect(transcript()).toEqual([]);
    expect(rec('Failed to generate clarifying questions')).toBeUndefined();
    expect(s().debateGenerating).toBeNull();
    expect(s().debateActivity).toBeNull();
  });

  it('marks the step started and clears a previous error and warnings', async () => {
    setSession();
    useDebateStore.setState({ debateError: 'old', debateWarnings: ['w'] as never });
    let during: Record<string, unknown> = {};
    mockApi.generateText.mockImplementation(async () => { const st = s(); during = { gen: st.debateGenerating, err: st.debateError, warn: st.debateWarnings, started: st.debateStepStartedAt }; return { text: '{"questions":["q"]}' }; });
    await s().runClarification();
    expect(during).toMatchObject({ gen: 'system', err: null, warn: [] });
    expect(typeof during.started).toBe('number');
  });
});
