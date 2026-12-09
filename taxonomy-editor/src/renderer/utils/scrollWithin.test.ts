// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1662: scrollWithin scrolls the nearest real scroller only, clamped, and never an overflow:hidden ancestor or the element itself via scrollIntoView.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scrollWithin, scrollerOf, scrollersOf, targetScrollTop } from './scrollWithin';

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
    Object.defineProperty(outer, 'scrollHeight', { value: 900, configurable: true }); Object.defineProperty(outer, 'clientHeight', { value: 300, configurable: true });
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

describe('nested scrollers (t/1663)', () => {
  /** pane (overflow auto, shows 0..400 of 2000) > box (overflow auto, max-height, shows 0..100 of 500) > target. */
  function nested(targetInBox: number, boxInPane: number) {
    const pane = document.createElement('div'); pane.className = 'debate-scroll-content'; pane.style.overflowY = 'auto';
    const box = document.createElement('div'); box.style.overflowY = 'auto';
    const target = document.createElement('div');
    box.append(target); pane.append(box); document.body.append(pane);
    Object.defineProperty(pane, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(pane, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(box, 'clientHeight', { value: 100, configurable: true });
    Object.defineProperty(box, 'scrollHeight', { value: 500, configurable: true });
    pane.getBoundingClientRect = () => rect(0, 400);
    box.getBoundingClientRect = () => rect(boxInPane - pane.scrollTop, 100);
    target.getBoundingClientRect = () => rect(boxInPane - pane.scrollTop + targetInBox - box.scrollTop, 20);
    const paneTo = vi.fn(); pane.scrollTo = paneTo as never;
    const boxTo = vi.fn(); box.scrollTo = boxTo as never;
    return { pane, box, target, paneTo, boxTo };
  }
  it('lists every real scroller, innermost first', () => {
    const n = nested(300, 900);
    expect(scrollersOf(n.target)).toEqual([n.box, n.pane]);
    expect(scrollerOf(n.target)).toBe(n.box);
  });
  it('scrolls the inner box to the target AND the pane to the box, so the target is visible in the pane', () => {
    const n = nested(300, 900);
    expect(scrollWithin(n.target, { behavior: 'auto' })).toBe(n.box);
    expect(n.boxTo).toHaveBeenCalledWith({ top: 300, behavior: 'auto' });
    expect(n.paneTo).toHaveBeenCalledWith({ top: 900 + 100 - 400, behavior: 'auto' }); // the box is below the pane view: align its bottom edge
  });
  it('leaves the pane where it is when the box is already in view', () => {
    const n = nested(300, 100);
    n.pane.scrollTop = 0;
    scrollWithin(n.target, { behavior: 'auto' });
    expect(n.boxTo).toHaveBeenCalledWith({ top: 300, behavior: 'auto' });
    expect(n.paneTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
  it('treats a NaN scrollTop as 0 instead of producing a NaN target', () => {
    const l = layout(300);
    l.target.getBoundingClientRect = () => rect(350, 100);
    Object.defineProperty(l.scroller, 'scrollTop', { value: NaN, configurable: true });
    expect(targetScrollTop(l.scroller, l.target, 'start')).toBe(300); // rect top 350 - the scroller's top 50 + 0
  });
});

describe('the layout boxes clip, not hide (t/1662)', () => {
  // jsdom does not apply the stylesheet, so pin the source: an overflow:hidden box can still be scrolled by code (scrollIntoView), which shifted the whole workspace.
  const css = readFileSync(resolve(__dirname, '../components/debate-workspace/DebateWorkspace.css'), 'utf8');
  const rule = (selector: string) => new RegExp(String.raw`(?:^|\n)${selector.replace('.', String.raw`\.`)}\s*\{([^}]*)\}`).exec(css)?.[1] ?? '';
  it.each(['.debate-workspace-row', '.debate-workspace'])('%s ends its overflow with clip', (sel) => {
    const decls = [...rule(sel).matchAll(/overflow:\s*([a-z]+)/g)].map(m => m[1]);
    expect(decls.length).toBeGreaterThan(0);
    expect(decls[decls.length - 1]).toBe('clip');
  });
});

describe('which boxes count as scrollers (t/1667)', () => {
  const dims = (el: HTMLElement, scrollHeight: number, clientHeight: number) => {
    Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  };
  it('overflow-y: scroll is a scroller, like auto', () => {
    const box = document.createElement('div'); box.style.overflowY = 'scroll'; dims(box, 800, 200);
    const el = document.createElement('div'); box.append(el); document.body.append(box);
    expect(scrollerOf(el)).toBe(box);
  });
  it('a wrapper with nothing to scroll (scrollHeight <= clientHeight) is skipped: the pane above it is the first scroller and gets the real block', () => {
    const pane = document.createElement('div'); pane.className = 'debate-scroll-content'; dims(pane, 2000, 400);
    const wrap = document.createElement('div'); wrap.style.overflowY = 'auto'; dims(wrap, 100, 100);
    const target = document.createElement('div'); wrap.append(target); pane.append(wrap); document.body.append(pane);
    pane.getBoundingClientRect = () => rect(0, 400);
    target.getBoundingClientRect = () => rect(700, 20);
    const paneTo = vi.fn(); pane.scrollTo = paneTo as never;
    const wrapTo = vi.fn(); wrap.scrollTo = wrapTo as never;
    expect(scrollersOf(target)).toEqual([pane]);
    expect(scrollWithin(target, { block: 'start', behavior: 'auto' })).toBe(pane);
    expect(paneTo).toHaveBeenCalledWith({ top: 700, behavior: 'auto' }); // 'start', not the 'nearest' an outer scroller would get
    expect(wrapTo).not.toHaveBeenCalled();
  });
  it('a visible-overflow box with a taller child is not a scroller: overflow-y must be auto or scroll', () => {
    const pane = document.createElement('div'); pane.className = 'debate-scroll-content'; dims(pane, 2000, 400);
    const visible = document.createElement('div'); visible.style.overflowY = 'visible'; dims(visible, 900, 100); // content spills out, but the box does not scroll
    const target = document.createElement('div'); visible.append(target); pane.append(visible); document.body.append(pane);
    expect(scrollersOf(target)).toEqual([pane]);
    expect(scrollerOf(target)).toBe(pane);
  });
  it('adds the current scrollTop of the scroller to the offset of the element', () => {
    const l = layout(500, 100, 0);
    l.scroller.scrollTop = 200;
    l.target.getBoundingClientRect = () => rect(50 + 500 - 200, 100); // the same content spot, seen after scrolling 200
    expect(targetScrollTop(l.scroller, l.target, 'start')).toBe(500);
  });
});
