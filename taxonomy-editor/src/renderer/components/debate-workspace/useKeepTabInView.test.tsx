// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useKeepTabInView } from './useKeepTabInView';

afterEach(() => { document.body.innerHTML = ''; });

describe('useKeepTabInView', () => {
  it.each([
    [80, 120, 20],
    [-20, 20, -20],
    [20, 80, 0],
  ])('moves only the tab strip by the nearest amount', (left, right, delta) => {
    const outer = document.createElement('div');
    const strip = document.createElement('div');
    const tab = document.createElement('button');
    tab.id = 'camp-tab-one';
    strip.append(tab); outer.append(strip); document.body.append(outer);
    Object.defineProperties(strip, { clientWidth: { value: 100 }, scrollWidth: { value: 200 } });
    strip.scrollLeft = 50;
    strip.getBoundingClientRect = () => ({ left: 0 }) as DOMRect;
    tab.getBoundingClientRect = () => ({ left, right }) as DOMRect;
    tab.scrollIntoView = vi.fn();
    outer.scrollLeft = 10;

    renderHook(() => useKeepTabInView('camp', { camp: { id: 'one' } }));

    expect(strip.scrollLeft).toBe(50 + delta);
    expect(outer.scrollLeft).toBe(10);
    expect(tab.scrollIntoView).not.toHaveBeenCalled();
  });

  it('does nothing when the strip does not overflow or the tab is absent', () => {
    const strip = document.createElement('div');
    const tab = document.createElement('button');
    tab.id = 'camp-tab-one';
    strip.append(tab); document.body.append(strip);
    Object.defineProperties(strip, { clientWidth: { value: 100 }, scrollWidth: { value: 100 } });
    strip.scrollLeft = 10;

    const { rerender } = renderHook(({ id }) => useKeepTabInView('camp', { camp: { id } }), { initialProps: { id: 'one' } });
    expect(strip.scrollLeft).toBe(10);
    rerender({ id: 'missing' });
    expect(strip.scrollLeft).toBe(10);
  });
});
