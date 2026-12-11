// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { WebHistory } from './navHistory';
import { MemoryHistory } from './navHistory';
import type { NavHistory } from './types';
import { expectReplace, replaceView, pushView as pushViewOn, onNavAnchor } from './subscriber';
import { recordPlace } from './toolMemory';

// Singleton history instance — Web or Electron
export const navHistory: NavHistory = import.meta.env.VITE_TARGET === 'web'
  ? new WebHistory()
  : new MemoryHistory();

// t/1936: every place the history reaches (push, replace, Back, Forward) becomes its tool's last state (navigation/toolMemory.ts).
{
  const here = navHistory.current();
  if (here) recordPlace(here);
  navHistory.subscribe(entry => recordPlace(entry));
}

/** Record a view change (camp tab, filter) on the current entry — no Back step. See replaceView. */
export function replaceCurrentView(path: string, placeKey?: string): void {
  replaceView(navHistory, path, placeKey);
}

/** t/1767: record a view change that earns a Back step (a debate's Report / Brief / Transcript). Same entry shape as replaceCurrentView; see subscriber.pushView. */
export function pushView(path: string, placeKey?: string): void {
  pushViewOn(navHistory, path, placeKey);
}

/** Mark the next arrival at `placeKey` as automatic (auto-open, auto-select): it replaces, no Back step. */
export { expectReplace };

export type { NavHistory, HistoryEntry, PlaceInfo } from './types';

/** t/1338: add a Back step inside the current place (e.g. a claim card in a How view). See NavHistory.pushAnchor. */
export function pushCurrentAnchor(placeKey: string, anchor: string): void {
  navHistory.pushAnchor({ placeKey, anchor });
}

/** t/1338: called when Back/Forward lands on another entry of the same place; `anchor` is null when the entry has none. */
export { onNavAnchor };
