// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1764 (Design): below about 1100px of CONTENT width the library tables swap the three hover buttons (open-in-window, Export, Submit to
// Community / Copy) for the same ... row menu the phone list uses, always visible. #6520 sized the actions column to those buttons, which
// at 900px left the op-ed title about 14 characters wide and cut the last button off the right edge.

import { useEffect, useState, type RefObject } from 'react';

/** The pane's content width below which the row actions collapse into the ... menu. */
export const COMPACT_ACTIONS_BELOW_PX = 1100;

/** The actions column when collapsed: just the menu button (44px touch target). */
export const COMPACT_ACTIONS_COL_WIDTH = 'minmax(44px, max-content)';

/** The last grid column: the menu button's when collapsed, else the page's full-width actions column (#6520). */
export const actionsColumnWidth = (compact: boolean, fullWidth: string): string => (compact ? COMPACT_ACTIONS_COL_WIDTH : fullWidth);

/** A class list with the table's `--compact` modifier added when the actions are collapsed (it drops the 820px minimum and the clipping wrapper). */
export const compactClass = (base: string, compact: boolean): string => (compact ? `${base} ${base}--compact` : base);

/** True when a measured content width calls for the collapsed menu. 0 or less means 'not measured' (no layout, e.g. jsdom): keep the buttons. */
export function isCompactActionsWidth(contentWidth: number): boolean {
  return contentWidth > 0 && contentWidth < COMPACT_ACTIONS_BELOW_PX;
}

/** Tracks the width of the page's own pane (the root's parent: the shell's content area, not the window, which also holds the 64px rail). */
export function useCompactActions(rootRef: RefObject<HTMLElement | null>): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    const pane = root?.parentElement ?? root;
    if (!pane) return undefined;
    const measure = () => setCompact(isCompactActionsWidth(pane.clientWidth));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [rootRef]);
  return compact;
}
