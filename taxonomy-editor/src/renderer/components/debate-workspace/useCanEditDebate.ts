// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1231: write controls (per-entry Delete, Explore This) show only where the session may be written. The permission
// source is the debate store's `communityReadOnly`, the flag the session layer sets for every community load (and defaults
// to true for a load of unknown provenance) and that already withholds the composer and the continue controls. A debate
// the user owns is a personal session, so it stays false; an anonymous reader and a signed-in non-owner both open a
// community debate and so get true. The server stays the real gate (it refuses the write); this only stops offering it.

import { useDebateStore } from '../../hooks/useDebateStore';

export function useCanEditDebate(): boolean {
  return !useDebateStore(s => s.communityReadOnly);
}

/** The per-entry Delete controls show when they are given an index pair; a read-only session is given none. */
export function useEditScope(entryIndex?: number, totalEntries?: number): { canEdit: boolean; deleteIndex?: number; deleteTotal?: number } {
  const canEdit = useCanEditDebate();
  return canEdit ? { canEdit, deleteIndex: entryIndex, deleteTotal: totalEntries } : { canEdit };
}
