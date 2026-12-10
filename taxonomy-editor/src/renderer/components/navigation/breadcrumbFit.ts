// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767 (docs/ux/debate-three-views.md §7): when a pane extends the breadcrumb, which crumbs give way when the bar is too narrow.
//   1. the title crumb (the place's last own crumb) ellipsizes first, down to 12 characters;
//   2. the group crumb (the sub-crumb just before the deepest) ellipsizes next, down to 8 characters;
//   3. the view and group sub-crumbs collapse into one `…` menu;
//   4. when the title still cannot keep its 12 characters, it joins the `…` menu too (t/1791, Design's amended §7: 'Debate > … > Opening statement');
//   5. the tool crumb (first) and the deepest crumb never collapse.
// planBreadcrumb is a pure function of measured widths (px, each including its separator) so it unit-tests with injected numbers; useBreadcrumbFit
// measures the real DOM and feeds it.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export interface FitInput {
  /** Natural width of every crumb (text plus its trailing separator), in px. */
  widths: number[];
  /** How many leading crumbs are the place's own; the rest are the pane's sub-crumbs. */
  subStart: number;
  /** Room for the crumbs, in px. */
  available: number;
  minTitle: number;
  minGroup: number;
  /** Width of the `…` button with its separator. */
  moreWidth: number;
}

export interface FitPlan {
  /** Max width (px, separator included) for the title crumb, or null for its natural width. */
  titleMax: number | null;
  /** Max width (px, separator included) for the group crumb, or null. */
  groupMax: number | null;
  /** The view and group sub-crumbs are folded into the `…` menu. */
  collapsed: boolean;
  /** The title is folded into the `…` menu as well (it could not keep its minimum). Only ever present as true, with `collapsed`. */
  titleFolded?: true;
}

const FULL: FitPlan = { titleMax: null, groupMax: null, collapsed: false };
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The crumb indexes the rules name, for `n` crumbs of which `subStart` are the place's own. -1 = none. */
export function roles(n: number, subStart: number): { title: number; group: number; firstCollapsible: number; lastCollapsible: number } {
  const hasSub = subStart > 0 && subStart < n;
  const title = hasSub && subStart - 1 >= 1 ? subStart - 1 : -1;
  const firstCollapsible = hasSub && n - 2 >= subStart ? subStart : -1;
  const lastCollapsible = firstCollapsible >= 0 ? n - 2 : -1; // the deepest (n - 1) never collapses
  const group = firstCollapsible >= 0 && lastCollapsible > firstCollapsible ? lastCollapsible : -1;
  return { title, group, firstCollapsible, lastCollapsible };
}

export function planBreadcrumb({ widths, subStart, available, minTitle, minGroup, moreWidth }: FitInput): FitPlan {
  let over = sum(widths) - available;
  if (over <= 0) return FULL;
  const { title, group, firstCollapsible, lastCollapsible } = roles(widths.length, subStart);
  if (subStart <= 0 || subStart >= widths.length) return FULL; // no sub-trail: the existing crumb CSS ellipsizes

  // 1. the title, down to its minimum
  const titleRoom = title >= 0 ? Math.max(0, widths[title] - minTitle) : 0;
  if (titleRoom >= over) return { ...FULL, titleMax: widths[title] - over };
  over -= titleRoom;
  const titleMax = title >= 0 ? minTitle : null;

  // 2. the group, down to its minimum
  const groupRoom = group >= 0 ? Math.max(0, widths[group] - minGroup) : 0;
  if (groupRoom >= over) return { titleMax, groupMax: widths[group] - over, collapsed: false };

  // Only the deepest sub-crumb: nothing but the title can fold. It does when it could not keep its minimum.
  if (firstCollapsible < 0) return title >= 0 ? { titleMax: null, groupMax: null, collapsed: true, titleFolded: true } : { titleMax, groupMax: null, collapsed: false };

  // 3. view and group fold into the … menu; the title may still need to give a little more
  const folded = sum(widths.slice(firstCollapsible, lastCollapsible + 1));
  const over2 = sum(widths) - folded + moreWidth - available;
  if (title >= 0 && over2 > widths[title] - minTitle) return { titleMax: null, groupMax: null, collapsed: true, titleFolded: true }; // 4. the title cannot keep its minimum either
  const titleAfter = title >= 0 && over2 > 0 ? widths[title] - over2 : null;
  return { titleMax: titleAfter, groupMax: null, collapsed: true };
}

