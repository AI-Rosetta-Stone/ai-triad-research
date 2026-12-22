// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (TL review of #6527): a user-initiated view switch starts at the top of the page; with no scroller that is a logged fallback.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook as rtlRenderHook, act } from '@testing-library/react';
import { useDebateViewModel } from './useDebateViewModel';
import * as fallbackWarn from './fallbackWarn';

import { topicWrapper } from '../../topic/testing';
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const renderHook = ((cb: Parameters<typeof rtlRenderHook>[0], options?: Parameters<typeof rtlRenderHook>[1]) => rtlRenderHook(cb, { ...options, wrapper: topicWrapper() })) as typeof rtlRenderHook;

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('selectView scrolling', () => {
  it('warns once with no .debate-scroll-content', () => {
    const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
    const { result } = renderHook(() => useDebateViewModel(null, null, 'standard'));
    warn.mockClear();
    act(() => result.current.selectView('transcript'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('useDebateViewModel');
  });
  it('scrolls the scroller to the top and does not warn when it exists', () => {
    const warn = vi.spyOn(fallbackWarn, 'warnFallback').mockImplementation(() => {});
    const scroller = document.createElement('div');
    scroller.className = 'debate-scroll-content';
    scroller.scrollTo = vi.fn() as never;
    document.body.appendChild(scroller);
    const { result } = renderHook(() => useDebateViewModel(null, null, 'standard'));
    warn.mockClear();
    act(() => result.current.selectView('transcript'));
    expect(scroller.scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(warn).not.toHaveBeenCalled();
  });
});
