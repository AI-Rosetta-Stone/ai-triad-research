// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895 (Quality pin 1): the slice glue around the synthesis output budget. The budget rules are pinned in lib/debate/synthesisBudget.test.ts;
// these drive the real requestSynthesis with the AI call mocked and pin what the slice sends and keeps: maxTokens, the model, the retry timeout,
// the stop reason that comes back, and the stop_reasons stored in the diagnostics.

import { describe, it, expect } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';

type GenCall = [string, string, number | undefined, unknown, { purpose?: string; maxTokens?: number }];
const synthCalls = (): GenCall[] =>
  (mockApi.generateText.mock.calls as unknown as GenCall[]).filter(c => /Synthesis Phase/.test(c[4]?.purpose ?? ''));

function setup(model: string) {
  const entry = {
    id: 'entry-1', timestamp: '2026-05-01T00:00:00.000Z', type: 'statement',
    speaker: 'accelerationist', content: 'Compute thresholds are a poor proxy.', taxonomy_refs: [] as string[], metadata: {},
  };
  useDebateStore.setState({
    activeDebate: makeSession({ phase: 'debate', transcript: [entry] }) as never,
    activeDebateId: 'session-1',
    debateModel: model,
  });
}

describe.each([
  ['gemini-3.6-flash', 49_152],
  ['claude-sonnet-5-5', 49_152], // the registry gives it a 128,000 limit (t/1902), so twice the first budget fits
])('requestSynthesis output budget (%s)', (model, retryBudget) => {
  it('sends 24,576 output tokens and the model on the first call of each phase and stores stop_reasons in the diagnostics', async () => {
    setup(model);
    mockApi.generateText.mockResolvedValue({ text: '{}', stopReason: 'end_turn' });
    await useDebateStore.getState().requestSynthesis();
    const calls = synthCalls();
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) {
      expect(c[1]).toBe(model);
      expect(c[4].maxTokens).toBe(24_576);
      expect(c[2]).toBe(300_000);
    }
    const synth = useDebateStore.getState().activeDebate?.transcript.find(e => e.type === 'concluding');
    const diag = useDebateStore.getState().activeDebate?.diagnostics?.entries?.[synth!.id] ?? useDebateStore.getState().activeDebate?.diagnostics;
    const raw = JSON.stringify(diag);
    expect(raw).toContain('stop_reasons');
    expect(raw).toContain('synthesis.extract');
    expect(raw).toContain('end_turn');
  });

  it('a max_tokens reply is asked again once at twice the budget (capped by the ceiling) with the 600,000 ms timeout', async () => {
    setup(model);
    mockApi.generateText
      .mockResolvedValueOnce({ text: '{"areas_of_agreement":[', stopReason: 'max_tokens' })
      .mockResolvedValue({ text: '{}', stopReason: 'end_turn' });
    await useDebateStore.getState().requestSynthesis();
    const [first, retry] = synthCalls();
    expect(first[4].maxTokens).toBe(24_576);
    expect(first[2]).toBe(300_000);
    expect(retry[4].maxTokens).toBe(retryBudget);
    expect(retry[2]).toBe(600_000);
    expect(retry[1]).toBe(model);
  });

  it('a second cut-off ends the synthesis with a visible error and Phase 3 is never called', async () => {
    setup(model);
    mockApi.generateText.mockResolvedValue({ text: '{"areas_of_agreement":[', stopReason: 'max_tokens' });
    await useDebateStore.getState().requestSynthesis();
    const calls = synthCalls();
    expect(calls).toHaveLength(2); // Phase 1 and its one retry; nothing after
    expect(calls.some(c => /Evaluate|Phase 3/.test(c[4].purpose ?? ''))).toBe(false);
    expect(useDebateStore.getState().debateError).toBeTruthy();
    expect(useDebateStore.getState().activeDebate?.transcript.some(e => e.type === 'concluding')).toBe(false);
  });
});
