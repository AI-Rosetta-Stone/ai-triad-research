// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1827 (Quality p/57#749): termScrolledAway, visibleBox, the first/last line anchors and the re-placement events of the term card's placement hook, with stubbed
// rectangles (jsdom has no layout).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { termScrolledAway, visibleBox, useCardPlacement } from './termCardPlacement';

const box = (left: number, top: number, right: number, bottom: number): DOMRect => ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) } as DOMRect);
const ZERO = box(0, 0, 0, 0);

interface Rig { container: HTMLElement; term: HTMLElement; tip: HTMLElement }
/** `.debate-scroll-content` > term, plus a detached-from-container card; rectangles are stubbed per element. */
function rig(opts: { container?: DOMRect; lines?: DOMRect[]; tip?: DOMRect } = {}): Rig {
  const container = document.createElement('div');
  container.className = 'debate-scroll-content';
  const term = document.createElement('span');
  container.appendChild(term);
  const tip = document.createElement('div');
  document.body.append(container, tip);
  const rects = new Map<Element, DOMRect>([[container, opts.container ?? ZERO], [tip, opts.tip ?? box(0, 100, 120, 194)]]);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return rects.get(this) ?? ZERO; });
  vi.spyOn(term, 'getClientRects').mockImplementation(() => (opts.lines ?? []) as unknown as DOMRectList);
  return { container, term, tip };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

describe('termScrolledAway (spec §7: a preview closes when its term scrolls out of view)', () => {
  const VIEW = box(0, 100, 300, 500); // the scroll container's visible rows: 100..500
  const away = (line: DOMRect, container: DOMRect = VIEW) => termScrolledAway(rig({ container, lines: [line] }).term);

  it('above the container: away; below it: away', () => {
    expect(away(box(0, 20, 80, 40))).toBe(true);
    expect(away(box(0, 600, 80, 620))).toBe(true);
  });

  it('partly inside (cut at the top or at the bottom): not away', () => {
    expect(away(box(0, 90, 80, 110))).toBe(false);
    expect(away(box(0, 490, 80, 510))).toBe(false);
  });

  it('exactly at the edge (its bottom on the top edge, its top on the bottom edge): not away', () => {
    expect(away(box(0, 80, 80, 100))).toBe(false);
    expect(away(box(0, 500, 80, 520))).toBe(false);
  });

  it('a term with no layout (all zeros) is not away, even inside a container that has a height; no term is not away', () => {
    expect(termScrolledAway(rig({ container: VIEW, lines: [] }).term)).toBe(false);
    expect(termScrolledAway(null)).toBe(false);
  });

  it('without a scroll container height the window decides', () => {
    expect(away(box(0, 5000, 80, 5020), ZERO)).toBe(true);
    expect(away(box(0, -60, 80, -40), ZERO)).toBe(true);
    expect(away(box(0, 100, 80, 120), ZERO)).toBe(false);
  });
});

describe('visibleBox', () => {
  it('is the window when there is no container', () => {
    expect(visibleBox(null)).toEqual({ left: 0, right: window.innerWidth, width: window.innerWidth });
  });

  it('starts inside the container border (clientLeft) and ends at its visible width (clientWidth: no scrollbar gutter)', () => {
    const { container } = rig({ container: box(10, 0, 112, 100) });
    Object.defineProperty(container, 'clientLeft', { value: 2, configurable: true });
    Object.defineProperty(container, 'clientWidth', { value: 90, configurable: true });
    expect(visibleBox(container)).toEqual({ left: 12, right: 102, width: 90 });
  });

  it('with no layout it falls back to the rect', () => {
    const { container } = rig({ container: box(10, 0, 110, 100) });
    expect(visibleBox(container)).toEqual({ left: 10, right: 110, width: 100 });
  });
});

describe('useCardPlacement', () => {
  // the refs, deps and onMove are stable across renders, as the component's are: a fresh object per render would re-run the layout effect forever
  const place = (r: Rig, open: boolean, onMove = vi.fn()) => {
    const termRef = { current: r.term };
    const tipRef = { current: r.tip };
    const deps: unknown[] = [];
    return renderHook(({ o }) => useCardPlacement(o, termRef, tipRef, deps, onMove), { initialProps: { o: open } });
  };

  it('a term that wraps: the card\'s left is the FIRST line\'s, and flipped below it sits under the LAST line', () => {
    const r = rig({ container: box(0, 0, 400, 800), lines: [box(50, 10, 200, 30), box(10, 30, 120, 50)], tip: box(50, 0, 170, 94) }); // the card would start above the viewport: it flips below
    const { result } = place(r, true);
    expect(result.current.below).toBe(true);
    expect(result.current.left).toBe(50);
    expect(result.current.edge).toBe(50); // the second line's bottom, not the first's (30)
  });

  it('above the term the edge is measured from the first line\'s top', () => {
    const r = rig({ container: box(0, 0, 400, 800), lines: [box(50, 300, 200, 320), box(10, 320, 120, 340)], tip: box(50, 200, 170, 294) });
    const { result } = place(r, true);
    expect(result.current.below).toBe(false);
    expect(result.current.edge).toBe(window.innerHeight - 300);
  });

  it('a scroll anywhere (the inner pane, captured) or a resize while open places the card again and tells onMove; nothing happens while closed', () => {
    const lines = [box(50, 300, 200, 320)];
    const r = rig({ container: box(0, 0, 400, 800), lines, tip: box(50, 200, 170, 294) });
    const onMove = vi.fn();
    const { result, rerender } = place(r, true, onMove);
    expect(result.current.left).toBe(50);

    lines[0] = box(70, 300, 220, 320);
    act(() => { r.container.dispatchEvent(new Event('scroll')); }); // scroll does not bubble: only a capturing listener on window sees it
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(result.current.left).toBe(70);

    lines[0] = box(90, 300, 240, 320);
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(onMove).toHaveBeenCalledTimes(2);
    expect(result.current.left).toBe(90);

    rerender({ o: false });
    expect(result.current).toEqual({ dx: 0, below: false, maxWidth: null, left: 0, edge: 0 }); // closed: the old placement is dropped
    act(() => { r.container.dispatchEvent(new Event('scroll')); window.dispatchEvent(new Event('resize')); });
    expect(onMove).toHaveBeenCalledTimes(2); // no listener while closed
  });
});
