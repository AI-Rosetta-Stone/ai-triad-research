// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (PI D-210 (b); Design t/2558#5): "Possibly related" is the first WHAT tab and the DEFAULT only when the item has at least one cross-camp row. The default is decided
// ONCE per item, when its rows have loaded: before that the existing default tab shows (no flash, nothing skipped), and after it the app never switches tabs, including when the
// count later changes. A reader's own tab choice always wins. (A deep link to the tab is a reader's choice: it goes through `pick`.)

import { useCallback, useEffect, useRef } from 'react';
import type { PossiblyRelated } from './usePossiblyRelated';

/** The tab the item should open on given the loaded rows; null while loading or when the list has no cross-camp row (the caller keeps its own default then). */
export function possiblyRelatedIsDefault(related: Pick<PossiblyRelated, 'status' | 'crossCount'>): boolean {
  return related.status === 'ready' && (related.crossCount ?? 0) > 0;
}

/** Returns `pick`, the setter the reader's own tab choices go through. Calls `open()` once per item when the rows say this tab is the default and the reader has not chosen. */
export function useDefaultToPossiblyRelated<T extends string>(nodeId: string, related: Pick<PossiblyRelated, 'status' | 'crossCount'>, open: () => void, setTab: (tab: T) => void): (tab: T) => void {
  const picked = useRef(false);
  const decidedFor = useRef<string | null>(null);
  useEffect(() => { picked.current = false; decidedFor.current = null; }, [nodeId]);
  const isDefault = possiblyRelatedIsDefault(related);
  const ready = related.status === 'ready';
  useEffect(() => {
    if (!ready || decidedFor.current === nodeId) return;
    decidedFor.current = nodeId; // decided once, whichever way
    if (isDefault && !picked.current) open();
  }, [ready, isDefault, nodeId, open]);
  return useCallback((tab: T) => { picked.current = true; setTab(tab); }, [setTab]);
}
