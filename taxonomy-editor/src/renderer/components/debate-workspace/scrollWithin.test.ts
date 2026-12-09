// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1662: scrollWithin scrolls the nearest real scroller only, clamped, and never an overflow:hidden ancestor or the element itself via scrollIntoView.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { scrollWithin, scrollerOf, targetScrollTop } from './scrollWithin';

function rect(top: number, height: number): DOMRect {
  return { top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}
/** hidden (layout box) > scroller (overflow auto) > target. Geometry is stubbed: the scroller shows 0..400 of 1000, the target sits at content y. */
function layout(contentY: number, targetHeight = 100, scrollTop = 0) {
  const hidden = document.createElement('div'); hidden.style.overflow = 'hidden';
  const scroller = document.createElement('div'); scroller.className = 'debate-scroll-content'; scroller.style.overflowY = 'auto';
  const target = document.createElement('div');
  scroller.append(target); hidden.append(scroller); document.body.append(hidden);
  scroller.scrollTop = scrollTop;
  Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
  scroller.getBoundingClientRect = () => rect(50, 400);
  target.getBoundingClientRect = () => rect(50 + contentY - scroller.scrollTop, targetHeight);
  const scrollTo = vi.fn(); scroller.scrollTo = scrollTo as never;
  const hiddenScroll = vi.fn(); hidden.scrollTo = hiddenScroll as never;
  const intoView = vi.fn(); target.scrollIntoView = intoView;
  return { hidden, scroller, target, scrollTo, hiddenScroll, intoView };
}
beforeEach(() => { document.body.innerHTML = ''; });

describe('scrollWithin', () => {
  it('scrolls the nearest scroller, not the overflow:hidden box above it, and never calls scrollIntoView', () => {
    const l = layout(300);
    expect(scrollWithin(l.target, { behavior: 'auto' })).toBe(l.scroller);
    expect(l.scrollTo).toHaveBeenCalledWith({ top: 300, behavior: 'auto' });
    expect(l.hiddenScroll).not.toHaveBeenCalled();
    expect(l.intoView).not.toHaveBeenCalled();
  });
  it('clamps to the scroll range: the LAST element cannot be brought to the top, so it stops at the end (the Terms bug)', () => {
    const l = layout(900, 100);
    scrollWithin(l.target, { behavior: 'auto' });
    expect(l.scrollTo).toHaveBeenCalledWith({ top: 600, behavior: 'auto' }); // scrollHeight 1000 - clientHeight 400
    expect(l.hiddenScroll).not.toHaveBeenCalled();
  });
  it('centres and handles nearest', () => {
    const l = layout(500, 100);
    expect(targetScrollTop(l.scroller, l.target, 'center')).toBe(350);
    expect(targetScrollTop(l.scroller, l.target, 'nearest')).toBe(200); // below the view: align the bottom
    const inView = layout(100, 100, 0);
    expect(targetScrollTop(inView.scroller, inView.target, 'nearest')).toBe(0);
  });
  it('does nothing without an element or without a scroller', () => {
    expect(scrollWithin(null)).toBeNull();
    const lone = document.createElement('div'); document.body.append(lone);
    lone.scrollIntoView = vi.fn();
    expect(scrollWithin(lone)).toBeNull();
    expect(lone.scrollIntoView).not.toHaveBeenCalled();
  });
  it('skips overflow:hidden and clip boxes when looking for the scroller', () => {
    const outer = document.createElement('div'); outer.style.overflowY = 'auto';
    const clip = document.createElement('div'); clip.style.overflowY = 'hidden';
    const el = document.createElement('div'); clip.append(el); outer.append(clip); document.body.append(outer);
    expect(scrollerOf(el)).toBe(outer);
  });
  it('falls back to setting scrollTop where scrollTo is missing', () => {
    const l = layout(300);
    (l.scroller as { scrollTo?: unknown }).scrollTo = undefined;
    scrollWithin(l.target);
    expect(l.scroller.scrollTop).toBe(300);
  });
  it('scrolls instantly under reduced motion and smoothly otherwise', () => {
    const l = layout(300);
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as never;
    scrollWithin(l.target);
    window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
    scrollWithin(l.target);
    expect(l.scrollTo.mock.calls.map(c => c[0].behavior)).toEqual(['auto', 'smooth']);
  });
});
