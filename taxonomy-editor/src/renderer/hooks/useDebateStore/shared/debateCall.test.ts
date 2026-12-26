// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3530: the store says which model call is in flight.

import { describe, it, expect } from 'vitest';
import { makeSession, mockApi } from '../__tests__/storeTestHarness';
import { useDebateStore } from '../store';
import { debateGenerateText, debateGenerateTextWithSearch } from './rateLimitRetry';

const now = () => useDebateStore.getState().debateCall;
function held() {
  let done = () => {};
  const promise = new Promise<{ text: string }>(end => { done = () => end({ text: 'ok' }); });
  return { promise, done: () => done() };
}

describe('debateCall', () => {
  it('names the newest call in flight, falls back to the older one, and is null between calls', async () => {
    useDebateStore.setState({ activeDebate: makeSession() as never });
    const first = held(); const second = held();
    mockApi.generateText.mockReturnValueOnce(first.promise);
    mockApi.generateTextWithSearch.mockReturnValueOnce(second.promise);
    expect(now()).toBeNull();
    const a = debateGenerateText('a', 'prompt', 'model-a');
    expect(now()).toMatchObject({ model: 'model-a' });
    const started = now()!.startedAt;
    const b = debateGenerateTextWithSearch('b', 'prompt', 'model-b');
    expect(now()).toMatchObject({ model: 'model-b' });
    second.done(); await b;
    expect(now()).toEqual({ model: 'model-a', startedAt: started });
    first.done(); await a;
    expect(now()).toBeNull();
  });

  it('is cleared when a call fails', async () => {
    mockApi.generateText.mockRejectedValueOnce(new Error('down'));
    await expect(debateGenerateText('a', 'prompt', 'model-a')).rejects.toThrow('down');
    expect(now()).toBeNull();
  });
});
