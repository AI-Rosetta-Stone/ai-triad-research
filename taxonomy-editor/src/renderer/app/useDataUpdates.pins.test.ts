// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581 (RefactorerComplex mutation gate on useDataUpdates.ts): the pulling flag while a pull is pending, the recorder's
// record shape (type and component) for a failed pull and a failed file fetch, and dismiss closing an open file list.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ loadAll: vi.fn() }) } }));
const pullDataTracked = vi.fn();
vi.mock('../utils/syncApi', () => ({ pullDataTracked: (fn: () => Promise<unknown>) => pullDataTracked(fn) }));
const apiMock = vi.hoisted(() => ({
  checkDataUpdates: vi.fn(), pullDataUpdates: vi.fn(), getChangedFiles: vi.fn(), openDiffWindow: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: apiMock }));

import { useDataUpdates } from './useDataUpdates';

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.checkDataUpdates.mockResolvedValue({ available: true, behindCount: 1, aheadCount: 0, diverged: false });
});

describe('useDataUpdates pins (t/1581)', () => {
  it('pulling is true while the pull is pending and false after', async () => {
    let finish!: (v: { success: boolean; message: string }) => void;
    pullDataTracked.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useDataUpdates(false));
    expect(result.current.pulling).toBe(false);
    let pending!: Promise<void>;
    act(() => { pending = result.current.handlePullUpdates(); });
    expect(result.current.pulling).toBe(true);
    await act(async () => { finish({ success: false, message: 'no' }); await pending; });
    expect(result.current.pulling).toBe(false);
  });

  it('a thrown pull is recorded as a system.error from the app component', async () => {
    pullDataTracked.mockRejectedValue(new Error('net down'));
    const { result } = renderHook(() => useDataUpdates(false));
    await act(async () => { await result.current.handlePullUpdates(); });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'app', level: 'error', message: 'data pull failed' });
  });

  it('a failed changed-files fetch is recorded as a system.error from the app component', async () => {
    apiMock.getChangedFiles.mockRejectedValue(new Error('git'));
    const { result } = renderHook(() => useDataUpdates(false));
    await act(async () => { await result.current.handleShowFiles(); });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'app', level: 'error', message: 'failed to fetch changed files' });
  });

  it('dismiss closes an OPEN file list as well as clearing the banner and the files', async () => {
    apiMock.getChangedFiles.mockResolvedValue([{ path: 'a.json', status: 'M' }]);
    const { result } = renderHook(() => useDataUpdates(false));
    await waitFor(() => expect(result.current.dataUpdate).not.toBeNull());
    await act(async () => { await result.current.handleShowFiles(); });
    expect(result.current.showFiles).toBe(true);
    act(() => result.current.dismissUpdate());
    expect(result.current.showFiles).toBe(false);
    expect(result.current.changedFiles).toBeNull();
    expect(result.current.dataUpdate).toBeNull();
  });
});
