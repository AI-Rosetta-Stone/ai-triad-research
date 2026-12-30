// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3761: a debate reopened while the free pool is still spent keeps its pause, so no Resume is offered that cannot work.
import { describe, it, expect, beforeEach } from 'vitest';

// Harness FIRST so its hoisted vi.mock registrations run before the store imports.
import { resetStore, makeSession, mockApi, localStorageMock } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { pauseMessageFor } from '../shared/guards';
import { setSessionAnonymous } from '../../../bridge/sessionAnonymity';

const later = () => new Date(Date.now() + 60_000).toISOString();
/** The server refuses the open debate's call: what the store does with it. */
function refuse(debateId: string): string {
  useDebateStore.setState({ activeDebate: makeSession({ id: debateId }) });
  const line = pauseMessageFor(Object.assign(new Error('refused'), { httpStatus: 429, resetsAt: later(), anonRefusal: { kind: 'free_pool', code: 'free_pool_exhausted' } }));
  useDebateStore.setState({ activeDebate: null });
  return line;
}

async function reopen(phase: 'opening' | 'debate'): Promise<void> {
  mockApi.loadDebateSession.mockResolvedValue(makeSession({ id: `d-${phase}`, phase, transcript: [] }));
  await useDebateStore.getState().loadDebate(`d-${phase}`);
  await new Promise((r) => setTimeout(r, 20));
}

describe('reopening a debate after the free pool is spent', () => {
  let line: string;

  beforeEach(() => {
    resetStore();
    setSessionAnonymous(true);
    // The harness's localStorage keeps nothing; this test is about what is kept.
    const stored = new Map<string, string>();
    localStorageMock.setItem.mockImplementation((key: string, value: string) => { stored.set(key, value); });
    localStorageMock.getItem.mockImplementation((key: string) => stored.get(key) ?? null);
    localStorageMock.clear.mockImplementation(() => stored.clear());
    Object.assign(mockApi, { getApiKeys: async () => [] });
    mockApi.checkAnonymousSession.mockResolvedValue(true);
    line = refuse('d-opening'); // a guest's session
  });

  it('pauses a debate still in its openings', async () => {
    await reopen('opening');
    expect(useDebateStore.getState()).toMatchObject({ debateError: line, dailyLimitPaused: true });
  });

  it("pauses a signed-in user's debate although the app has not yet noted who they are", async () => {
    setSessionAnonymous(false);
    refuse('d-opening');
    setSessionAnonymous(true); // as on a reload: the default until the bootstrap has asked
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    await reopen('opening');
    expect(useDebateStore.getState()).toMatchObject({ dailyLimitPaused: true, debateError: expect.stringContaining('Free AI access is used up') });
  });

  it('leaves it alone for a signed-in user who now has their own key', async () => {
    setSessionAnonymous(false);
    line = refuse('d-opening');
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    Object.assign(mockApi, { getApiKeys: async () => ['…abcd'] });
    await reopen('opening');
    expect(useDebateStore.getState().debateError).toBeNull();
  });

  it('leaves another debate alone: the server may have admitted it', async () => {
    localStorage.clear();
    refuse('d-refused');
    await reopen('opening');
    expect(useDebateStore.getState().debateError).toBeNull();
  });

  it('leaves a debate past its openings alone', async () => {
    refuse('d-debate');
    await reopen('debate');
    expect(useDebateStore.getState().debateError).toBeNull();
  });
});
