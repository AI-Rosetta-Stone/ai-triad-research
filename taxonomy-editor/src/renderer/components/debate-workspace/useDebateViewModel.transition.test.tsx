// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2522: a user's view switch goes through runViewTransition (the animated path), and only a user switch does.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook as rtlRenderHook, act } from '@testing-library/react';

const { runViewTransition } = vi.hoisted(() => ({ runViewTransition: vi.fn((_from: string, _to: string, apply: () => void) => apply()) }));
vi.mock('./viewTransition', () => ({ runViewTransition, afterViewTransition: (fn: () => void) => fn() }));

import { navHistory } from '../../navigation';
import { useDebateViewModel } from './useDebateViewModel';
import { whenEntryMounted } from './viewSwitcher';

import { topicWrapper } from '../../topic/testing';
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const renderHook = ((cb: Parameters<typeof rtlRenderHook>[0], options?: Parameters<typeof rtlRenderHook>[1]) => rtlRenderHook(cb, { ...options, wrapper: topicWrapper() })) as typeof rtlRenderHook;

const activeDebate = { id: 'd1', phase: 'closed', transcript: [{ id: 'a', type: 'statement' }, { id: 'b', type: 'statement' }] } as never;

beforeEach(() => {
  runViewTransition.mockClear();
  navHistory.push({ path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' });
  navHistory.push({ path: '/debate/d1?view=brief', placeKey: 'debate:d1', label: 'Debate: One' });
});

describe('selectView and the view transition (t/2522)', () => {
  it('a user switch calls runViewTransition with the old view, the new view and the switch, and the switch happens', () => {
    const { result } = renderHook(() => useDebateViewModel(activeDebate, null, 'standard'));
    expect(runViewTransition).not.toHaveBeenCalled(); // first render: no animation
    act(() => result.current.selectView('transcript'));
    expect(runViewTransition).toHaveBeenCalledTimes(1);
    expect(runViewTransition).toHaveBeenCalledWith('brief', 'transcript', expect.any(Function));
    expect(result.current.view).toBe('transcript');
    expect(result.current.announcement).toBe('Transcript view, 2 statements');
  });
  it('Back (a restore, not a user switch) changes the view without a transition', () => {
    const { result } = renderHook(() => useDebateViewModel(activeDebate, null, 'standard'));
    act(() => result.current.selectView('transcript'));
    runViewTransition.mockClear();
    act(() => navHistory.back());
    expect(result.current.view).toBe('brief');
    expect(runViewTransition).not.toHaveBeenCalled();
  });
  it('t/2609: a link that names a statement (Show in transcript) switches the view through runViewTransition too', () => {
    const { result } = renderHook(() => useDebateViewModel(activeDebate, null, 'standard'));
    runViewTransition.mockClear();
    act(() => whenEntryMounted('e1', () => undefined));
    expect(runViewTransition).toHaveBeenCalledWith('brief', 'transcript', expect.any(Function));
    expect(result.current.view).toBe('transcript');
  });
  it('t/2648: following a link twice flips from the view showing at each follow (the registered switcher does not keep a stale `from`)', () => {
    const { result } = renderHook(() => useDebateViewModel(activeDebate, null, 'standard'));
    act(() => whenEntryMounted('e1', () => undefined));
    expect(runViewTransition).toHaveBeenLastCalledWith('brief', 'transcript', expect.any(Function));
    act(() => result.current.selectView('how'));
    act(() => result.current.selectView('brief'));
    runViewTransition.mockClear();
    act(() => whenEntryMounted('e2', () => undefined));
    expect(runViewTransition).toHaveBeenCalledTimes(1);
    expect(runViewTransition).toHaveBeenCalledWith('brief', 'transcript', expect.any(Function));
    act(() => result.current.selectView('terms'));
    runViewTransition.mockClear();
    act(() => whenEntryMounted('e3', () => undefined));
    expect(runViewTransition).toHaveBeenCalledWith('terms', 'transcript', expect.any(Function));
  });
});
