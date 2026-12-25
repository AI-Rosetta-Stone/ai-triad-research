// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3305: the desktop reads the source marks again when the window comes back, once however many screens show them.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup, act } from '@testing-library/react';

const h = vi.hoisted(() => ({ getSourceMarks: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('@bridge', () => ({ api: { getSourceMarks: h.getSourceMarks } }));

const { useSourceMarks, resetSourceMarksForTests } = await import('./useSourceMarks');

const answer = (ids: string[]) => ({ status: 'marks', noSourceNodeIds: ids });
const noSource = (m: ReturnType<typeof useSourceMarks>) => (m.kind === 'marks' ? [...m.noSource] : []);

describe('useSourceMarks re-reads on the desktop (t/3305)', () => {
  beforeEach(() => { resetSourceMarksForTests(); h.getSourceMarks.mockReset(); (window as unknown as { electronAPI: unknown }).electronAPI = {}; });
  afterEach(() => { cleanup(); delete (window as unknown as { electronAPI?: unknown }).electronAPI; });

  it('shows the rebuilt marks on every screen after one more read', async () => {
    h.getSourceMarks.mockResolvedValueOnce(answer(['acc-beliefs-001'])).mockResolvedValueOnce(answer([]));
    const first = renderHook(() => useSourceMarks());
    const second = renderHook(() => useSourceMarks());
    await waitFor(() => expect(noSource(second.result.current)).toEqual(['acc-beliefs-001']));

    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(noSource(first.result.current)).toEqual([]));
    expect(noSource(second.result.current)).toEqual([]);
    expect(h.getSourceMarks).toHaveBeenCalledTimes(2);
  });

  it('does not re-read on the website', async () => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    h.getSourceMarks.mockResolvedValue(answer([]));
    const { result } = renderHook(() => useSourceMarks());
    await waitFor(() => expect(result.current.kind).toBe('marks'));
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(h.getSourceMarks).toHaveBeenCalledTimes(1);
  });
});
