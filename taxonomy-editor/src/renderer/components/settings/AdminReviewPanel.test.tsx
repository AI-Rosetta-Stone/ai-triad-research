// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1116: an open #admin tab whose session lapsed kept polling /api/admin/review/* every 60 s (the server answers
// 403 anon_route_blocked, never 401, so nothing stopped it). The poll must stop on that refusal and say why.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';

const adminReviewQueue = vi.fn();
const adminReviewStats = vi.fn();
vi.mock('@bridge', () => ({
  api: { adminReviewQueue: (...a: unknown[]) => adminReviewQueue(...a), adminReviewStats: (...a: unknown[]) => adminReviewStats(...a), adminReviewConfigured: vi.fn().mockResolvedValue(true) },
  isElectronMode: () => false,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({ useUserProfile: () => ({ isAdmin: true }) }));
vi.mock('../../bridge/web-bridge', () => ({ bridgeGet: vi.fn(), bridgePost: vi.fn(), bridgeDel: vi.fn() }));
vi.mock('../../../../../lib/electron-shared/components/ErrorBoundary', () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock('../analysis', () => ({ CalibrationReviewViewer: () => null }));
vi.mock('./CommunityReviewViewer', () => ({
  CommunityReviewViewer: ({ onActionComplete }: { onActionComplete: (notice?: string) => void }) => (
    <button onClick={() => onActionComplete('This was already approved.')}>decide</button>
  ),
}));
vi.mock('./FeatureFlagsPanel', () => ({ FeatureFlagsPanel: () => null }));
vi.mock('./AllowlistPanel', () => ({ AllowlistPanel: () => null }));
vi.mock('./RuntimeConfigPanel', () => ({ RuntimeConfigPanel: () => null }));
vi.mock('./SupportAdminPanel', () => ({ SupportAdminPanel: () => null }));
vi.mock('./FeatureFlagsPanel.css', () => ({}));
vi.mock('./AllowlistPanel.css', () => ({}));
vi.mock('./AdminReviewPanel.css', () => ({}));

import { AdminReviewPanel } from './AdminReviewPanel';

const signInRefusal = Object.assign(new Error('HTTP 403 anon_route_blocked'), { httpStatus: 403, problem: 'anon_route_blocked' });

describe('AdminReviewPanel polling (t/1116)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    adminReviewQueue.mockReset();
    adminReviewStats.mockReset();
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('stops polling and shows a sign-in notice after a 403 anon_route_blocked', async () => {
    adminReviewQueue.mockResolvedValueOnce({ items: [] });
    adminReviewStats.mockResolvedValueOnce({ total: 0, byDomain: {} });
    render(<AdminReviewPanel />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(adminReviewQueue).toHaveBeenCalledTimes(1);

    adminReviewQueue.mockRejectedValue(signInRefusal);
    adminReviewStats.mockRejectedValue(signInRefusal);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(adminReviewQueue).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Your session has ended/)).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(adminReviewQueue).toHaveBeenCalledTimes(2);
  });

  it('keeps polling after an ordinary failure', async () => {
    adminReviewQueue.mockRejectedValue(new Error('HTTP 500'));
    adminReviewStats.mockResolvedValue({ total: 0, byDomain: {} });
    render(<AdminReviewPanel />);
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
    expect(adminReviewQueue.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText(/Your session has ended/)).toBeNull();
  });
});

describe('AdminReviewPanel already-decided notice (t/3687)', () => {
  afterEach(() => { cleanup(); });

  it('keeps the message on screen after the reload takes the item off the list', async () => {
    const item = { id: 'g1', domain: 'community', submitterDisplay: 'Old submitter', status: 'pending', submittedAt: '2026-01-01T00:00:00Z', itemCount: 1 };
    adminReviewQueue.mockReset().mockResolvedValueOnce({ items: [item] }).mockResolvedValue({ items: [] });
    adminReviewStats.mockReset().mockResolvedValue({ total: 0, byDomain: {} });
    render(<AdminReviewPanel />);
    fireEvent.click(await screen.findByText('Old submitter'));
    fireEvent.click(screen.getByText('decide'));
    expect(await screen.findByText(/No pending reviews/)).toBeInTheDocument();
    expect(screen.queryByText('Old submitter')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('This was already approved.');
  });
});
