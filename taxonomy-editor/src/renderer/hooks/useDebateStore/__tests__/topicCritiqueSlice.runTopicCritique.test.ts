// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1588: characterization of runTopicCritique (topicCritiqueSlice) written on the ORIGINAL code before
// the complexity refactor: guards, start-of-run state, the suggested-topic branch, the commit, and the
// failure path. The shared harness mocks the lib, taxonomy store and API; the recorder is mocked here.
import { describe, it, expect, vi } from 'vitest';
import { mockApi, makeSession } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { parseTopicCritique } from '@lib/debate/topicCritique';

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: mockRecord, setEventContext: vi.fn() }),
}));

function arm(): void {
  mockApi.computeQueryEmbedding.mockResolvedValue({ vector: [0.1, 0.2, 0.3] });
  mockApi.computeEmbeddings.mockResolvedValue({ vectors: [] });
  mockApi.generateText.mockResolvedValue({ text: '{}' });
}

function critique(over: Record<string, unknown> = {}) {
  return {
    rating: 'good', composite_score: 14, frame_score: { total: 6 },
    structural_score: { total: 8, activated_nodes: [], coverage: {} }, rewritten_topic: null, lineage_frame: [], ...over,
  } as ReturnType<typeof parseTopicCritique>;
}

const run = () => useDebateStore.getState().runTopicCritique();

describe('runTopicCritique guards (t/1588)', () => {
  it('does nothing with no active debate: no state change, no AI call', async () => {
    useDebateStore.setState({ activeDebate: null, debateError: 'keep' as any });
    await run();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(useDebateStore.getState().debateError).toBe('keep');
    expect(useDebateStore.getState().topicCritiqueLoading).toBe(false);
  });

  it.each([
    ['a non-topic debate', { source_type: 'document' }, false],
    ['an existing critique', { topic: { original: 'a', refined: null, final: 'a', critique: { rating: 'good' } } }, false],
    ['a run already in flight', {}, true],
  ])('%s: returns before touching debateError', async (_n, over, loading) => {
    useDebateStore.setState({ activeDebate: makeSession(over) as any, topicCritiqueLoading: loading, debateError: 'keep' as any });
    await run();
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(useDebateStore.getState().debateError).toBe('keep');
    expect(mockRecord).not.toHaveBeenCalled();
  });
});

