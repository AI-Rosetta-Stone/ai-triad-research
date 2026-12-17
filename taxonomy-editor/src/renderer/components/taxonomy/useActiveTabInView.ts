// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2506 (Design p/25#1241): the node-detail tab row scrolls sideways on a phone (its scrollbar is hidden), and a longer label such as "Knowledge Graph" can start
// partly cut off. Selecting a tab must bring it fully into view, so a user who taps the clipped one sees all of it. Only the tab row scrolls; never the page.

import { useEffect, useRef, type RefObject } from 'react';

/** The `scrollLeft` that shows the whole tab in the row, or the current one when it is already fully visible. All numbers are in the same unit (px). */
export function scrollLeftToShow(rowLeft: number, rowScrollLeft: number, rowWidth: number, tabLeft: number, tabWidth: number): number {
  const start = tabLeft - rowLeft + rowScrollLeft; // the tab's left edge in the row's scroll coordinates
  const end = start + tabWidth;
  if (start < rowScrollLeft) return Math.max(0, start);
  if (end > rowScrollLeft + rowWidth) return end - rowWidth;
  return rowScrollLeft;
}

/** A ref for the tab row: when `activeKey` changes (and on mount), its `.node-detail-tab-active` button is scrolled into view within the row. */
export function useActiveTabInView<T extends HTMLElement>(activeKey: string): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const row = ref.current;
    const tab = row?.querySelector<HTMLElement>('.node-detail-tab-active');
    if (!row || !tab) return;
    const rowRect = row.getBoundingClientRect();
    const tabRect = tab.getBoundingClientRect();
    const next = scrollLeftToShow(rowRect.left, row.scrollLeft, row.clientWidth, tabRect.left, tabRect.width);
    if (next !== row.scrollLeft) row.scrollLeft = next;
  }, [activeKey]);
  return ref;
}
