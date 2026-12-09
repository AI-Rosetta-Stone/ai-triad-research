// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1741 (Design docs/ux/oped-submit-to-community.md §5): a library with no column sort set lists its newest items first, by the page's own date column
// (My op-eds created, Community op-eds updated, chats last activity, debates and inquiries the date they show). A page that keeps a saved custom
// order returns no key for that tab, so its order stands. A column sort the reader picks wins; clearing it comes back here.
import type { LibraryColumn, LibraryVariant } from './LibraryListPage.types';

export function newestFirst<R>(
  rows: readonly R[],
  columns: ReadonlyArray<LibraryColumn<never, never>>,
  defaultSortKey: ((variant: LibraryVariant) => string | undefined) | undefined,
  variant: LibraryVariant,
): R[] {
  const key = defaultSortKey?.(variant);
  const col = key === undefined ? undefined : columns.find((c) => c.key === key);
  const compare = col?.compare as ((a: R, b: R, v: LibraryVariant) => number) | undefined;
  if (!compare) return [...rows];
  return [...rows].sort((a, b) => compare(b, a, variant)); // Array.prototype.sort is stable: equal dates keep their order
}
