// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2432 (State move 6): the admin-only view of each site-state store's phase and counters, so "zero mismatches for the period" is read from the site and not found
// in logs. COUNTS AND PHASES ONLY (Platform Architect t/2432#3 item 3): the store's name, its phase and numbers; never a store's content, an entry, or a blob name.
// The counters are PER PROCESS and reset at a restart (t/2432#3 item 1), so the view says which replica answered and since when it has been counting; a zero here is
// not "zero for seven days" unless `countingSince` is that old and the replica is the only one. Pure: nothing here reads the environment or the clock.

import type { StoreCounters } from './storage/siteStateStore.js';

export interface StateStoresView {
  /** The replica that answered (its name only). */
  readonly replica: string;
  /** When THIS process began counting (ISO): the counters below start from zero at that moment. */
  readonly countingSince: string;
  readonly stores: ReadonlyArray<{
    readonly name: string; readonly phase: number; readonly noFallback: boolean;
    readonly writes: number; readonly compares: number; readonly dualWrites: number;
    readonly mismatches: number; readonly repairs: number; readonly fallbacks: number;
    readonly blobErrors: number; readonly conflicts: number; readonly fileWriteErrors: number;
  }>;
}

/** What the view needs from the site-state module (a structural slice, so a test can pass a plain object). */
export interface StateCountersSource { counters(): StoreCounters[] }

/** Build the view. An absent source (the module is not wired on this site) gives no stores, never an error. Copies named numbers only, so nothing else on a counters object can leak. */
export function buildStateStoresView(source: StateCountersSource | undefined, replica: string, countingSince: string): StateStoresView {
  const stores = (source?.counters() ?? []).map((c) => ({
    name: c.store, phase: c.phase, noFallback: c.noFallback,
    writes: c.writes, compares: c.compares, dualWrites: c.dualWrites,
    mismatches: c.mismatches, repairs: c.repairs, fallbacks: c.fallbacks,
    blobErrors: c.blobErrors, conflicts: c.conflicts, fileWriteErrors: c.fileWriteErrors,
  }));
  return { replica, countingSince, stores };
}
