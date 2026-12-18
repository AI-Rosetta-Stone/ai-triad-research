// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (PI D-210 b; Design t/2558#5): the default is decided ONCE per item, when its rows have loaded; the app never switches tabs after that, even when the count later
// changes (Quality's survivor on #7828: nothing checked that).
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useDefaultToPossiblyRelated, possiblyRelatedIsDefault } from './usePossiblyRelatedDefault';

type R = { status: 'loading' | 'ready' | 'error'; crossCount: number | null };

describe('useDefaultToPossiblyRelated (t/2513)', () => {
  it('is the default only when loaded with at least one cross-camp row', () => {
    expect(possiblyRelatedIsDefault({ status: 'loading', crossCount: null })).toBe(false);
    expect(possiblyRelatedIsDefault({ status: 'error', crossCount: null })).toBe(false);
    expect(possiblyRelatedIsDefault({ status: 'ready', crossCount: 0 })).toBe(false);
    expect(possiblyRelatedIsDefault({ status: 'ready', crossCount: 1 })).toBe(true);
  });

  it('opens once when the rows arrive and there is at least one', () => {
    const open = vi.fn();
    const { rerender } = renderHook(({ r }: { r: R }) => useDefaultToPossiblyRelated('n1', r, open, () => {}), { initialProps: { r: { status: 'loading', crossCount: null } as R } });
    expect(open).not.toHaveBeenCalled();
    rerender({ r: { status: 'ready', crossCount: 2 } });
    expect(open).toHaveBeenCalledTimes(1);
    rerender({ r: { status: 'ready', crossCount: 2 } });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('never switches after the decision, even when the row count later changes from none to some', () => {
    const open = vi.fn();
    const { rerender } = renderHook(({ r }: { r: R }) => useDefaultToPossiblyRelated('n1', r, open, () => {}), { initialProps: { r: { status: 'ready', crossCount: 0 } as R } });
    expect(open).not.toHaveBeenCalled();
    rerender({ r: { status: 'ready', crossCount: 3 } });
    expect(open).not.toHaveBeenCalled();
  });

  it('decides again for the next item', () => {
    const open = vi.fn();
    const { rerender } = renderHook(({ id, r }: { id: string; r: R }) => useDefaultToPossiblyRelated(id, r, open, () => {}), { initialProps: { id: 'n1', r: { status: 'ready', crossCount: 0 } as R } });
    rerender({ id: 'n2', r: { status: 'loading', crossCount: null } });
    rerender({ id: 'n2', r: { status: 'ready', crossCount: 1 } });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('a pick by the reader before the rows load suppresses the automatic switch', () => {
    const open = vi.fn();
    const setTab = vi.fn();
    const { result, rerender } = renderHook(({ r }: { r: R }) => useDefaultToPossiblyRelated('n1', r, open, setTab), { initialProps: { r: { status: 'loading', crossCount: null } as R } });
    result.current('steelman');
    expect(setTab).toHaveBeenCalledWith('steelman');
    rerender({ r: { status: 'ready', crossCount: 4 } });
    expect(open).not.toHaveBeenCalled();
  });
});
