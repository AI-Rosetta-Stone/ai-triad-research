// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531, t/1724, t/1695, t/1827: where a defined-term card sits. The card is drawn in a portal on document.body (docs/ux/debate-term-marks-everywhere.md §7),
// so no overflow:hidden ancestor of the term (a tile, a clamped claim) can clip it. It is `position: fixed`, anchored to the term's first line box (above it,
// flipped below when it would run off the top or a sticky bar covers it), shifted horizontally to stay inside the VISIBLE area of the term's scroll container
// (or the window) with an 8 px margin. Re-placed on scroll and resize while open.

import { useEffect, useLayoutEffect, useState } from 'react';

/** The card's bounds: the term's scroll container when it has one (DebateWorkspace's `.debate-scroll-content` clips horizontally and starts right of the rail),
 *  else the window. A card clamped to the window at 390 was still cut by the container (t/1531, Design blocker 1). */
const SCROLL_CONTAINER = '.debate-scroll-content';
const CARD_MAX_WIDTH = 320;
const CARD_MARGIN = 8;
export const BELOW_CLASS = 'glossary-term-tooltip--below';

export interface Placement {
  dx: number;
  below: boolean;
  maxWidth: number | null;
  /** Fixed coordinates of the anchor: the card's left edge, and its bottom edge (above the term) or top edge (below it). */
  left: number;
  edge: number;
}
const NO_PLACEMENT: Placement = { dx: 0, below: false, maxWidth: null, left: 0, edge: 0 };

/** t/1724: true when something that is not the card (the sticky debate header or the outline bar) sits over the card's top edge, so the card flips below its term.
 *  Window-top is not enough: at 390 the visible pane starts under those bars. No layout (jsdom), or a point off the window (elementFromPoint answers null): false, and the window-top rule decides. */
function topIsCovered(tip: HTMLElement, r: DOMRect): boolean {
  if (typeof document.elementFromPoint !== 'function') return false;
  const y = r.top + 2;
  const x = Math.min(Math.max(r.left + CARD_MARGIN, 0), window.innerWidth - 1);
  const el = document.elementFromPoint(x, y);
  return el !== null && !tip.contains(el);
}

/** The part of the scroll container a card can occupy: inside its border and without the scrollbar gutter (clientWidth), so the 8 px margin is
 *  kept from the VISIBLE edge (t/1695, DebateWorkspace's 390 measurement: rect right 382, visible right 374). No layout (jsdom) falls back to the rect. */
export function visibleBox(el: Element | null | undefined): { left: number; right: number; width: number } {
  if (!el) return { left: 0, right: window.innerWidth, width: window.innerWidth };
  const r = el.getBoundingClientRect();
  const left = r.left + (el.clientLeft || 0);
  const width = el.clientWidth || r.width;
  return { left, right: left + width, width };
}

/** The term's first line box (a term that wraps has several): the card sits above its top and, flipped, below its last line. */
function anchorOf(term: HTMLElement): { left: number; top: number; bottom: number } {
  const lines = term.getClientRects();
  const first = lines.length > 0 ? lines[0] : term.getBoundingClientRect();
  const last = lines.length > 0 ? lines[lines.length - 1] : first;
  return { left: first.left, top: first.top, bottom: last.bottom };
}

/** Bumps whenever the page scrolls (any scroller) or the window resizes while `open`, so the card is placed again; `onMove` sees each event first. */
function useRepositionTick(open: boolean, onMove: () => void): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    const handler = () => { onMove(); setTick((n) => n + 1); };
    window.addEventListener('scroll', handler, true);
    window.addEventListener('resize', handler);
    return () => { window.removeEventListener('scroll', handler, true); window.removeEventListener('resize', handler); };
  }, [open, onMove]);
  return tick;
}

/** True when the term has been scrolled out of the visible area (window or its scroll container): a preview then closes (spec §7). */
export function termScrolledAway(term: HTMLElement | null): boolean {
  if (!term) return false;
  const a = anchorOf(term);
  if (a.top === 0 && a.bottom === 0) return false; // no layout (jsdom): nothing to judge
  const box = term.closest(SCROLL_CONTAINER)?.getBoundingClientRect();
  const top = box && box.height > 0 ? box.top : 0;
  const bottom = box && box.height > 0 ? box.bottom : window.innerHeight;
  return a.bottom < top || a.top > bottom;
}

export function useCardPlacement(open: boolean, termRef: React.RefObject<HTMLElement | null>, tipRef: React.RefObject<HTMLElement | null>, deps: unknown[], onMove: () => void): Placement {
  const [place, setPlace] = useState<Placement>(NO_PLACEMENT);
  const tick = useRepositionTick(open, onMove);
  useLayoutEffect(() => {
    if (!open) { setPlace(NO_PLACEMENT); return; }
    const tip = tipRef.current;
    const term = termRef.current;
    if (!tip || !term) return;
    const anchor = anchorOf(term);
    // t/1724: measure where the card sits ABOVE the term, whichever side it is on now (React owns the class and the position, so they are put back before paint).
    const hadBelow = tip.classList.contains(BELOW_CLASS);
    tip.classList.remove(BELOW_CLASS);
    const previous = { left: tip.style.left, top: tip.style.top, bottom: tip.style.bottom, transform: tip.style.transform };
    // The tip stays mounted from a hover preview to a pin, so it still carries the shift computed last time: measure it unshifted, or the shift resets to 0 and the card pokes past the edge again.
    tip.style.transform = 'none';
    tip.style.left = `${anchor.left}px`;
    tip.style.top = 'auto';
    tip.style.bottom = `${window.innerHeight - anchor.top}px`;
    const r = tip.getBoundingClientRect();
    const covered = topIsCovered(tip, r);
    tip.style.transform = previous.transform;
    tip.style.left = previous.left; tip.style.top = previous.top; tip.style.bottom = previous.bottom;
    if (hadBelow) tip.classList.add(BELOW_CLASS);
    const box = visibleBox(term.closest(SCROLL_CONTAINER));
    // The card is min(320, container width - 16) wide (the CSS reads --debate-term-max); measured against that width, not the one before it applies.
    const width = Math.min(CARD_MAX_WIDTH, box.width - 2 * CARD_MARGIN);
    let dx = 0;
    if (r.left + width > box.right - CARD_MARGIN) dx = box.right - CARD_MARGIN - (r.left + width);
    if (r.left + dx < box.left + CARD_MARGIN) dx = box.left + CARD_MARGIN - r.left;
    const below = r.top < CARD_MARGIN || covered;
    setPlace({ dx, below, maxWidth: width, left: anchor.left, edge: below ? anchor.bottom : window.innerHeight - anchor.top });
  }, [open, tipRef, termRef, tick, ...deps]);
  return place;
}
