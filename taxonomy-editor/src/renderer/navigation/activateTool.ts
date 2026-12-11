// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md section 4): the ONE way a tool is activated, used by the rail, the bottom nav and the
// More menu. 'last' goes to the tool's last state (its collection when it has none); 'collection' goes to the collection.
// A double-click is "last" then "collection" and counts as ONE history entry: the first click navigates at once (clicks stay
// instant) and the double-click replaces the entry that click made.

import type { NavHistory } from './types';
import { navHistory as appHistory, expectReplace } from './index';
import { goToPath } from './restore';
import { placeOf, type AppState } from './placeOf';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useChatStore } from '../hooks/useChatStore';
import { useOpEdStore } from '../hooks/useOpEdStore';
import { useInquiryStore } from '../hooks/useInquiryStore';
import type { TabId } from '../types/taxonomy';
import {
  type ToolId, getToolState, keepScroll, toolOfPlaceKey, isCollectionKey, collectionKeyOf, markMemoryReturn, clearMemoryReturn,
} from './toolMemory';
import { capturePaneScroll, restorePaneScroll } from './toolScroll';

export type ActivateMode = 'last' | 'collection';

/** Two activations of one tool this close together are one double-click. */
export const DOUBLE_CLICK_WINDOW_MS = 600;

const COLLECTION_PATH: Record<Exclude<ToolId, 'taxonomy'>, string> = {
  'rosetta-stone': '/', debate: '/debate', chat: '/chat', opeds: '/opeds', inquiry: '/inquiry',
};
const CAMP_TAB: Record<string, TabId> = { acc: 'accelerationist', saf: 'safetyist', skp: 'skeptic', sit: 'situations' };
const DEFAULT_CAMP = 'acc';

export interface ActivateDeps {
  history: Pick<NavHistory, 'current'>;
  goTo: (path: string) => void;
  /** Make `tab` the active tab (one history entry through the nav subscriber). */
  setTab: (tab: TabId) => void;
  /** The place the app would show if `tab` were active, without changing anything. */
  placeKeyIfActive: (tab: TabId) => string;
  expect: (placeKey: string | null) => void;
  now: () => number;
  scrollTop: () => number;
  restoreScroll: (top: number) => void;
}

function readState(): AppState {
  const taxonomyStore = useTaxonomyStore.getState();
  return {
    taxonomyStore,
    debateStore: useDebateStore.getState(),
    chatStore: useChatStore.getState(),
    opEdStore: useOpEdStore.getState(),
    inquiryStore: useInquiryStore.getState(),
    activeTab: taxonomyStore.activeTab,
  };
}

const defaultDeps = (): ActivateDeps => ({
  history: appHistory,
  goTo: goToPath,
  setTab: (tab) => useTaxonomyStore.getState().setActiveTab(tab),
  placeKeyIfActive: (tab) => placeOf({ ...readState(), activeTab: tab }).placeKey,
  expect: expectReplace,
  now: () => Date.now(),
  scrollTop: () => capturePaneScroll(),
  restoreScroll: (top) => { restorePaneScroll(top); },
});

/** The camp of a taxonomy path: '/taxonomy/skp?node=x' -> 'skp'. */
function campOf(path: string | undefined): string {
  const m = path?.match(/^\/taxonomy\/(acc|saf|skp|sit)/);
  return m ? m[1] : DEFAULT_CAMP;
}

/** The path of a tool's collection: for Taxonomy, the camp the user is in (or was last in) with nothing selected. */
export function collectionPathOf(tool: ToolId, currentPath?: string): string {
  if (tool !== 'taxonomy') return COLLECTION_PATH[tool];
  const camp = currentPath?.startsWith('/taxonomy/') ? campOf(currentPath) : campOf(getToolState('taxonomy')?.path);
  return `/taxonomy/${camp}`;
}

/** The tab a tool opens on when its remembered place is shown by switching tabs. */
function tabOf(tool: ToolId, path: string): TabId {
  if (tool === 'taxonomy') return CAMP_TAB[campOf(path)];
  return tool as TabId;
}

let lastActivation: { tool: ToolId; placeKey: string; at: number } | null = null;

/** Test-only: forget the previous activation (the double-click window). */
export function __resetActivationForTest(): void {
  lastActivation = null;
}

/** True when the tool is the one on screen. */
export function isToolActive(tool: ToolId, history: Pick<NavHistory, 'current'> = appHistory): boolean {
  const cur = history.current();
  return !!cur && toolOfPlaceKey(cur.placeKey) === tool;
}

/** True when the tool is active and already on its collection (every collection gesture is then a no-op). */
export function isOnCollection(tool: ToolId, history: Pick<NavHistory, 'current'> = appHistory): boolean {
  const cur = history.current();
  return !!cur && toolOfPlaceKey(cur.placeKey) === tool && isCollectionKey(cur.placeKey);
}

export function activateTool(tool: ToolId, mode: ActivateMode, deps: ActivateDeps = defaultDeps()): void {
  const cur = deps.history.current();
  const curTool = cur ? toolOfPlaceKey(cur.placeKey) : null;
  const active = curTool === tool;
  const onCollection = active && !!cur && isCollectionKey(cur.placeKey);
  const now = deps.now();

  if (mode === 'last') {
    if (active) return; // you are there
    if (curTool) keepScroll(curTool, deps.scrollTop(), now); // leaving a tool: keep where it was scrolled to
    const memory = getToolState(tool);
    if (!memory || isCollectionKey(memory.placeKey)) {
      const path = collectionPathOf(tool, memory?.path);
      deps.goTo(path);
      lastActivation = { tool, placeKey: collectionKeyOf(tool), at: now };
      return;
    }
    // The tool's own store may still hold the instance (a running debate, an open chat): then switching tabs shows it as it is.
    const tab = tabOf(tool, memory.path);
    markMemoryReturn(tool, now);
    if (deps.placeKeyIfActive(tab) === memory.placeKey) {
      clearMemoryReturn(); // nothing to load, so nothing can turn out stale
      deps.setTab(tab);
    } else {
      // The item loads after the route restores: its arrival replaces the interim entry instead of adding a second Back step.
      deps.expect(memory.placeKey);
      deps.goTo(memory.path);
    }
    lastActivation = { tool, placeKey: memory.placeKey, at: now };
    if (memory.scrollTop > 0) deps.restoreScroll(memory.scrollTop);
    return;
  }

  // 'collection'
  const collectionKey = collectionKeyOf(tool);
  const withinDouble = !!lastActivation
    && lastActivation.tool === tool
    && lastActivation.placeKey !== collectionKey
    && now - lastActivation.at < DOUBLE_CLICK_WINDOW_MS;
  if (onCollection) {
    // The first click's item is still loading, so the interim place is the collection: stop waiting for the item's arrival.
    if (withinDouble) deps.expect(null);
    return;
  }
  if (withinDouble && cur?.placeKey === lastActivation!.placeKey) deps.expect(collectionKey); // the first click's entry is replaced, not followed by a second one
  else if (withinDouble) deps.expect(null); // the first click's item is still loading: stop waiting for it
  clearMemoryReturn();
  deps.goTo(collectionPathOf(tool, active ? cur?.path : undefined));
  lastActivation = { tool, placeKey: collectionKey, at: now };
}
