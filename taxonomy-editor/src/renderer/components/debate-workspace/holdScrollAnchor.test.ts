// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157: the card nearest the top of the transcript scroller keeps its screen position across a View switch.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { holdScrollAnchor } from './holdScrollAnchor';

function rect(top: number, bottom: number): DOMRect { return { top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect; }

describe('holdScrollAnchor', () => {
  let tops: Record<string, number>;
  beforeEach(() => {
    document.body.innerHTML = '<div class="debate-scroll-content"><div class="debate-statement" data-entry-id="a"></div><div class="debate-statement" data-entry-id="b"></div></div>';
    tops = { a: -300, b: 40 }; // a is scrolled past; b is the first card still in view
    const scroller = document.querySelector('.debate-scroll-content') as HTMLElement;
    scroller.getBoundingClientRect = () => rect(0, 600);
    for (const el of document.querySelectorAll<HTMLElement>('.debate-statement')) {
      el.getBoundingClientRect = () => { const t = tops[el.getAttribute('data-entry-id')!]; return rect(t, t + (el.getAttribute('data-entry-id') === 'a' ? 100 : 200)); };
    }
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { cb(); return 1; });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('puts the scroller back so the first visible card sits where it did', () => {
    const scroller = document.querySelector('.debate-scroll-content') as HTMLElement;
    scroller.scrollTop = 500;
    holdScrollAnchor(() => { tops = { a: -300, b: 62 }; }); // the change adds a line above b: it moved 22 px down
    expect(scroller.scrollTop).toBe(522);
  });
  it('leaves the scroller alone when the anchor did not move', () => {
    const scroller = document.querySelector('.debate-scroll-content') as HTMLElement;
    scroller.scrollTop = 500;
    holdScrollAnchor(() => { /* nothing moves */ });
    expect(scroller.scrollTop).toBe(500);
  });
  it('the 1 px threshold: a drift of 0.5 px does not move the scroller, a drift of 1 px does', () => {
    const scroller = document.querySelector('.debate-scroll-content') as HTMLElement;
    scroller.scrollTop = 500;
    holdScrollAnchor(() => { tops = { a: -300, b: 40.5 }; });
    expect(scroller.scrollTop).toBe(500);
    holdScrollAnchor(() => { tops = { a: -300, b: 41.5 }; }); // 1 px further
    expect(scroller.scrollTop).toBe(501);
  });
  it('runs the change even with no scroller on the page', () => {
    document.body.innerHTML = '';
    const change = vi.fn();
    holdScrollAnchor(change);
    expect(change).toHaveBeenCalledTimes(1);
  });
});
