// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (t/1982): the error tab's opt-in 60 s auto-refresh goes through the poll gate and stops for good on a 401 or 403.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';

const getErrorSummary = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { getErrorSummary }, isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('./AdminErrorsTab.css', () => ({}));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ pollGate: { enabled: true } }), onClientConfigRefresh: () => () => undefined })); // the gate is on (it ships off, t/4258)

let visibility: DocumentVisibilityState = 'visible';
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
const setVisible = (v: boolean) => { visibility = v ? 'visible' : 'hidden'; document.dispatchEvent(new Event('visibilitychange')); };
const userInput = () => window.dispatchEvent(new Event('pointerdown')); // after 10 idle minutes the gate wants input before it polls again
const refusal = (status: number) => Object.assign(new Error(`HTTP ${status}`), { httpStatus: status });

const { AdminErrorsTab } = await import('./AdminErrorsTab');
const { __resetPollGateForTests } = await import('../../lib/pollGate');

const SUMMARY = { total: 5, today: 1, last7d: 2, last30d: 5, topErrors: [] };
beforeEach(() => { vi.useFakeTimers(); visibility = 'visible'; __resetPollGateForTests(Date.now()); getErrorSummary.mockReset().mockResolvedValue(SUMMARY); });
afterEach(() => { vi.useRealTimers(); });
const run = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const turnOnAutoRefresh = async () => { render(<AdminErrorsTab />); await run(0); fireEvent.click(screen.getByLabelText(/Auto-refresh/)); await run(0); };

describe('AdminErrorsTab auto-refresh through the poll gate (t/1986)', () => {
  it('makes no timed request until auto-refresh is switched on, then one every 60 s', async () => {
    render(<AdminErrorsTab />);
    await run(5 * 60_000);
    expect(getErrorSummary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByLabelText(/Auto-refresh/));
    await run(60_000);
    expect(getErrorSummary).toHaveBeenCalledTimes(2);
  });

  it('makes zero requests in an hour while hidden, then one catch-up on becoming visible', async () => {
    await turnOnAutoRefresh();
    const before = getErrorSummary.mock.calls.length;
    setVisible(false);
    await run(60 * 60_000);
    expect(getErrorSummary).toHaveBeenCalledTimes(before);
    await act(async () => { setVisible(true); userInput(); });
    await run(1_000);
    expect(getErrorSummary).toHaveBeenCalledTimes(before + 1);
  });

  it.each([401, 403])('stops for good after an HTTP %i', async (status) => {
    await turnOnAutoRefresh();
    getErrorSummary.mockRejectedValue(refusal(status));
    await run(60_000);
    const calls = getErrorSummary.mock.calls.length;
    await run(6 * 60 * 60_000);
    await act(async () => { setVisible(false); setVisible(true); userInput(); });
    await run(60_000);
    expect(getErrorSummary).toHaveBeenCalledTimes(calls);
  });

  it('keeps refreshing after an HTTP 500', async () => {
    await turnOnAutoRefresh();
    getErrorSummary.mockRejectedValue(refusal(500));
    await run(3 * 60_000);
    expect(getErrorSummary.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
});
