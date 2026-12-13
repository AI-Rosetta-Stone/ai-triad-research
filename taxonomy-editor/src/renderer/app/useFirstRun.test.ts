// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { topicWrapper } from '../topic/testing';
import { renderHook, act, waitFor } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const apiMock = vi.hoisted(() => ({ isDataAvailable: vi.fn(), getDataRoot: vi.fn(), getCopyStatus: vi.fn() }));
vi.mock('@bridge', () => ({ api: apiMock }));
const initAIModels = vi.fn();
vi.mock('../hooks/useTaxonomyStore', () => ({ initAIModels: () => initAIModels(), useTaxonomyStore: { getState: () => ({ loadAll: vi.fn() }) } }));
const refreshFlags = vi.fn();
vi.mock('../hooks/useFeatureFlags', () => ({ useFeatureFlagStore: { getState: () => ({ refresh: refreshFlags }) } }));
const hydrate = vi.fn();
vi.mock('../store/preferencesStore', () => ({ usePreferencesStore: { getState: () => ({ hydrate }) } }));
const bindToolMemoryOwner = vi.fn();
vi.mock('../navigation/toolMemory', () => ({ bindToolMemoryOwner: (...a: unknown[]) => bindToolMemoryOwner(...a) }));
const skipForAnonymous = vi.fn();
vi.mock('../utils/anonRouteGate', () => ({ skipForAnonymous: (...a: unknown[]) => skipForAnonymous(...a) }));
const bootstrap = vi.fn();
vi.mock('./bootstrapAfterModelsLoaded', () => ({ bootstrapAfterModelsLoaded: (_topic: unknown, fn: () => void) => bootstrap(fn) }));

import { useFirstRun } from './useFirstRun';

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.isDataAvailable.mockResolvedValue(true);
  apiMock.getDataRoot.mockResolvedValue('/data');
  apiMock.getCopyStatus.mockResolvedValue({ state: 'copying' });
  initAIModels.mockResolvedValue(undefined);
  refreshFlags.mockResolvedValue(undefined);
  skipForAnonymous.mockResolvedValue(false);
  bootstrap.mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('useFirstRun (t/1581)', () => {
  it('data present: no first-run, binds the tool memory to the data root, loads the taxonomy, hydrates preferences', async () => {
    const { result } = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() });
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(1));
    expect(result.current.showFirstRun).toBe(false);
    expect(result.current.dataRoot).toBe('/data');
    expect(bindToolMemoryOwner).toHaveBeenCalledWith('root', '/data');
    expect(refreshFlags).toHaveBeenCalled();
    expect(hydrate).toHaveBeenCalledTimes(1);
  });

  it('data missing: first-run on, nothing loaded', async () => {
    apiMock.isDataAvailable.mockResolvedValue(false);
    const { result } = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() });
    await waitFor(() => expect(result.current.showFirstRun).toBe(true));
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('an anonymous visitor gets no data root and no memory binding; a data-root error is recorded as a warn and means no root', async () => {
    skipForAnonymous.mockResolvedValue(true);
    const anon = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() });
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(1));
    expect(anon.result.current.dataRoot).toBe('');
    expect(bindToolMemoryOwner).not.toHaveBeenCalled();
    expect(apiMock.getDataRoot).not.toHaveBeenCalled();
    skipForAnonymous.mockResolvedValue(false);
    apiMock.getDataRoot.mockRejectedValue(new Error('403'));
    const denied = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() });
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(2));
    expect(denied.result.current.dataRoot).toBe('');
    expect(record.mock.calls.at(-1)![0]).toMatchObject({ component: 'app', level: 'warn', message: 'getDataRoot failed (expected for non-admin users)' });
  });

  it('first-run Complete and Skip each end first-run and load through the given loader', async () => {
    apiMock.isDataAvailable.mockResolvedValue(false);
    const loadAll = vi.fn();
    const { result } = renderHook(() => useFirstRun(loadAll), { wrapper: topicWrapper() });
    await waitFor(() => expect(result.current.showFirstRun).toBe(true));
    await act(async () => { result.current.handleFirstRunComplete(); });
    expect(result.current.showFirstRun).toBe(false);
    await waitFor(() => expect(bootstrap).toHaveBeenCalledWith(loadAll));
    await act(async () => { result.current.handleFirstRunSkip(); });
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(2));
  });

  it('web with a data root and no data: polls the copy; a completed copy that left data available ends first-run and loads', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    apiMock.isDataAvailable.mockResolvedValueOnce(false);
    apiMock.getCopyStatus.mockResolvedValue({ state: 'complete' });
    const { result } = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() }); // the bootstrap sees no data (first answer); the poll's re-check sees it (default true)
    await waitFor(() => expect(apiMock.getCopyStatus).toHaveBeenCalled());
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(1));
    expect(result.current.showFirstRun).toBe(false);
    expect(result.current.copyStatus).toBeNull();
    await waitFor(() => expect(bootstrap).toHaveBeenCalledTimes(1));
  });

  it('web: a copy still running keeps first-run on and shows its status; a complete copy with no data keeps the error screen state', async () => {
    vi.stubEnv('VITE_TARGET', 'web');
    apiMock.isDataAvailable.mockResolvedValue(false);
    const { result } = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() });
    await waitFor(() => expect(result.current.copyStatus).toEqual({ state: 'copying' }));
    expect(result.current.showFirstRun).toBe(true);
    apiMock.getCopyStatus.mockResolvedValue({ state: 'complete' });
    await waitFor(() => expect(result.current.copyStatus).toEqual({ state: 'complete' }), { timeout: 4000 });
    expect(result.current.showFirstRun).toBe(true);
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it('not web: no copy polling', async () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    apiMock.isDataAvailable.mockResolvedValue(false);
    const { result } = renderHook(() => useFirstRun(vi.fn()), { wrapper: topicWrapper() });
    await waitFor(() => expect(result.current.showFirstRun).toBe(true));
    expect(apiMock.getCopyStatus).not.toHaveBeenCalled();
  });
});
