// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812 (TL review of #6603): a registry import that fails must not leave a ?how= deep link on 'Loading...' forever: the theory page is shown, with a failed
// flag and a Retry.
import { describe, it, expect, vi } from 'vitest';
import { renderHook as baseRenderHook, waitFor, act, type RenderHookOptions } from '@testing-library/react';
import { topicWrapper } from '../../topic/testing';
import type { DebateSession } from '@lib/debate/types';

vi.mock('@bridge', () => ({ isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../debate-diagnostics/diagnosticsRegistry', () => { throw new Error('chunk gone'); });

import { useHowModel } from './useHowModel';

const debate = { id: 'd', transcript: [] } as unknown as DebateSession;

// t/3104: useHowModel reads the topic on screen.
const renderHook = <R, P>(hook: (props: P) => R, options?: RenderHookOptions<P>) => baseRenderHook(hook, { ...options, wrapper: topicWrapper() });

describe('useHowModel: a failed registry import', () => {
  it('is failed, then ready (a deep link to an item does not wait forever) and shows the theory page; the entry is not rewritten', async () => {
    const normalise = vi.fn();
    const { result } = renderHook(() => useHowModel(debate, 'how', { item: 'transcript', at: null }, vi.fn(), normalise));
    expect(result.current.ready).toBe(false); // loading
    await waitFor(() => expect(result.current.registryFailed).toBe(true));
    expect(result.current.ready).toBe(true);
    expect(result.current.item).toBe('theory');
    expect(normalise).not.toHaveBeenCalled();
    act(() => result.current.retryRegistry());
    await waitFor(() => expect(result.current.registryFailed).toBe(true)); // fails again, visibly
  });
  it('a theory deep link needs no registry to be ready', () => {
    const { result } = renderHook(() => useHowModel(debate, 'how', { item: null, at: null }, vi.fn(), vi.fn()));
    expect(result.current.ready).toBe(true);
  });
});

describe('useHowModel: ?entry= after a failed registry load (TL review of #6622)', () => {
  it('is not erased while the list could not be loaded', async () => {
    const normaliseEntry = vi.fn();
    const { result } = renderHook(() => useHowModel(debate, 'how', { item: 'transcript', at: null, entry: 'S7' }, vi.fn(), vi.fn(), { normaliseEntry }));
    await waitFor(() => expect(result.current.registryFailed).toBe(true));
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(normaliseEntry).not.toHaveBeenCalled();
  });
});
