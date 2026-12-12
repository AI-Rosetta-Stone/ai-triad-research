// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (t/1982): the admin review panel's 60 s poll goes through the poll gate and any 401 or 403 ends it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';

const adminReviewQueue = vi.hoisted(() => vi.fn());
const adminReviewStats = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({
  api: { adminReviewQueue: (...a: unknown[]) => adminReviewQueue(...a), adminReviewStats: (...a: unknown[]) => adminReviewStats(...a), adminReviewConfigured: vi.fn().mockResolvedValue(true) },
  isElectronMode: () => false,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useUserProfile: () => ({ isAdmin: true }) }));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn(), bridgePost: vi.fn(), bridgeDel: vi.fn() }));
vi.mock('../../../../../lib/electron-shared/components/ErrorBoundary', () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock('../analysis', () => ({ CalibrationReviewViewer: () => null }));
vi.mock('./CommunityReviewViewer', () => ({ CommunityReviewViewer: () => null }));
vi.mock('./FeatureFlagsPanel', () => ({ FeatureFlagsPanel: () => null }));
vi.mock('./AllowlistPanel', () => ({ AllowlistPanel: () => null }));
vi.mock('./RuntimeConfigPanel', () => ({ RuntimeConfigPanel: () => null }));
vi.mock('./SupportAdminPanel', () => ({ SupportAdminPanel: () => null }));
vi.mock('./FeatureFlagsPanel.css', () => ({}));
vi.mock('./AllowlistPanel.css', () => ({}));
vi.mock('./AdminReviewPanel.css', () => ({}));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: true } }), onClientConfigRefresh: () => () => undefined })); // the gate is on (it ships off, t/4258)

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
const userInput = () => window.dispatchEvent(new Event('pointerdown')); // after 10 idle minutes the gate wants input before it polls again
const refusal = (status: number) => Object.assign(new Error(`HTTP ${status}`), { httpStatus: status });

const { AdminReviewPanel } = await import('./AdminReviewPanel');
const { __resetPollGateForTests } = await import('../../lib/pollGate');

beforeEach(() => {
  vi.useFakeTimers(); visibility = 'visible'; __resetPollGateForTests(Date.now());
  adminReviewQueue.mockReset().mockResolvedValue({ items: [] });
  adminReviewStats.mockReset().mockResolvedValue({ total: 0, byDomain: {} });
});
afterEach(() => { vi.useRealTimers(); });
const run = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

describe('AdminReviewPanel through the poll gate (t/1986)', () => {
  it('polls every 60 s while visible and active', async () => {
    render(<AdminReviewPanel />);
    await run(0);
    expect(adminReviewQueue).toHaveBeenCalledTimes(1);
    await run(60_000);
    expect(adminReviewQueue).toHaveBeenCalledTimes(2);
  });

  it('makes zero requests in an hour while hidden, then one catch-up on becoming visible', async () => {
    render(<AdminReviewPanel />);
    await run(0);
    setVisible(false);
    await run(60 * 60_000);
    expect(adminReviewQueue).toHaveBeenCalledTimes(1);
    await act(async () => { setVisible(true); userInput(); });
    await run(1_000);
    expect(adminReviewQueue).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403])('stops for good after an HTTP %i', async (status) => {
    render(<AdminReviewPanel />);
    await run(0);
    adminReviewQueue.mockRejectedValue(refusal(status));
    await run(60_000);
    const calls = adminReviewQueue.mock.calls.length;
    await run(6 * 60 * 60_000);
    await act(async () => { setVisible(false); setVisible(true); userInput(); });
    await run(60_000);
    expect(adminReviewQueue).toHaveBeenCalledTimes(calls);
  });

  it('keeps polling after an HTTP 500', async () => {
    render(<AdminReviewPanel />);
    await run(0);
    adminReviewQueue.mockRejectedValue(refusal(500));
    await run(3 * 60_000);
    expect(adminReviewQueue.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});
