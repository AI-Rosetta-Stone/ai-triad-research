// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1765 (Quality p/19#53, group 3): sub-crumbs belong to the place that was current when the pane registered them; another place never shows them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, renderHook, cleanup } from '@testing-library/react';
import { navHistory } from './index';
import { subCrumbsFor, clearSubCrumbsExcept, useSubCrumbs, useShownSubCrumbs, __resetSubCrumbsForTests } from './subCrumbs';

const A = 'debate:a';
const B = 'debate:b';
const CRUMBS = [{ key: 'view', text: 'Report' }, { key: 'section', text: 'Conclusions' }];

function Pane() {
  useSubCrumbs(CRUMBS);
  return null;
}

beforeEach(() => {
  __resetSubCrumbsForTests();
  navHistory.push({ path: '/debate/a', placeKey: A, label: 'Debate: A' });
});
afterEach(() => { cleanup(); __resetSubCrumbsForTests(); });

describe('sub-crumbs are isolated to the place that registered them', () => {
  it('a pane registered on place A shows on A and nowhere else', () => {
    render(<Pane />);
    expect(subCrumbsFor(A).map(c => c.key)).toEqual(['view', 'section']);
    expect(subCrumbsFor(B)).toEqual([]);

    const onA = renderHook(() => useShownSubCrumbs(A, false));
    expect(onA.result.current.map(c => c.text)).toEqual(['Report', 'Conclusions']);
    onA.unmount();
  });

  it('with place B current the shown list is empty, and the crumbs are dropped', () => {
    render(<Pane />);
    const renders: unknown[][] = [];
    const { result } = renderHook(() => { const shown = useShownSubCrumbs(B, false); renders.push(shown); return shown; });
    expect(renders[0]).toEqual([]); // the first render, before the clearing effect runs: the list itself filters on placeKey
    expect(result.current).toEqual([]);
    expect(subCrumbsFor(B)).toEqual([]);
    // the host's effect clears the other place's crumbs: A's are gone too
    expect(subCrumbsFor(A)).toEqual([]);
  });

  it('clearSubCrumbsExcept(A) keeps A\'s crumbs; clearSubCrumbsExcept(B) clears them', () => {
    render(<Pane />);
    clearSubCrumbsExcept(A);
    expect(subCrumbsFor(A)).toHaveLength(2);
    clearSubCrumbsExcept(B);
    expect(subCrumbsFor(A)).toEqual([]);
  });

  it('the phone width shows none even on the owning place', () => {
    render(<Pane />);
    const { result } = renderHook(() => useShownSubCrumbs(A, true));
    expect(result.current).toEqual([]);
  });
});
