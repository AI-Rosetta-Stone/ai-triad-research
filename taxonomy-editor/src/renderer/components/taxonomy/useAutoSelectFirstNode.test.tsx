// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936: a camp opened by a collection gesture (double-click, Shift+Enter, the context menu, the More List button) stays on the
// list with nothing selected; every other arrival keeps the first-node auto-select (t/4640#40).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

vi.mock('../../navigation', () => ({ expectReplace: vi.fn() }));

import { useAutoSelectFirstNode } from './useAutoSelectFirstNode';
import { markCollectionArrival, __resetToolMemoryForTest } from '../../navigation/toolMemory';

beforeEach(() => __resetToolMemoryForTest());

describe('useAutoSelectFirstNode and the collection gestures (t/1936)', () => {
  it('selects the first node when a camp opens with nothing selected', () => {
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', ['acc-1', 'acc-2'], null, select));
    expect(select).toHaveBeenCalledWith('acc-1');
  });

  it('does not select when a collection gesture opened the camp', () => {
    markCollectionArrival();
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', ['acc-1', 'acc-2'], null, select));
    expect(select).not.toHaveBeenCalled();
  });

  it('the skip is spent by one arrival: the next camp change selects again', () => {
    markCollectionArrival();
    const select = vi.fn();
    const { rerender } = renderHook(({ pov }) => useAutoSelectFirstNode(pov, ['x-1'], null, select), { initialProps: { pov: 'acc' } });
    rerender({ pov: 'saf' });
    expect(select).toHaveBeenCalledWith('x-1');
  });

  it('a mark nothing consumed does not linger past its window', () => {
    markCollectionArrival(Date.now() - 10_000);
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', ['acc-1'], null, select));
    expect(select).toHaveBeenCalledWith('acc-1');
  });
});
