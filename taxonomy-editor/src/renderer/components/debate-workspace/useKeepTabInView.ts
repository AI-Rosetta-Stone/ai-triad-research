// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2616: a camp tab strip that scrolls (under 360px) keeps the selected tab in view.
import { useEffect } from 'react';

export function useKeepTabInView(baseId: string, selected: { camp: { id: string } } | undefined): void {
  const id = selected?.camp.id;
  useEffect(() => {
    const tab = document.getElementById(`${baseId}-tab-${id}`);
    const strip = tab?.parentElement;
    if (!tab || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const left = strip.getBoundingClientRect().left + strip.clientLeft;
    const right = left + strip.clientWidth;
    const rect = tab.getBoundingClientRect();
    if (rect.left < left) strip.scrollLeft += rect.left - left;
    else if (rect.right > right) strip.scrollLeft += rect.right - right;
  }, [baseId, id]);
}
