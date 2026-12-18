// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513: the Aligned tab's data hook: loading first (no empty frame), the cross-camp count only once loaded, errors recorded and retryable, and a result for a node already left is dropped.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const getAlignedItems = vi.fn();
vi.mock('@bridge', () => ({ api: { getAlignedItems: (id: string) => getAlignedItems(id) } }));

import { usePossiblyRelated } from './usePossiblyRelated';
import type { AlignedRow } from '../../bridge/types';

const r = (id: string, sameCamp = false): AlignedRow => ({ id, label: id, pov: 'safetyist', category: 'Beliefs', score: 0.95, mutual: false, direction: 'out', rationale: null, sameCamp });
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

beforeEach(() => { getAlignedItems.mockReset(); record.mockClear(); });

describe('usePossiblyRelated (t/2513)', () => {
  it('starts loading with no count, then reports the cross-camp rows only in the count', async () => {
    const d = deferred<AlignedRow[]>();
    getAlignedItems.mockReturnValue(d.promise);
    const { result } = renderHook(() => usePossiblyRelated('acc-beliefs-001'));
    expect(result.current.status).toBe('loading');
    expect(result.current.crossCount).toBeNull();
    await act(async () => { d.resolve([r('a'), r('b'), r('c', true)]); });
    expect(result.current.status).toBe('ready');
    expect(result.current.crossCount).toBe(2);
    expect(result.current.rows).toHaveLength(3);
  });

  it('moving to another item goes back to loading, not to the previous item\'s rows', async () => {
    const second = deferred<AlignedRow[]>();
    getAlignedItems.mockResolvedValueOnce([r('a')]).mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(({ id }) => usePossiblyRelated(id), { initialProps: { id: 'n1' } });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    rerender({ id: 'n2' });
    expect(result.current.status).toBe('loading');
    expect(result.current.crossCount).toBeNull();
    await act(async () => { second.resolve([]); });
    expect(result.current.status).toBe('ready');
    expect(result.current.crossCount).toBe(0);
  });

  it('drops a result that arrives after the reader has moved on', async () => {
    const first = deferred<AlignedRow[]>();
    getAlignedItems.mockReturnValueOnce(first.promise).mockResolvedValueOnce([r('z')]);
    const { result, rerender } = renderHook(({ id }) => usePossiblyRelated(id), { initialProps: { id: 'n1' } });
    rerender({ id: 'n2' });
    await waitFor(() => expect(result.current.rows.map(x => x.id)).toEqual(['z']));
    await act(async () => { first.resolve([r('stale')]); });
    expect(result.current.rows.map(x => x.id)).toEqual(['z']);
  });

  it('records a failure, shows the error state and retries on reload', async () => {
    getAlignedItems.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([r('a')]);
    const { result } = renderHook(() => usePossiblyRelated('n1'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'prel-tab' }));
    expect(result.current.crossCount).toBeNull();
    act(() => result.current.reload());
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.crossCount).toBe(1);
  });
});
