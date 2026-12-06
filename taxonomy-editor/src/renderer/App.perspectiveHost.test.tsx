// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1398 (t/1379 PR 2): every routed window carries the one Perspective profile host, so a chip card's
// 'Read the full profile' opens the dialog in the debate pop-out too (it returned before the main app's host).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

// Must be declared before the deferred App import so vitest hoists them.
vi.mock('@bridge', () => ({
  api: { getCliFileArg: vi.fn().mockResolvedValue(null) },
  isElectronMode: () => false,
  emitBriefTimeout: vi.fn(),
  emitBriefRetriesExhausted: vi.fn(),
  setActiveDebateId: vi.fn(),
}));
vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));
vi.mock('./lib/clientConfig', () => ({ initClientConfig: vi.fn() }));
vi.mock('./lib/flightRecorderInit', () => ({ initFlightRecorder: vi.fn() }));
vi.mock('./lib/swEventListener', () => ({ initSwEventListener: vi.fn() }));
vi.mock('./lib/initAnalyticsSession', () => ({ initAnalyticsSession: vi.fn() }));
vi.mock('./hooks/useFeatureFlags', () => ({
  useFeatureFlagStore: { getState: () => ({ refresh: vi.fn() }) },
  useFlag: () => false,
}));
vi.mock('./hooks/useTheoryLinkHotkey', () => ({ useTheoryLinkHotkey: vi.fn() }));
// Sentinel for the pop-out route, without its deep dependency graph.
vi.mock('./components/debate/DebatePopoutWindow', () => ({
  DebatePopoutWindow: () => <div data-testid="popout-sentinel" />,
}));

const { App } = await import('./App');
const { openPerspectiveProfile, closePerspectiveProfile } = await import('./components/perspectiveProfile/openPerspectiveProfile');

describe('routed windows host the Perspective profile (t/1398)', () => {
  const originalHash = window.location.hash;

  beforeEach(() => { (window as unknown as { electronAPI?: unknown }).electronAPI = {}; });
  afterEach(() => {
    act(() => closePerspectiveProfile());
    vi.restoreAllMocks();
    window.location.hash = originalHash;
    delete (window as Record<string, unknown>).electronAPI;
  });

  it('the debate pop-out opens a profile dialog when openPerspectiveProfile is called', async () => {
    window.location.hash = '#debate-window?debateId=abc';
    render(<App />);
    expect(await screen.findByTestId('popout-sentinel')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => openPerspectiveProfile({ camp: 'skeptic' }));
    expect(screen.getByRole('dialog', { name: 'Skeptic perspective profile' })).toBeTruthy();
  });
});
