// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1988 (Quality, p/418#15 must-pin 1): the silent service-worker update is for ANONYMOUS viewers only. These run with the poll gate switched ON
// (as prod serves it), where 'hidden or idle' really is 'not allowed to poll' for a signed-in viewer too: only the anonymity check keeps them out.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  needRefresh: false,
  dirtySize: 0,
  updateServiceWorker: vi.fn().mockResolvedValue(undefined),
  record: vi.fn(),
}));

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({ needRefresh: [h.needRefresh, vi.fn()], offlineReady: [false, vi.fn()], updateServiceWorker: h.updateServiceWorker }),
}));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (sel: (s: { dirty: Set<string> }) => unknown) => sel({ dirty: new Set(Array.from({ length: h.dirtySize }, (_, i) => `f${i}`)) }),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: true } }), onClientConfigRefresh: () => () => undefined }));

const { UpdatePrompt } = await import('./UpdatePrompt');
const { __resetPollGateForTests, setViewerAnonymous, isPollAllowed } = await import('../../lib/pollGate');

const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
};
const idle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000 + 2_000); }); };

beforeEach(() => {
  vi.useFakeTimers();
  h.needRefresh = true; h.dirtySize = 0;
  h.updateServiceWorker.mockClear(); h.record.mockClear();
  setVisibility('visible');
  __resetPollGateForTests(Date.now());
});
afterEach(() => { vi.useRealTimers(); });

describe('the silent update never reaches a signed-in viewer (gate on)', () => {
  it('premise: with the gate on, a signed-in hidden tab is not allowed to poll', () => {
    setVisibility('hidden');
    expect(isPollAllowed()).toBe(false);
  });

  it('a signed-in viewer (anonymous:false), hidden tab, no unsaved edits: never updated, only the prompt', async () => {
    setViewerAnonymous(false);
    setVisibility('hidden');
    render(<UpdatePrompt />);
    await idle();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it('a signed-in viewer idle on a visible tab for 30 minutes is not updated either', async () => {
    setViewerAnonymous(false);
    render(<UpdatePrompt />);
    await idle(); await idle(); await idle();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });

  it('a viewer whose anonymity is not yet known (no /api/auth/me answer) is not updated', async () => {
    setVisibility('hidden');
    render(<UpdatePrompt />);
    await idle();
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });
});

describe('an anonymous viewer in active use is left alone', () => {
  it('a visible tab with recent input and a waiting version is not updated, only when it hides or idles', async () => {
    setViewerAnonymous(true);
    render(<UpdatePrompt />);
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(9 * 60_000); });
    expect(h.updateServiceWorker).not.toHaveBeenCalled();
  });
});

describe('an anonymous viewer is updated exactly once', () => {
  it('further hidden/visible changes and idle time after the silent update do not call it again', async () => {
    setViewerAnonymous(true);
    setVisibility('hidden');
    render(<UpdatePrompt />);
    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
    act(() => { setVisibility('visible'); });
    act(() => { setVisibility('hidden'); });
    await idle();
    act(() => { setVisibility('visible'); });
    act(() => { setVisibility('hidden'); });
    expect(h.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(h.updateServiceWorker).toHaveBeenCalledWith(true);
  });
});
