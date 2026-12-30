// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3761: a debate reopened while the free pool is still spent keeps its pause, so no Resume is offered that cannot work.
import { describe, it, expect, beforeEach } from 'vitest';

// Harness FIRST so its hoisted vi.mock registrations run before the store imports.
import { resetStore, makeSession, mockApi, localStorageMock } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { freePoolSpentLine } from '../../../utils/freePoolNotice';
import { setSessionAnonymous } from '../../../bridge/sessionAnonymity';

const later = () => new Date(Date.now() + 60_000).toISOString();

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
    Object.assign(mockApi, { getApiKeys: async () => [] });
    line = freePoolSpentLine({ kind: 'free_pool', code: 'free_pool_exhausted' }, later()); // the harness session is a guest
  });

  it('pauses a debate still in its openings', async () => {
    await reopen('opening');
    expect(useDebateStore.getState()).toMatchObject({ debateError: line, dailyLimitPaused: true });
  });

  it('leaves it alone for a signed-in user who now has their own key', async () => {
    setSessionAnonymous(false);
    line = freePoolSpentLine({ kind: 'free_pool', code: 'free_pool_exhausted' }, later());
    Object.assign(mockApi, { getApiKeys: async () => ['…abcd'] });
    await reopen('opening');
    expect(useDebateStore.getState().debateError).toBeNull();
  });

  it('leaves a debate past its openings alone', async () => {
    await reopen('debate');
    expect(useDebateStore.getState().debateError).toBeNull();
  });
});
