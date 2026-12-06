// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1382: the Home example-debate hook. The unmount guard: a list that resolves after the reader left Home must not store a pick,
// set state, or log a WARN for a screen that is gone.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@bridge', () => ({ api: { listCommunityDebates: vi.fn(), listDebateSessions: vi.fn() }, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));

import { useHomeReplayPath } from './useHomeReplay';
import { HOME_REPLAY_SESSION_KEY, type HomeReplaySource } from './homeReplay';

const GOOD = { id: 'deb-good', phase: 'closed', turn_count: 12, camps: ['acc', 'saf', 'skp'] };

beforeEach(() => { sessionStorage.clear(); mockRecord.mockClear(); });

describe('useHomeReplayPath (t/1382)', () => {
  it('returns null while loading, then the path of the pick, and stores the id', async () => {
    const source: HomeReplaySource = { kind: 'community', list: async () => [GOOD] };
    const { result } = renderHook(() => useHomeReplayPath(source));
    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toBe('/debate/deb-good?community=1&from=home'));
    expect(sessionStorage.getItem(HOME_REPLAY_SESSION_KEY)).toBe('deb-good');
  });

  it('a list that resolves after unmount stores nothing and logs nothing', async () => {
    let release: (rows: unknown[]) => void = () => {};
    const source: HomeReplaySource = { kind: 'community', list: () => new Promise<unknown[]>(r => { release = r; }) };
    const { unmount } = renderHook(() => useHomeReplayPath(source));
    unmount();
    release([GOOD]);
    await new Promise(r => setTimeout(r, 20));
    expect(sessionStorage.getItem(HOME_REPLAY_SESSION_KEY)).toBeNull();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('an empty list after unmount logs no WARN, and a failed list after unmount logs none either', async () => {
    let release: (rows: unknown[]) => void = () => {};
    const empty: HomeReplaySource = { kind: 'local', list: () => new Promise<unknown[]>(r => { release = r; }) };
    renderHook(() => useHomeReplayPath(empty)).unmount();
    release([]);
    let fail: (e: Error) => void = () => {};
    const failing: HomeReplaySource = { kind: 'local', list: () => new Promise<unknown[]>((_r, j) => { fail = j; }) };
    renderHook(() => useHomeReplayPath(failing)).unmount();
    fail(new Error('disk'));
    await new Promise(r => setTimeout(r, 20));
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('while mounted, an empty list logs one WARN naming the source and the hook stays null', async () => {
    const source: HomeReplaySource = { kind: 'local', list: async () => [] };
    const { result } = renderHook(() => useHomeReplayPath(source));
    await waitFor(() => expect(mockRecord).toHaveBeenCalledTimes(1));
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('local debate list is empty') }));
    expect(result.current).toBeNull();
  });
});
