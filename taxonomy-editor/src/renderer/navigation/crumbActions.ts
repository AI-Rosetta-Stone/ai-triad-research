// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1852: every crumb is clickable. A place's own crumb with no destination (the tool crumb of a collection, "Taxonomy",
// a claim or node label, the op-ed camp) scrolls the place's main pane back to the top: in-page, so it pushes no history.
// The debate item's title crumb is DebateWorkspace's (t/1853: it goes to the debate's default view), so it is left alone.

import type { Crumb, PlaceInfo } from './types';

const PANE_SELECTOR = '.tab-content';

/** Scrolls the main pane, and any scroller inside it that has been scrolled down, back to the top. */
export function scrollPaneToTop(root: ParentNode = document): void {
  const pane = root.querySelector(PANE_SELECTOR);
  if (!pane) return;
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth';
  for (const el of [pane, ...Array.from(pane.querySelectorAll<HTMLElement>('*'))]) {
    if (!(el instanceof HTMLElement) || !(el.scrollTop > 0)) continue;
    if (typeof el.scrollTo === 'function') el.scrollTo({ top: 0, behavior });
    else el.scrollTop = 0;
  }
}

/** The crumbs with `onSelect: scrollTop` added to every one that has no action of its own. */
export function withTopActions(crumbs: Crumb[], place: Pick<PlaceInfo, 'tool' | 'placeKey'>, scrollTop: () => void): Crumb[] {
  const debateItem = place.tool === 'debate' && place.placeKey !== 'debate:none';
  return crumbs.map(c => (c.href || c.onSelect || (debateItem && c === crumbs[crumbs.length - 1]) ? c : { ...c, onSelect: scrollTop }));
}

/** t/1852: the debate item's title crumb (a place's last own crumb) gets the pane's published `titleSelect` as its action, unless it already has one. */
export function withTitleSelect(crumbs: Crumb[], titleSelect: (() => void) | undefined): Crumb[] {
  if (!titleSelect || crumbs.length === 0) return crumbs;
  const last = crumbs[crumbs.length - 1];
  if (last.href || last.onSelect) return crumbs;
  return [...crumbs.slice(0, -1), { ...last, onSelect: titleSelect }];
}
