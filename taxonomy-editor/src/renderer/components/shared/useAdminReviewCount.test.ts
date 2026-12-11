// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (t/1982): the Toolbar admin review-count poll goes through the poll gate and stops for good on a 401 or 403.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const adminReviewStats = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { adminReviewStats, adminReviewConfigured: vi.fn().mockResolvedValue(true) }, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useFeatureFlags', () => ({ useFlag: () => true }));
vi.mock('../../utils/anonRouteGate', () => ({ skipForAnonymous: vi.fn().mockResolvedValue(false) }));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: true } }), onClientConfigRefresh: () => () => undefined })); // the gate is on (it ships off, t/4258)

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
const userInput = () => window.dispatchEvent(new Event('pointerdown')); // after 10 idle minutes the gate wants input before it polls again
const refusal = (status: number) => Object.assign(new Error(`HTTP ${status}`), { httpStatus: status });

const { useAdminReviewCount, ADMIN_REVIEW_POLL_MS } = await import('./useAdminReviewCount');
const { __resetPollGateForTests } = await import('../../lib/pollGate');

beforeEach(() => { vi.useFakeTimers(); visibility = 'visible'; __resetPollGateForTests(Date.now()); adminReviewStats.mockReset().mockResolvedValue({ total: 3 }); });
afterEach(() => { vi.useRealTimers(); });

describe('useAdminReviewCount through the poll gate (t/1986)', () => {
  it('polls once at mount and every 5 minutes while visible and active', async () => {
    const { result, unmount } = renderHook(() => useAdminReviewCount());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adminReviewStats).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(3);
    await vi.advanceTimersByTimeAsync(ADMIN_REVIEW_POLL_MS);
    expect(adminReviewStats).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('makes zero requests in an hour while hidden, then one catch-up on becoming visible', async () => {
    const { unmount } = renderHook(() => useAdminReviewCount());
    await vi.advanceTimersByTimeAsync(0);
    expect(adminReviewStats).toHaveBeenCalledTimes(1);
    setVisible(false);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(adminReviewStats).toHaveBeenCalledTimes(1);
    setVisible(true); userInput();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(adminReviewStats).toHaveBeenCalledTimes(2);
    unmount();
  });

  it.each([401, 403])('stops for good after an HTTP %i, even when visible and active for hours', async (status) => {
    adminReviewStats.mockRejectedValue(refusal(status));
    const { unmount } = renderHook(() => useAdminReviewCount());
    await vi.advanceTimersByTimeAsync(0);
    expect(adminReviewStats).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 24; i++) { await vi.advanceTimersByTimeAsync(ADMIN_REVIEW_POLL_MS); document.dispatchEvent(new Event('visibilitychange')); }
    setVisible(false); setVisible(true);
    await vi.advanceTimersByTimeAsync(ADMIN_REVIEW_POLL_MS);
    expect(adminReviewStats).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('keeps polling after an HTTP 500', async () => {
    adminReviewStats.mockRejectedValue(refusal(500));
    const { unmount } = renderHook(() => useAdminReviewCount());
    for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(ADMIN_REVIEW_POLL_MS); userInput(); } // input keeps the tab active (10 idle minutes would stop it)
    await vi.advanceTimersByTimeAsync(1_000);
    expect(adminReviewStats.mock.calls.length).toBeGreaterThanOrEqual(4);
    unmount();
  });
});
