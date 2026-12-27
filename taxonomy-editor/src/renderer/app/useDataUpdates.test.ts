// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const loadAll = vi.fn();
const setState = vi.fn();
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ loadAll }), setState: (s: unknown) => setState(s) } }));
const pullDataTracked = vi.fn();
vi.mock('../utils/syncApi', () => ({ pullDataTracked: (fn: () => Promise<unknown>) => pullDataTracked(fn) }));
const apiMock = vi.hoisted(() => ({
  checkDataUpdates: vi.fn(), pullDataUpdates: vi.fn(), getChangedFiles: vi.fn(), openDiffWindow: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: apiMock }));

import { useDataUpdates } from './useDataUpdates';

const available = { available: true, behindCount: 2, aheadCount: 0, diverged: false };

beforeEach(() => { vi.clearAllMocks(); apiMock.checkDataUpdates.mockResolvedValue(available); });
afterEach(() => { vi.useRealTimers(); });

describe('useDataUpdates (t/1581)', () => {
  it('does not check while loading, checks once loading ends, and keeps only an available answer', async () => {
    const { result, rerender } = renderHook(({ loading }) => useDataUpdates(loading), { initialProps: { loading: true } });
    expect(apiMock.checkDataUpdates).not.toHaveBeenCalled();
    rerender({ loading: false });
    await waitFor(() => expect(result.current.dataUpdate).toEqual(available));
    apiMock.checkDataUpdates.mockResolvedValue({ ...available, available: false });
    const second = renderHook(() => useDataUpdates(false));
    await waitFor(() => expect(apiMock.checkDataUpdates).toHaveBeenCalledTimes(2));
    expect(second.result.current.dataUpdate).toBeNull();
  });

  it('a failed check is recorded as a warn and leaves no banner', async () => {
    apiMock.checkDataUpdates.mockRejectedValue(new Error('offline'));
    const { result } = renderHook(() => useDataUpdates(false));
    await waitFor(() => expect(record).toHaveBeenCalled());
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'app', level: 'warn', message: 'Data update check failed' });
    expect(result.current.dataUpdate).toBeNull();
  });

  it('a successful pull reports it, clears the banner, then reloads the taxonomy after a second', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    pullDataTracked.mockResolvedValue({ success: true, message: 'ok' });
    const { result } = renderHook(() => useDataUpdates(false));
    await vi.waitFor(() => expect(result.current.dataUpdate).not.toBeNull());
    await act(async () => { await result.current.handlePullUpdates(); });
    expect(result.current.pullResult).toBe('Updated successfully. Reloading...');
    expect(result.current.dataUpdate).toBeNull();
    expect(result.current.pulling).toBe(false);
    expect(loadAll).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(loadAll).toHaveBeenCalledWith(true);
    expect(result.current.pullResult).toBeNull();
  });

  it('items the pull left without a fresh vector raise the stale banner, after the reload (t/3595)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    pullDataTracked.mockResolvedValue({ success: true, message: 'ok', staleNodeIds: ['acc-beliefs-001'] });
    const { result } = renderHook(() => useDataUpdates(false));
    await act(async () => { await result.current.handlePullUpdates(); });
    expect(setState).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(loadAll).toHaveBeenCalledWith(true);
    expect(setState).toHaveBeenCalledWith({ embeddingsStale: true, staleEmbeddingNodeIds: ['acc-beliefs-001'] });
    expect(loadAll.mock.invocationCallOrder[0]).toBeLessThan(setState.mock.invocationCallOrder[0]);
  });

  it('an applied update with a warning shows it, still reloads, and keeps it past the timer (t/3595)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    pullDataTracked.mockResolvedValue({ success: true, message: 'w', warning: 'search may be out of date' });
    const { result } = renderHook(() => useDataUpdates(false));
    await act(async () => { await result.current.handlePullUpdates(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(loadAll).toHaveBeenCalledWith(true);
    expect(result.current.pullWarning).toBe('search may be out of date');
    expect(result.current.pullResult).toBeNull();
    act(() => result.current.dismissUpdate());
    expect(result.current.pullWarning).toBeNull();
  });

  it('a refused pull shows the reason; a thrown one is recorded as an error and shown', async () => {
    const { result } = renderHook(() => useDataUpdates(false));
    pullDataTracked.mockResolvedValueOnce({ success: false, message: 'conflict' });
    await act(async () => { await result.current.handlePullUpdates(); });
    expect(result.current.pullResult).toBe('Update failed: conflict');
    pullDataTracked.mockRejectedValueOnce(new Error('net down'));
    await act(async () => { await result.current.handlePullUpdates(); });
    expect(result.current.pullResult).toBe('Error: Error: net down');
    expect(result.current.pulling).toBe(false);
    expect(record.mock.calls.at(-1)![0]).toMatchObject({ level: 'error', message: 'data pull failed' });
  });

  it('Show Files fetches then toggles; a failed fetch is recorded and leaves it hidden; dismiss clears the lot', async () => {
    const files = [{ path: 'a.json', status: 'M' }];
    apiMock.getChangedFiles.mockResolvedValueOnce(files);
    const { result } = renderHook(() => useDataUpdates(false));
    await waitFor(() => expect(result.current.dataUpdate).not.toBeNull());
    await act(async () => { await result.current.handleShowFiles(); });
    expect(result.current.showFiles).toBe(true);
    expect(result.current.changedFiles).toEqual(files);
    expect(result.current.loadingFiles).toBe(false);
    await act(async () => { await result.current.handleShowFiles(); });
    expect(result.current.showFiles).toBe(false);
    expect(apiMock.getChangedFiles).toHaveBeenCalledTimes(1);
    apiMock.getChangedFiles.mockRejectedValueOnce(new Error('git'));
    await act(async () => { await result.current.handleShowFiles(); });
    expect(result.current.showFiles).toBe(false);
    expect(record.mock.calls.at(-1)![0]).toMatchObject({ level: 'error', message: 'failed to fetch changed files' });
    act(() => result.current.dismissUpdate());
    expect(result.current.dataUpdate).toBeNull();
    expect(result.current.changedFiles).toBeNull();
    expect(result.current.showFiles).toBe(false);
  });

  it('View Diff opens the diff window for the path', () => {
    const { result } = renderHook(() => useDataUpdates(true));
    result.current.handleViewDiff('x/y.json');
    expect(apiMock.openDiffWindow).toHaveBeenCalledWith('x/y.json');
  });
});
