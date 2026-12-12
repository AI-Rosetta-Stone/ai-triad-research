// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 + t/1774: useAuthStatus tells the poll gate whether the viewer is anonymous AND binds the tool memory to that
// user. Both calls sit on one line (a merge kept both), so each is pinned here, in both directions. The gate is told through
// pollGate.noteAuthMeAnswer (t/1982: it acts only on a real boolean `anonymous`; its own rules are pinned in viewerAnonymousAssumption.test.tsx).

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useAuthStatus } from './useAuthStatus';

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));
vi.mock('../bridge/web-bridge', () => ({ bridgeGet: vi.fn() }));
vi.mock('../lib/pollGate', () => ({ noteAuthMeAnswer: vi.fn() }));
vi.mock('../navigation/toolMemory', () => ({ bindToolMemoryOwner: vi.fn() }));

import { bridgeGet } from '../bridge/web-bridge';
import { noteAuthMeAnswer } from '../lib/pollGate';
import { bindToolMemoryOwner } from '../navigation/toolMemory';

describe('useAuthStatus: the /api/auth/me answer reaches the poll gate and the tool memory', () => {
  const originalTarget = import.meta.env.VITE_TARGET;

  beforeEach(() => {
    import.meta.env.VITE_TARGET = 'web';
    vi.mocked(noteAuthMeAnswer).mockClear();
    vi.mocked(bindToolMemoryOwner).mockClear();
  });
  afterEach(() => {
    import.meta.env.VITE_TARGET = originalTarget;
    vi.mocked(bridgeGet).mockReset();
  });

  it('an anonymous answer: gate told anonymous, memory bound to "anonymous", answer returned', async () => {
    const answer = { user: 'anon-7', anonymous: true, idp: 'none' };
    vi.mocked(bridgeGet).mockResolvedValue(answer);
    const { result } = renderHook(() => useAuthStatus());
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(bridgeGet).toHaveBeenCalledWith('/api/auth/me');
    expect(noteAuthMeAnswer).toHaveBeenCalledTimes(1);
    expect(noteAuthMeAnswer).toHaveBeenCalledWith(answer);
    expect(bindToolMemoryOwner).toHaveBeenCalledTimes(1);
    expect(bindToolMemoryOwner).toHaveBeenCalledWith('user', 'anonymous');
    expect(result.current).toEqual(answer);
  });

  it('a signed-in answer: gate told not anonymous, memory bound to that user, answer returned', async () => {
    const answer = { user: 'alice@example.org', anonymous: false, idp: 'github' };
    vi.mocked(bridgeGet).mockResolvedValue(answer);
    const { result } = renderHook(() => useAuthStatus());
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(noteAuthMeAnswer).toHaveBeenCalledTimes(1);
    expect(noteAuthMeAnswer).toHaveBeenCalledWith(answer);
    expect(bindToolMemoryOwner).toHaveBeenCalledTimes(1);
    expect(bindToolMemoryOwner).toHaveBeenCalledWith('user', 'alice@example.org');
    expect(result.current).toEqual(answer);
  });

  it('a null answer binds nothing, is handed to the gate (which ignores it, t/1988) and does not throw (t/2031)', async () => {
    vi.mocked(bridgeGet).mockResolvedValue(null as never);
    const { result } = renderHook(() => useAuthStatus());
    await waitFor(() => expect(noteAuthMeAnswer).toHaveBeenCalledWith(null));
    expect(bindToolMemoryOwner).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it('off the web target it asks nothing and binds nothing', async () => {
    import.meta.env.VITE_TARGET = 'desktop';
    const { result } = renderHook(() => useAuthStatus());
    expect(result.current).toBeNull();
    expect(bridgeGet).not.toHaveBeenCalled();
    expect(noteAuthMeAnswer).not.toHaveBeenCalled();
    expect(bindToolMemoryOwner).not.toHaveBeenCalled();
  });
});
