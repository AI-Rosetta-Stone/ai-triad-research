// t/1491 (t/1487 D): DebateTab's consumption of Home's New Debate request.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useHomeNewDebateRequest } from './useHomeNewDebateRequest';

beforeEach(() => { useDebateStore.setState({ pendingNewDebate: null }); });

describe('useHomeNewDebateRequest', () => {
  it('does nothing without a request', () => {
    const setPrefill = vi.fn(); const setShow = vi.fn();
    renderHook(() => useHomeNewDebateRequest(() => Promise.resolve(true), setPrefill, setShow));
    expect(setShow).not.toHaveBeenCalled();
  });

  it('opens the dialog with the request after the quota check, and clears the signal (fires once)', async () => {
    const setPrefill = vi.fn(); const setShow = vi.fn();
    const quota = vi.fn().mockResolvedValue(true);
    const { rerender } = renderHook(() => useHomeNewDebateRequest(quota, setPrefill, setShow));
    act(() => { useDebateStore.getState().requestNewDebate({ topic: 'T', sourceType: 'url' }); });
    await waitFor(() => expect(setShow).toHaveBeenCalledWith(true));
    expect(setPrefill).toHaveBeenCalledWith({ topic: 'T', sourceType: 'url' });
    expect(useDebateStore.getState().pendingNewDebate).toBeNull();
    rerender();
    expect(setShow).toHaveBeenCalledTimes(1);
    expect(quota).toHaveBeenCalledTimes(1);
  });

  it('carries the use a home button chose (t/3772)', async () => {
    const setPrefill = vi.fn();
    renderHook(() => useHomeNewDebateRequest(() => Promise.resolve(true), setPrefill, vi.fn()));
    act(() => { useDebateStore.getState().requestNewDebate({ use: 'test_draft' }); });
    await waitFor(() => expect(setPrefill).toHaveBeenCalledWith({ topic: '', use: 'test_draft' }));
  });

  it('a quota refusal does not open the dialog but still clears the signal', async () => {
    const setPrefill = vi.fn(); const setShow = vi.fn();
    renderHook(() => useHomeNewDebateRequest(() => Promise.resolve(false), setPrefill, setShow));
    act(() => { useDebateStore.getState().requestNewDebate({ topic: 'T' }); });
    await waitFor(() => expect(useDebateStore.getState().pendingNewDebate).toBeNull());
    expect(setShow).not.toHaveBeenCalled();
  });
});
