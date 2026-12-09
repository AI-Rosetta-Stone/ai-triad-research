// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1662: scroll an element into view by scrolling ONE container, never the page. `element.scrollIntoView` also scrolls every scrollable
// ancestor, and an overflow:hidden box is still scrollable by code: for the last element in the transcript (the Terms section) the transcript
// scroller cannot bring it to the top, so the browser scrolled the workspace layout itself and left a blank band. This helper sets the
// scrollTop of each real scroller above it (overflow auto or scroll; the debate pane is `.debate-scroll-content`), clamped to its range, and
// does nothing when there is none.

export type ScrollBlock = 'start' | 'center' | 'nearest';

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** A box a user can scroll now: overflow-y auto or scroll AND content taller than the box. An auto wrapper with nothing to scroll is skipped (t/1667),
 *  or it would be the first scroller and the pane above it would only get 'nearest'. */
function isScroller(p: Element): boolean {
  const y = getComputedStyle(p).overflowY;
  const scrollable = y === 'auto' || y === 'scroll' || p.classList.contains('debate-scroll-content');
  return scrollable && p.scrollHeight > p.clientHeight;
}

/** The nearest ancestor a user can scroll (overflow-y auto or scroll, with something to scroll). `overflow: hidden` and `clip` boxes are skipped on purpose. */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) if (isScroller(p)) return p;
  return null;
}

/** Every real scroller above `el`, innermost first (t/1663: a target in a max-height box inside the pane needs both to scroll). */
export function scrollersOf(el: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (let p = el.parentElement; p; p = p.parentElement) if (isScroller(p)) out.push(p);
  return out;
}

/** Where scrollTop should be so that `el` sits at `block` inside `container`, clamped to [0, scrollHeight - clientHeight]. */
export function targetScrollTop(container: HTMLElement, el: Element, block: ScrollBlock): number {
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const current = Number.isFinite(container.scrollTop) ? container.scrollTop : 0; // a detached or stubbed node can report NaN
  const top = r.top - c.top + current; // the element's offset inside the scrolled content
  const view = container.clientHeight;
  let want = top;
  if (block === 'center') want = top - (view - r.height) / 2;
  if (block === 'nearest') {
    const above = r.top < c.top;
    const below = r.bottom > c.bottom;
    want = above ? top : below ? top + r.height - view : current;
  }
  return Math.max(0, Math.min(want, Math.max(0, container.scrollHeight - view)));
}

/** Scroll `el` into view inside its own scroller, then bring each outer scroller's box into view too (nearest), so a target inside a nested
 *  scrollable box is visible in the pane as well. The outer scrolls use the inner box, not `el`, because a smooth inner scroll has not moved `el` yet.
 *  Returns the innermost container that scrolled (null when there is none). */
export function scrollWithin(el: Element | null | undefined, opts: { block?: ScrollBlock; behavior?: ScrollBehavior } = {}): HTMLElement | null {
  if (!el) return null;
  const scrollers = scrollersOf(el);
  if (scrollers.length === 0) return null;
  const behavior = opts.behavior ?? (prefersReducedMotion() ? 'auto' : 'smooth');
  let target: Element = el;
  scrollers.forEach((container, i) => {
    const top = targetScrollTop(container, target, i === 0 ? (opts.block ?? 'start') : 'nearest');
    if (typeof container.scrollTo === 'function') container.scrollTo({ top, behavior });
    else container.scrollTop = top;
    target = container;
  });
  return scrollers[0];
}
