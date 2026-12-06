// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1183 (usability proposal F1 d3): which of a Library list's declared columns are shown. A column is dropped when
//   - it is `advancedOnly` and the reader is in Simple view, or
//   - it declares `visibleWhen` and that returns false for the visible rows (t/1306), or
//   - it declares `hideIfConstant` and every visible row gives the same value (or none), so it tells the reader nothing.
// Pure, so the page and its tests share one rule.

import type { LibraryColumn, LibraryVariant } from './LibraryListPage.types';

export type LibraryViewMode = 'simple' | 'advanced';

/** Empty and a bare dash are the same "no value" for the constant test. */
function normalise(v: string | null | undefined): string {
  const t = (v ?? '').trim();
  return t === '—' || t === '-' ? '' : t;
}

export function visibleLibraryColumns<TMy, TCommunity>(
  columns: LibraryColumn<TMy, TCommunity>[],
  rows: (TMy | TCommunity)[],
  variant: LibraryVariant,
  viewMode: LibraryViewMode,
): LibraryColumn<TMy, TCommunity>[] {
  return columns.filter((col) => {
    if (col.advancedOnly && viewMode === 'simple') return false;
    if (col.visibleWhen && !col.visibleWhen(rows, variant)) return false;
    if (col.hideIfConstant && rows.length > 0) {
      const distinct = new Set(rows.map((r) => normalise(col.hideIfConstant!(r, variant))));
      if (distinct.size <= 1) return false;
    }
    return true;
  });
}
