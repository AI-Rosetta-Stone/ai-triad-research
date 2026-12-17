// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2334: the statements where the camps state each dispute (`D1` -> entry ids), from the dispute cards' positions. A crux reads its dispute's statements from here.

import { createContext } from 'react';
import type { SynthesisView } from '@lib/debate/synthesisView';

export const NO_DISPUTE_ENTRIES: ReadonlyMap<string, readonly string[]> = new Map();
export const DisputeEntriesContext = createContext<ReadonlyMap<string, readonly string[]>>(NO_DISPUTE_ENTRIES);

/** `D#` -> the distinct ids of the statements that state it, in position order. A dispute with no linked statement is left out. */
export function disputeEntryIds(disputes: SynthesisView['disputes']): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, readonly string[]>();
  for (const d of disputes) {
    const ids = [...new Set(d.positions.map(p => p.sourceEntryId).filter((id): id is string => !!id))];
    if (ids.length > 0) out.set(d.n, ids);
  }
  return out;
}