describe('runTopicCritique run (t/1588)', () => {
  it('sets loading and clears debateError at the start, records started, and ends with loading off and no activity', async () => {
    arm();
    let loadingDuringCall: boolean | undefined;
    let errorDuringCall: unknown = 'unset';
    mockApi.generateText.mockImplementation(async () => {
      loadingDuringCall = useDebateStore.getState().topicCritiqueLoading;
      errorDuringCall = useDebateStore.getState().debateError;
      return { text: '{}' };
    });
    useDebateStore.setState({ activeDebate: makeSession() as any, debateError: 'old' as any });
    await run();
    expect(loadingDuringCall).toBe(true);
    expect(errorDuringCall).toBeNull();
    const started = mockRecord.mock.calls.map((c) => c[0]).find((r) => r.message === 'topicCritique.started');
    expect(started).toMatchObject({ type: 'topic.critique', component: 'debate-store', level: 'info', debate_id: 'session-1' });
    expect(started.data).toMatchObject({ phase: 'setup', transcript_length: 0 });
    expect(started.data.critique_model).toBeTruthy();
    const s = useDebateStore.getState();
    expect(s.topicCritiqueLoading).toBe(false);
    expect(s.debateActivity).toBeNull();
  });

  it('stores the critique on the fresh debate, saves, and records the summary (no suggestion)', async () => {
    arm();
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    const d = useDebateStore.getState().activeDebate!;
    expect(d.topic.critique).toMatchObject({ rating: 'good', composite_score: 14 });
    expect((d.topic as any).suggested_critique).toBeUndefined();
    expect(mockApi.saveDebateSession).toHaveBeenCalledTimes(1);
    const summary = mockRecord.mock.calls.map((c) => c[0]).find((r) => String(r.message).startsWith('Topic critique:'));
    expect(summary.message).toBe('Topic critique: good (14/20)');
    expect(summary).toMatchObject({ type: 'topic.critique', component: 'debate-store', level: 'info', debate_id: 'session-1' });
    expect(summary.data).toEqual({ structural: 8, frame: 6, rating: 'good' });
  });

  it('a critique without a frame score records frame 0 in the summary', async () => {
    arm();
    vi.mocked(parseTopicCritique).mockReturnValueOnce(critique({ frame_score: undefined }));
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    const summary = mockRecord.mock.calls.map((c) => c[0]).find((r) => String(r.message).startsWith('Topic critique:'));
    expect(summary.data.frame).toBe(0);
  });

  it('a rewritten topic that differs is scored again and kept when it scores at least the original', async () => {
    arm();
    vi.mocked(parseTopicCritique)
      .mockReturnValueOnce(critique({ rewritten_topic: 'Better topic' }))
      .mockReturnValueOnce(critique({ rating: 'strong', composite_score: 14 }));
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    expect(mockApi.generateText).toHaveBeenCalledTimes(2);
    const d = useDebateStore.getState().activeDebate!;
    expect((d.topic as any).suggested_critique).toMatchObject({ rating: 'strong', composite_score: 14 });
    const summary = mockRecord.mock.calls.map((c) => c[0]).find((r) => String(r.message).startsWith('Topic critique:'));
    expect(summary.message).toBe('Topic critique: good (14/20), suggested: strong (14/20)');
  });

  it('a suggestion that scores lower is discarded', async () => {
    arm();
    vi.mocked(parseTopicCritique)
      .mockReturnValueOnce(critique({ rewritten_topic: 'Worse topic' }))
      .mockReturnValueOnce(critique({ composite_score: 13 }));
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    expect(mockApi.generateText).toHaveBeenCalledTimes(2);
    expect((useDebateStore.getState().activeDebate!.topic as any).suggested_critique).toBeUndefined();
  });

  it('a rewritten topic equal to the current topic is not scored again', async () => {
    arm();
    vi.mocked(parseTopicCritique).mockReturnValueOnce(critique({ rewritten_topic: 'AI governance' }));
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    expect(mockApi.generateText).toHaveBeenCalledTimes(1);
  });

  it('a failing suggestion scoring is recorded as a warn and does not fail the critique', async () => {
    arm();
    vi.mocked(parseTopicCritique).mockReturnValueOnce(critique({ rewritten_topic: 'Better topic' }));
    mockApi.generateText.mockResolvedValueOnce({ text: '{}' }).mockRejectedValueOnce(new Error('sug boom'));
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    const d = useDebateStore.getState().activeDebate!;
    expect(d.topic.critique).toBeDefined();
    expect((d.topic as any).suggested_critique).toBeUndefined();
    const warn = mockRecord.mock.calls.map((c) => c[0]).find((r) => r.message === 'Suggested topic scoring failed');
    expect(warn).toMatchObject({ type: 'system.error', level: 'warn', debate_id: 'session-1' });
  });

  it('commits without a debate when it was cleared mid-run: loading off, activity cleared, nothing saved as a debate', async () => {
    arm();
    mockApi.generateText.mockImplementation(async () => {
      useDebateStore.setState({ activeDebate: null });
      return { text: '{}' };
    });
    useDebateStore.setState({ activeDebate: makeSession() as any });
    await run();
    const s = useDebateStore.getState();
    expect(s.activeDebate).toBeNull();
    expect(s.topicCritiqueLoading).toBe(false);
    expect(s.debateActivity).toBeNull();
  });
});

describe('runTopicCritique failure (t/1588)', () => {
  it('records a system.error warn, ends loading with no activity, leaves debateError null and skips the save', async () => {
    arm();
    mockApi.computeQueryEmbedding.mockRejectedValue(new Error('embed down'));
    useDebateStore.setState({ activeDebate: makeSession() as any, debateError: 'old' as any });
    await run();
    const rec = mockRecord.mock.calls.map((c) => c[0]).find((r) => r.message === 'Topic critique failed');
    expect(rec).toMatchObject({ type: 'system.error', component: 'debate-store', level: 'warn', debate_id: 'session-1' });
    expect(rec.error).toMatchObject({ name: 'Error' });
    expect(rec.error.message).toContain('embed down');
    const s = useDebateStore.getState();
    expect(s.topicCritiqueLoading).toBe(false);
    expect(s.debateActivity).toBeNull();
    expect(s.debateError).toBeNull();
    expect(s.activeDebate!.topic.critique).toBeUndefined();
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });
});
