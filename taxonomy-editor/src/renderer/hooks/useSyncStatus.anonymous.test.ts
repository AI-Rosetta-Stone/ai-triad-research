// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1982 (t/1985): an anonymous viewer cannot sync, so the sync status poll never fires; a signed-in viewer polls every 45 s.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const getSyncStatus = vi.hoisted(() => vi.fn());
vi.mock('../utils/syncApi', () => ({ getSyncStatus }));
vi.mock('../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: false } }), onClientConfigRefresh: () => () => undefined }));

const { useSyncStatus, SYNC_POLL_MS } = await import('./useSyncStatus');
const { __resetPollGateForTests, setViewerAnonymous } = await import('../lib/pollGate');

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  __resetPollGateForTests(Date.now());
  getSyncStatus.mockReset().mockResolvedValue({
    enabled: true, unsynced_count: 0, session_branch: null, pr_number: null, pr_url: null,
    push_pending: false, github_configured: true, main_updated_available: false, rebase_in_progress: false,
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('useSyncStatus for an anonymous viewer (t/1982)', () => {
  it('reads once at load, then makes 0 requests over an hour visible and an hour hidden', async () => {
    const { unmount } = renderHook(() => useSyncStatus());
    await vi.advanceTimersByTimeAsync(0);
    expect(getSyncStatus).toHaveBeenCalledTimes(1);
    setViewerAnonymous(true); // /api/auth/me answered: anonymous
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(getSyncStatus).toHaveBeenCalledTimes(1);
    setVisible(false);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(getSyncStatus).toHaveBeenCalledTimes(1);
    setVisible(true);
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 3);
    expect(getSyncStatus).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('a signed-in viewer (not marked anonymous) still polls every 45 s', async () => {
    const { unmount } = renderHook(() => useSyncStatus());
    await vi.advanceTimersByTimeAsync(0);
    expect(getSyncStatus).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
    expect(getSyncStatus).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SYNC_POLL_MS);
    expect(getSyncStatus).toHaveBeenCalledTimes(3);
    unmount();
  });
});
