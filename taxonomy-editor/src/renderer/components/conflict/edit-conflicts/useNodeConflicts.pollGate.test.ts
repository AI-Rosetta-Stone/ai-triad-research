// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (t/1982): the node-conflicts 30 s poll goes through the poll gate.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const getNodeConflicts = vi.hoisted(() => vi.fn());
vi.mock('./nodeConflictsApi', () => ({ getNodeConflicts }));
vi.mock('../../../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: true } }), onClientConfigRefresh: () => () => undefined })); // the gate is on (it ships off, t/4258)

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
const userInput = () => window.dispatchEvent(new Event('pointerdown')); // after 10 idle minutes the gate wants input before it polls again
const refusal = (status: number) => Object.assign(new Error(`HTTP ${status}`), { httpStatus: status });

const { useNodeConflicts } = await import('./useNodeConflicts');
const { __resetPollGateForTests } = await import('../../../lib/pollGate');

beforeEach(() => { vi.useFakeTimers(); visibility = 'visible'; __resetPollGateForTests(Date.now()); getNodeConflicts.mockReset().mockResolvedValue({ enabled: true, behind_by: 0, conflicts: [] }); });
afterEach(() => { vi.useRealTimers(); });

describe('useNodeConflicts through the poll gate (t/1986)', () => {
  it('polls every 30 s while visible and active', async () => {
    const { unmount } = renderHook(() => useNodeConflicts());
    await vi.advanceTimersByTimeAsync(0);
    expect(getNodeConflicts).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getNodeConflicts).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('makes zero requests in an hour while hidden, then one catch-up on becoming visible', async () => {
    const { unmount } = renderHook(() => useNodeConflicts());
    await vi.advanceTimersByTimeAsync(0);
    setVisible(false);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(getNodeConflicts).toHaveBeenCalledTimes(1);
    setVisible(true); userInput();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getNodeConflicts).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('never polls when the feature is off', async () => {
    getNodeConflicts.mockResolvedValue({ enabled: false, behind_by: 0, conflicts: [] });
    const { unmount } = renderHook(() => useNodeConflicts());
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(getNodeConflicts).toHaveBeenCalledTimes(1);
    unmount();
  });
});
