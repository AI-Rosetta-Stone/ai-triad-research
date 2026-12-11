// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (Quality, p/418#15 must-pins 2, 3, 4): who polls the admin review count, and the Electron configured arm that moved out of Toolbar.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  flag: true,
  electron: false,
  skip: false as boolean | Promise<boolean>,
  stats: vi.fn(),
  configured: vi.fn(),
  record: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: { adminReviewStats: h.stats, adminReviewConfigured: h.configured }, isElectronMode: () => h.electron }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => h.flag }));
vi.mock('../../utils/anonRouteGate', () => ({ skipForAnonymous: () => Promise.resolve(h.skip) }));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: true } }), onClientConfigRefresh: () => () => undefined }));

const { useAdminReviewCount, ADMIN_REVIEW_POLL_MS } = await import('./useAdminReviewCount');
const { __resetPollGateForTests } = await import('../../lib/pollGate');

const userInput = () => window.dispatchEvent(new Event('pointerdown'));
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); userInput(); };
const errorRecords = () => h.record.mock.calls.filter(c => c[0]?.type === 'system.error');

beforeEach(() => {
  vi.useFakeTimers();
  h.flag = true; h.electron = false; h.skip = false;
  h.stats.mockReset().mockResolvedValue({ total: 4 });
  h.configured.mockReset().mockResolvedValue(true);
  h.record.mockClear();
  __resetPollGateForTests(Date.now());
});
afterEach(() => { vi.useRealTimers(); });

describe('who polls (web mode)', () => {
  it('a non-admin web viewer (flag off) makes no stats request and starts no timer, for hours', async () => {
    h.flag = false;
    const { result, unmount } = renderHook(() => useAdminReviewCount());
    for (let i = 0; i < 12; i++) await tick(ADMIN_REVIEW_POLL_MS);
    expect(h.stats).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(result.current).toBe(0);
    unmount();
  });

  it('an admin web viewer (flag on) does poll', async () => {
    const { result, unmount } = renderHook(() => useAdminReviewCount());
    await tick(0);
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(4);
    unmount();
  });
});

describe('the anonymous skip and unmount', () => {
  it('skipForAnonymous true: no stats request ever, the count stays 0 and nothing is recorded as an error', async () => {
    h.skip = true;
    const { result, unmount } = renderHook(() => useAdminReviewCount());
    for (let i = 0; i < 4; i++) await tick(ADMIN_REVIEW_POLL_MS);
    expect(h.stats).not.toHaveBeenCalled();
    expect(result.current).toBe(0);
    expect(errorRecords()).toHaveLength(0);
    unmount();
  });

  it('unmounting before the anonymous check answers means the stats request is never made', async () => {
    let release!: (skip: boolean) => void;
    h.skip = new Promise<boolean>(r => { release = r; });
    const { unmount } = renderHook(() => useAdminReviewCount());
    unmount();
    await act(async () => { release(false); await vi.advanceTimersByTimeAsync(0); });
    expect(h.stats).not.toHaveBeenCalled();
  });

  it('unmounting stops the timer: no polls afterwards', async () => {
    const { unmount } = renderHook(() => useAdminReviewCount());
    await tick(0);
    unmount();
    const before = h.stats.mock.calls.length;
    for (let i = 0; i < 4; i++) await tick(ADMIN_REVIEW_POLL_MS);
    expect(h.stats.mock.calls.length).toBe(before);
  });
});

describe('the Electron arm (adminReviewConfigured)', () => {
  beforeEach(() => { h.electron = true; h.flag = false; /* the flag does not matter in Electron */ });

  it('before the configured answer arrives there is no stats request', async () => {
    let answer!: (configured: boolean) => void;
    h.configured.mockReturnValue(new Promise<boolean>(r => { answer = r; }));
    const { unmount } = renderHook(() => useAdminReviewCount());
    await tick(0);
    expect(h.configured).toHaveBeenCalled();
    expect(h.stats).not.toHaveBeenCalled();
    await act(async () => { answer(true); await vi.advanceTimersByTimeAsync(0); });
    expect(h.stats).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('configured false: no stats request, and the answer is asked once, not on every tick', async () => {
    h.configured.mockResolvedValue(false);
    const { result, unmount } = renderHook(() => useAdminReviewCount());
    for (let i = 0; i < 4; i++) await tick(ADMIN_REVIEW_POLL_MS);
    expect(h.stats).not.toHaveBeenCalled();
    expect(h.configured).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(0);
    unmount();
  });

  it('configured true: one stats request on the answer, then polling continues every 5 minutes', async () => {
    h.configured.mockResolvedValue(true);
    const { result, unmount } = renderHook(() => useAdminReviewCount());
    await tick(0);
    expect(h.stats).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(4);
    await tick(ADMIN_REVIEW_POLL_MS);
    expect(h.stats).toHaveBeenCalledTimes(2);
    await tick(ADMIN_REVIEW_POLL_MS);
    expect(h.stats).toHaveBeenCalledTimes(3);
    expect(h.configured).toHaveBeenCalledTimes(1);
    unmount();
  });
});
