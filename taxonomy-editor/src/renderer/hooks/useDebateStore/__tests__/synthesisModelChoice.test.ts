// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3745 (PI, D-328 (a)): another model for a failed closing synthesis. Drives the real slice actions; the harness mocks the AI call.
import { describe, it, expect, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { resetFinishedSteps } from '@lib/debate/synthesisFinishedSteps';

const DEBATE_MODEL = 'gemini-flash-latest';
const OTHER_MODEL = 'claude-sonnet-5-6';

function seed() {
  const entry = (id: string, speaker: string, content: string) => ({ id, timestamp: '2026-05-01T00:00:00.000Z', type: 'statement', speaker, content, taxonomy_refs: [] as string[], metadata: {} });
  useDebateStore.setState({
    activeDebate: makeSession({
      phase: 'debate', active_povers: ['accelerationist', 'safetyist', 'skeptic'],
      transcript: [entry('e1', 'accelerationist', 'The measure passed in 12 states last year.'), entry('e2', 'safetyist', 'That count ignores the risks.')],
    }) as never,
    activeDebateId: 'session-1', debateError: null, dailyLimitPaused: false, debateGenerating: null, debateModel: DEBATE_MODEL, synthesisFailure: null,
  } as never);
}

const answer = () => Promise.resolve({ text: JSON.stringify({ areas_of_agreement: [{ point: 'Both count states', povers: [] }] }) });
const modelsAsked = () => [...new Set(mockApi.generateText.mock.calls.map(c => c[1] as string))];
const concluding = () => useDebateStore.getState().activeDebate!.transcript.find(e => e.type === 'concluding')!;
const fail = () => mockApi.generateText.mockRejectedValue(Object.assign(new Error('Bad request'), { httpStatus: 400 }));

describe('a synthesis on another model (t/3745)', () => {
  beforeEach(() => { resetFinishedSteps(); mockApi.generateText.mockReset().mockImplementation(answer); seed(); });

  it('uses the chosen model for every call of the run, records it, and leaves the debate model alone', async () => {
    await useDebateStore.getState().requestSynthesis({ model: OTHER_MODEL });
    expect(modelsAsked()).toEqual([OTHER_MODEL]);
    expect(concluding().metadata?.synthesis_model).toBe(OTHER_MODEL);
    expect(useDebateStore.getState().debateModel).toBe(DEBATE_MODEL);
    expect(useDebateStore.getState().synthesisFailure).toBeNull();
  });

  it('records no model when the debate model wrote it', async () => {
    await useDebateStore.getState().requestSynthesis();
    expect(modelsAsked()).toEqual([DEBATE_MODEL]);
    expect(concluding().metadata).not.toHaveProperty('synthesis_model');
  });

  it('keeps the record through a save', async () => {
    await useDebateStore.getState().requestSynthesis({ model: OTHER_MODEL });
    const saved = JSON.parse(JSON.stringify(mockApi.saveDebateSession.mock.calls.at(-1)![0]));
    expect(saved.transcript.find((e: { type: string }) => e.type === 'concluding').metadata.synthesis_model).toBe(OTHER_MODEL);
    expect(saved).not.toHaveProperty('synthesisFailure');
  });

  it('a failed run on the chosen model names it, and can be run again on it', async () => {
    fail();
    await useDebateStore.getState().requestSynthesis({ model: OTHER_MODEL });
    const s = useDebateStore.getState();
    expect(s.debateError).toMatch(/^Synthesis failed with .*Sonnet/);
    expect(s.synthesisFailure).toMatchObject({ model: OTHER_MODEL, chosen: true, debateId: 'session-1', message: s.debateError });

    mockApi.generateText.mockReset().mockImplementation(answer);
    s.setError(null);
    expect(useDebateStore.getState().synthesisFailure).toBeNull(); // Dismiss forgets the choice
    await useDebateStore.getState().requestSynthesis({ model: s.synthesisFailure!.model });
    expect(concluding().metadata?.synthesis_model).toBe(OTHER_MODEL);
  });

  it('remembers a failure that paused the debate', async () => {
    mockApi.generateText.mockRejectedValue(new Error('Gemini API error 402: Your prepayment credits are depleted.'));
    await useDebateStore.getState().requestSynthesis();
    const s = useDebateStore.getState();
    expect(s.dailyLimitPaused).toBe(true);
    expect(s.synthesisFailure).toMatchObject({ model: DEBATE_MODEL, chosen: false, message: s.debateError });
  });

  it('forgets the failure when another debate is opened', async () => {
    fail();
    await useDebateStore.getState().requestSynthesis();
    useDebateStore.getState().closeDebate();
    expect(useDebateStore.getState().synthesisFailure).toBeNull();
  });
});
