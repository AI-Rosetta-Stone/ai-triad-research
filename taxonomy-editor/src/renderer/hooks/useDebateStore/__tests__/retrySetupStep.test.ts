// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3730: Retry after the spent free pool paused the topic synthesis redoes the synthesis, with no second answer entry.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('@bridge', () => ({
  api: new Proxy({ generateText: h.generateText, onGenerateTextProgress: () => () => {} } as Record<string, unknown>, {
    get: (target, name: string) => target[name] ?? (name === 'then' ? undefined : async () => ({})),
  }),
  setActiveDebateId: vi.fn(),
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

const { useDebateStore } = await import('../store');
const { retryPausedSetupStep } = await import('../shared/retrySetupStep');
const { anonRefusalFromBody } = await import('../../../bridge/anonLimit');
const { spentPoolNotice } = await import('../../../utils/freePoolNotice');

const at = '2026-12-29T00:00:00.000Z';
const debate = () => ({
  id: 'retry-1', title: 'Delivery robots', created_at: at, updated_at: at, phase: 'clarification', source_type: 'topic',
  topic: { original: 'Delivery robots', refined: null, final: 'Delivery robots' },
  active_povers: ['accelerationist', 'safetyist', 'skeptic'],
  transcript: [{ id: 'S1', type: 'clarification', speaker: 'system', content: '1. Which cities?', taxonomy_refs: [], timestamp: at, metadata: { questions: ['Which cities?'] } }],
});
const spent = () => Object.assign(new Error('server words'), { httpStatus: 429, resetsAt: '2026-12-31T00:00:00.000Z', anonRefusal: anonRefusalFromBody(429, { error: 'free_pool_exhausted' })! });
const answers = () => useDebateStore.getState().activeDebate!.transcript.filter(e => e.type === 'answer');

beforeEach(() => {
  h.generateText.mockReset().mockRejectedValue(spent());
  useDebateStore.setState({ activeDebate: debate() as never, debateError: null, dailyLimitPaused: false });
});

describe('Retry after a spent free pool before the openings (t/3730)', () => {
  it('redoes the topic synthesis without a second answer', async () => {
    await useDebateStore.getState().submitAnswersAndSynthesize('Large ones.');
    expect(spentPoolNotice(useDebateStore.getState().debateError ?? '')).not.toBeNull();
    expect(answers()).toHaveLength(1);
    const asked = h.generateText.mock.calls.length;

    await retryPausedSetupStep(useDebateStore.getState);

    expect(h.generateText.mock.calls.length).toBeGreaterThan(asked);
    expect(h.generateText.mock.calls[asked][4]).toMatchObject({ purpose: expect.stringMatching(/refin|topic/i) });
    expect(answers()).toHaveLength(1);
  });

  it('redoes the automatic topic critique rather than asking clarifying questions', async () => {
    useDebateStore.setState({ activeDebate: { ...debate(), transcript: [] } as never });
    const critique = vi.fn().mockResolvedValue(undefined);
    const clarify = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ runTopicCritique: critique, runClarification: clarify });
    await retryPausedSetupStep(useDebateStore.getState);
    expect(critique).toHaveBeenCalledTimes(1);
    expect(clarify).not.toHaveBeenCalled();
  });

  it('redoes a paused re-evaluation of the suggested topic (t/3739)', async () => {
    useDebateStore.setState({ activeDebate: { ...debate(), transcript: [] } as never, topicCritiqueLoading: false });
    await useDebateStore.getState().reEvaluateSuggestedTopic('Sidewalk delivery robots in large cities');
    expect(spentPoolNotice(useDebateStore.getState().debateError ?? '')).not.toBeNull();
    const reEvaluate = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ reEvaluateSuggestedTopic: reEvaluate });
    await retryPausedSetupStep(useDebateStore.getState);
    expect(reEvaluate).toHaveBeenCalledWith('Sidewalk delivery robots in large cities');
  });

  it('redoes the synthesis, not an earlier paused re-evaluation, once the answers were submitted', async () => {
    useDebateStore.setState({ topicCritiqueLoading: false });
    await useDebateStore.getState().reEvaluateSuggestedTopic('Sidewalk delivery robots in large cities');
    useDebateStore.getState().setError(null);
    await useDebateStore.getState().submitAnswersAndSynthesize('Large ones.');
    const reEvaluate = vi.fn().mockResolvedValue(undefined);
    const synthesize = vi.fn().mockResolvedValue(undefined);
    useDebateStore.setState({ reEvaluateSuggestedTopic: reEvaluate, submitAnswersAndSynthesize: synthesize });
    await retryPausedSetupStep(useDebateStore.getState);
    expect(reEvaluate).not.toHaveBeenCalled();
    expect(synthesize).toHaveBeenCalledWith('Large ones.');
  });
});
