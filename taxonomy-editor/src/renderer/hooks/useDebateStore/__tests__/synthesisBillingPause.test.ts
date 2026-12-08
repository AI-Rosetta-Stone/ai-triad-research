// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1560 (Quality p/57#471): the synthesis-side pause sites for a billing failure (Gemini 402 'prepayment credits are depleted') had no test: synthesis,
// probing questions and fact check. Each ends paused with the ONE billing message (dailyLimitPaused), not the per-feature failure line it shows for any
// other error. Drives the real slice actions; the harness mocks the AI call.
import { describe, it, expect, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

const GEMINI_402 = new Error('Gemini API error 402: Your prepayment credits are depleted. Please go to AI Studio to manage your project.');

function seed() {
  const entry = (id: string, speaker: string, content: string) => ({ id, timestamp: '2026-05-01T00:00:00.000Z', type: 'statement', speaker, content, taxonomy_refs: [] as string[], metadata: {} });
  useDebateStore.setState({
    activeDebate: makeSession({
      phase: 'debate', active_povers: ['accelerationist', 'safetyist', 'skeptic'],
      transcript: [entry('e1', 'accelerationist', 'The measure passed in 12 states across the country last year.'), entry('e2', 'safetyist', 'That count is wrong, and it ignores the risks.')],
    }) as never,
    activeDebateId: 'session-1', debateError: null, dailyLimitPaused: false, debateGenerating: null,
  } as never);
}

const expectBillingPause = () => {
  const s = useDebateStore.getState();
  expect(s.dailyLimitPaused).toBe(true);
  expect(s.debateError).toMatch(/^Gemini credits are depleted/);
  expect(s.debateError).toMatch(/Top up the Gemini account/);
};

describe('synthesis-side pause sites on a billing failure (t/1560)', () => {
  beforeEach(() => { mockApi.generateText.mockReset(); seed(); });

  it('requestSynthesis pauses with the billing message', async () => {
    mockApi.generateText.mockRejectedValue(GEMINI_402);
    await useDebateStore.getState().requestSynthesis();
    expectBillingPause();
  });

  it('requestProbingQuestions pauses with the billing message', async () => {
    mockApi.generateText.mockRejectedValue(GEMINI_402);
    await useDebateStore.getState().requestProbingQuestions();
    expectBillingPause();
  });

  it('factCheckSelection pauses with the billing message', async () => {
    mockApi.generateText.mockRejectedValue(GEMINI_402);
    await useDebateStore.getState().factCheckSelection('The measure passed in 12 states across the country last year.', 'e1');
    expectBillingPause();
  });

  it('a non-billing failure does not pause (control)', async () => {
    mockApi.generateText.mockRejectedValue(Object.assign(new Error('Bad request'), { httpStatus: 400 }));
    await useDebateStore.getState().requestProbingQuestions();
    expect(useDebateStore.getState().dailyLimitPaused).toBe(false);
    expect(useDebateStore.getState().debateError).toBeTruthy();
    expect(useDebateStore.getState().debateError).not.toMatch(/credits are depleted/);
  });
});
