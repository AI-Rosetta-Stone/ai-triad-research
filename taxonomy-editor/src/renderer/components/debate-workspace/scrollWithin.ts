// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1662: scroll an element into view by scrolling ONE container, never the page. `element.scrollIntoView` also scrolls every scrollable
// ancestor, and an overflow:hidden box is still scrollable by code: for the last element in the transcript (the Terms section) the transcript
// scroller cannot bring it to the top, so the browser scrolled the workspace layout itself and left a blank band. This helper sets the
// scrollTop of the nearest real scroller (overflow auto or scroll; the debate pane is `.debate-scroll-content`), clamped to its range, and
// does nothing when there is none.

export type ScrollBlock = 'start' | 'center' | 'nearest';

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The nearest ancestor a user can scroll (overflow-y auto or scroll). `overflow: hidden` and `clip` boxes are skipped on purpose. */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === 'auto' || y === 'scroll' || p.classList.contains('debate-scroll-content')) return p;
  }
  return null;
}

/** Where scrollTop should be so that `el` sits at `block` inside `container`, clamped to [0, scrollHeight - clientHeight]. */
export function targetScrollTop(container: HTMLElement, el: Element, block: ScrollBlock): number {
  const c = container.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const top = r.top - c.top + container.scrollTop; // the element's offset inside the scrolled content
  const view = container.clientHeight;
  let want = top;
  if (block === 'center') want = top - (view - r.height) / 2;
  if (block === 'nearest') {
    const above = r.top < c.top;
    const below = r.bottom > c.bottom;
    want = above ? top : below ? top + r.height - view : container.scrollTop;
  }
  return Math.max(0, Math.min(want, Math.max(0, container.scrollHeight - view)));
}

/** Scroll `el` into view inside its own scroller. Returns the container that scrolled (null when there is none). */
export function scrollWithin(el: Element | null | undefined, opts: { block?: ScrollBlock; behavior?: ScrollBehavior } = {}): HTMLElement | null {
  if (!el) return null;
  const container = scrollerOf(el);
  if (!container) return null;
  const top = targetScrollTop(container, el, opts.block ?? 'start');
  const behavior = opts.behavior ?? (prefersReducedMotion() ? 'auto' : 'smooth');
  if (typeof container.scrollTo === 'function') container.scrollTo({ top, behavior });
  else container.scrollTop = top;
  return container;
}
