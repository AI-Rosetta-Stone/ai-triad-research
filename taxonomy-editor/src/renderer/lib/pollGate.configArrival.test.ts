// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1982: a poller started before /api/config/client answered (gate still off by default) must stop when the served config turns the gate on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
const cfg = vi.hoisted(() => ({ enabled: false, listeners: [] as Array<() => void> }));
vi.mock('./clientConfig', () => ({
  getClientConfig: () => ({ pollGate: { enabled: cfg.enabled } }),
  onClientConfigRefresh: (l: () => void) => { cfg.listeners.push(l); return () => undefined; },
}));
const { gatedInterval, __resetPollGateForTests } = await import('./pollGate');
let vis: DocumentVisibilityState = 'hidden';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
beforeEach(() => { vi.useFakeTimers(); cfg.enabled = false; vis = 'hidden'; __resetPollGateForTests(Date.now()); });
afterEach(() => vi.useRealTimers());
describe('config arrives after the poller started (background-opened tab)', () => {
  it('stops polling once the served config turns the gate on', async () => {
    const fn = vi.fn();
    const stop = gatedInterval(fn, 30_000);        // started while config is still the default (off)
    await vi.advanceTimersByTimeAsync(60_000);
    const before = fn.mock.calls.length;
    cfg.enabled = true;                            // initClientConfig() resolves with pollGate.enabled = true, then notifies
    cfg.listeners.forEach(l => l());
    await vi.advanceTimersByTimeAsync(60 * 60_000); // an hour, tab never seen, no input, no visibilitychange
    expect(fn.mock.calls.length - before).toBe(0);
    stop();
  });
});
