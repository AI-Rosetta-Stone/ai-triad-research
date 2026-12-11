// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936: a camp opened by a collection gesture (double-click, Shift+Enter, the context menu, the More List button) stays on the
// list with nothing selected; every other arrival keeps the first-node auto-select (t/4640#40).

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { renderHook } from '@testing-library/react';

vi.mock('../../navigation', () => ({ expectReplace: vi.fn() }));

import { expectReplace } from '../../navigation';
import { useAutoSelectFirstNode } from './useAutoSelectFirstNode';
import { markCollectionArrival, __resetToolMemoryForTest } from '../../navigation/toolMemory';

beforeEach(() => { __resetToolMemoryForTest(); vi.mocked(expectReplace).mockClear(); });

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

  it('the skip is spent by one arrival: the next camp change (a later task) selects again', async () => {
    markCollectionArrival();
    const select = vi.fn();
    const { rerender } = renderHook(({ pov }) => useAutoSelectFirstNode(pov, ['x-1'], null, select), { initialProps: { pov: 'acc' } });
    await new Promise(r => setTimeout(r, 0));
    rerender({ pov: 'saf' });
    expect(select).toHaveBeenCalledWith('x-1');
  });

  // The capture at 17398dedd: in dev, StrictMode runs the mount effect twice back to back. Spending the mark on the first run let the second
  // run select the first node, so the camp list opened with a node selected (/taxonomy/acc?node=acc-beliefs-001).
  it('StrictMode (effect run twice on mount): the camp still opens with nothing selected', () => {
    markCollectionArrival();
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', ['acc-1', 'acc-2'], null, select), { wrapper: StrictMode });
    expect(select).not.toHaveBeenCalled();
  });

  it('StrictMode: after the arrival is spent, a later camp change selects its first node', async () => {
    markCollectionArrival();
    const select = vi.fn();
    const { rerender } = renderHook(({ pov }) => useAutoSelectFirstNode(pov, ['x-1'], null, select), { wrapper: StrictMode, initialProps: { pov: 'acc' } });
    await new Promise(r => setTimeout(r, 0));
    rerender({ pov: 'saf' });
    expect(select).toHaveBeenCalledWith('x-1');
  });

  it('a mark nothing consumed does not linger past its window', () => {
    markCollectionArrival(Date.now() - 10_000);
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', ['acc-1'], null, select));
    expect(select).toHaveBeenCalledWith('acc-1');
  });

  // Mutation pins (Quality, t/1936): the guard is `!selectedNodeId && orderedIds.length > 0`.
  it('a selected node blocks the auto-select', () => {
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', ['acc-1', 'acc-2'], 'acc-2', select));
    expect(select).not.toHaveBeenCalled();
    expect(expectReplace).not.toHaveBeenCalled();
  });

  it('an empty list never selects and never arms a replace', () => {
    const select = vi.fn();
    renderHook(() => useAutoSelectFirstNode('acc', [], null, select));
    expect(select).not.toHaveBeenCalled();
    expect(expectReplace).not.toHaveBeenCalled();
  });
});
