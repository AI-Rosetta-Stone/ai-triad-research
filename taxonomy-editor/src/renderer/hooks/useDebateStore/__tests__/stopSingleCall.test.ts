// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3774: Stop also shows while one call is in flight outside a run (probing questions, fact check, synthesis,
// clarification). It must cancel that call, keep its result out of the debate, and show no error.

import { describe, it, expect, beforeEach } from 'vitest';
// Harness FIRST so its hoisted vi.mock registrations run before the store imports.
import { makeSession, mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { makeCancellationError } from '../../../bridge/cancellation';

type Store = ReturnType<typeof useDebateStore.getState>;

const statement = (id: string) => ({ id, type: 'statement', speaker: 'skeptic', content: 'A statement about audits.', taxonomy_refs: [], timestamp: '2026-01-01T00:00:00Z' });

function seed() {
  const session = makeSession({ phase: 'debate', transcript: [statement('e1'), statement('e2'), statement('e3')] as never });
  useDebateStore.setState({ activeDebate: session as unknown as Store['activeDebate'], activeDebateId: session.id, debateError: null, runStop: null });
}

const s = () => useDebateStore.getState();

const calls: [string, () => Promise<void>][] = [
  ['probing questions', () => s().requestProbingQuestions()],
  ['fact check', () => s().factCheckSelection('The measure passed in 12 states across the country last year.', 'e1')],
  ['synthesis', () => s().requestSynthesis()],
  ['clarification', () => s().runClarification()],
];

describe.each(calls)('Stop during a %s call (t/3774)', (_name, call) => {
  beforeEach(() => { mockApi.generateText.mockReset(); seed(); });

  it('aborts the call, adds nothing to the debate and shows no error', async () => {
    let signal: AbortSignal | undefined;
    mockApi.generateText.mockImplementation(async (...args: unknown[]) => {
      signal = (args[4] as { signal?: AbortSignal } | undefined)?.signal;
      s().stopDebateRun();
      // What the bridges do with an aborted signal.
      if (signal?.aborted) throw makeCancellationError();
      return { text: '{"questions":[{"text":"A question?"}]}' };
    });
    const before = s().activeDebate!.transcript.length;

    await call();

    expect(mockApi.generateText).toHaveBeenCalled();
    expect(signal?.aborted).toBe(true);
    expect(s().activeDebate!.transcript.length).toBe(before);
    expect(s().debateError).toBeNull();
    expect(s().debateGenerating).toBeNull();
  });
});