const CH_PER_EM = 0.55; // an average character; the real `ch` needs a font probe and the difference is a few px

/**
 * Measures the crumbs and returns the plan. Natural widths come from `scrollWidth` (the untruncated content), cached by crumb so a collapsed crumb,
 * which is not in the DOM, keeps its last width. Re-measures when the bar resizes or the crumbs change. Without layout (jsdom) widths are 0 and the plan is FULL.
 */
export function useBreadcrumbFit(navRef: RefObject<HTMLElement | null>, crumbKeys: string[], subStart: number): FitPlan {
  const [plan, setPlan] = useState<FitPlan>(FULL);
  const cache = useRef(new Map<string, number>());
  const warnedFor = useRef('');
  const slotCache = useRef(new Map<number, number>()); // last width seen at a crumb position: stands in for a folded crumb whose key just changed
  const signature = crumbKeys.join('\u0002');

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const items = Array.from(nav.querySelectorAll<HTMLElement>('li[data-crumb]'));
      for (const li of items) {
        // The current crumb's text is the li's own content (it may lead with a camp dot); the others wrap theirs in a link, button or span.
        const content = li.classList.contains('nav-locbar-current') ? li : (li.firstElementChild as HTMLElement | null);
        const sep = li.querySelector<HTMLElement>('.nav-locbar-separator');
        const sepW = sep ? sep.getBoundingClientRect().width + 8 : 0;
        const width = (content ? content.scrollWidth : li.scrollWidth) + sepW;
        cache.current.set(li.dataset.crumb!, width);
        const slot = crumbKeys.indexOf(li.dataset.crumb!);
        if (slot >= 0) slotCache.current.set(slot, width);
      }
      // A crumb folded into the `…` menu is not in the DOM. When its key changes (the scroll-spy moves Round 2 -> Round 3) it has no measurement of its own:
      // use the width last seen at its position rather than 0, which would read as 'fits' and leave the bar clipped (TL review of #6527).
      let estimated = false;
      const widths = crumbKeys.map((k, i) => {
        const own = cache.current.get(k);
        if (own !== undefined) return own;
        estimated = true;
        return slotCache.current.get(i) ?? 0;
      });
      if (estimated && widths.every(w => w > 0) && warnedFor.current !== signature) {
        warnedFor.current = signature; // once per trail, not on every resize
        getGlobalRecorder()?.record({ type: 'system.error', component: 'breadcrumbFit', level: 'warn', message: 'breadcrumb fit: a folded crumb had no measurement; used the width last seen at its position' });
      }
      const icon = nav.querySelector<HTMLElement>('.nav-locbar-tool-icon');
      const available = nav.clientWidth - (icon ? icon.getBoundingClientRect().width + 6 : 0);
      const fontPx = parseFloat(getComputedStyle(nav).fontSize) || 12.8;
      const next = available > 0 && widths.every(w => w > 0)
        ? planBreadcrumb({ widths, subStart, available, minTitle: 12 * CH_PER_EM * fontPx, minGroup: 8 * CH_PER_EM * fontPx, moreWidth: 2 * fontPx + 24 })
        : FULL;
      setPlan(prev => (prev.titleMax === next.titleMax && prev.groupMax === next.groupMax && prev.collapsed === next.collapsed && prev.titleFolded === next.titleFolded ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [navRef, signature, subStart]); // crumbKeys is covered by its signature

  return plan;
}
