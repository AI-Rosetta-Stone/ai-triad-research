// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1982 (t/1985): the gate is always on for a viewer the server has said is anonymous, whatever the config says.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const cfg = vi.hoisted(() => ({ enabled: false }));
vi.mock('../clientConfig', () => ({
  getClientConfig: () => ({ pollGate: { enabled: cfg.enabled } }),
  onClientConfigRefresh: () => () => undefined,
}));

import { gatedInterval, pollGateEnabled, setViewerAnonymous, isViewerAnonymous, __resetPollGateForTests } from '../pollGate';

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };

beforeEach(() => { vi.useFakeTimers(); cfg.enabled = false; visibility = 'visible'; __resetPollGateForTests(Date.now()); });
afterEach(() => { vi.useRealTimers(); });

describe('pollGate for an anonymous viewer (t/1982)', () => {
  it('is off with the config off until the viewer is marked anonymous', () => {
    expect(pollGateEnabled()).toBe(false);
    setViewerAnonymous(true);
    expect(isViewerAnonymous()).toBe(true);
    expect(pollGateEnabled()).toBe(true);
  });

  it('a hidden anonymous tab makes 0 calls in an hour; one catch-up call on becoming visible', async () => {
    setViewerAnonymous(true);
    const fn = vi.fn();
    const stop = gatedInterval(fn, 30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fn).toHaveBeenCalledTimes(1);

    setVisible(false);
    fn.mockClear();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fn).toHaveBeenCalledTimes(0);

    setVisible(true);
    window.dispatchEvent(new Event('pointerdown')); // an hour away is also idle: the returning user's first input re-opens the gate
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fn).toHaveBeenCalledTimes(1);
    stop();
  });

  it('marking the viewer anonymous after a poller started stops it in a hidden tab', async () => {
    visibility = 'hidden';
    const fn = vi.fn();
    const stop = gatedInterval(fn, 30_000); // gate off: polls as before
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fn.mock.calls.length).toBeGreaterThan(0);
    setViewerAnonymous(true);
    fn.mockClear();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(fn).toHaveBeenCalledTimes(0);
    stop();
  });

  it('setViewerAnonymous(false) restores the off behaviour: a hidden tab polls again', async () => {
    setViewerAnonymous(true);
    setViewerAnonymous(false);
    expect(pollGateEnabled()).toBe(false);
    visibility = 'hidden';
    const fn = vi.fn();
    const stop = gatedInterval(fn, 30_000);
    await vi.advanceTimersByTimeAsync(5 * 30_000);
    expect(fn).toHaveBeenCalledTimes(5);
    stop();
  });

  it('the config switched on still gates a viewer who is not anonymous', () => {
    cfg.enabled = true;
    expect(pollGateEnabled()).toBe(true);
    expect(isViewerAnonymous()).toBe(false);
  });

  it('__resetPollGateForTests clears the anonymous flag', () => {
    setViewerAnonymous(true);
    __resetPollGateForTests(Date.now());
    expect(isViewerAnonymous()).toBe(false);
    expect(pollGateEnabled()).toBe(false);
  });
});
