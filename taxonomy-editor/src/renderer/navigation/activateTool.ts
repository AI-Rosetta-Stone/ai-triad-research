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
import type { TopicContext } from '@lib/topic/browser';
import type { TabId } from '../types/taxonomy';
import { defaultCampPrefix, tabOfPrefix, tabOfPrefixOrDefault } from './campTabs';
import {
  type ToolId, getToolState, keepScroll, toolOfPlaceKey, isCollectionKey, collectionKeyOf, markMemoryReturn, clearMemoryReturn, markCollectionArrival, announceToolActivation, TOOL_NAMES,
} from './toolMemory';
import { capturePaneScroll, restorePaneScroll } from './toolScroll';

export type ActivateMode = 'last' | 'collection';

/** Two activations of one tool this close together are one double-click. */
export const DOUBLE_CLICK_WINDOW_MS = 600;

const COLLECTION_PATH: Record<Exclude<ToolId, 'taxonomy'>, string> = {
  'rosetta-stone': '/', debate: '/debate', chat: '/chat', opeds: '/opeds', inquiry: '/inquiry',
};
export interface ActivateDeps {
  /** The topic the app runs (the camp list the Taxonomy tool is made of): required, never defaulted (t/1970 S1). */
  topic: TopicContext;
  history: Pick<NavHistory, 'current'>;
  goTo: (path: string) => void;
  /** Make `tab` the active tab (one history entry through the nav subscriber). */
  setTab: (tab: TabId) => void;
  /** The place the app would show if `tab` were active, without changing anything. */
  placeKeyIfActive: (tab: TabId) => string;
  expect: (placeKey: string | null, opts?: { sameToolOnly?: boolean }) => void;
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

/** The production deps: the app's real stores, history and scroll, for the topic the caller read with useTopic(). */
export const createActivateDeps = (topic: TopicContext): ActivateDeps => ({
  topic,
  history: appHistory,
  goTo: (path) => goToPath(topic, path),
  setTab: (tab) => useTaxonomyStore.getState().setActiveTab(tab),
  placeKeyIfActive: (tab) => placeOf(topic, { ...readState(), activeTab: tab }).placeKey,
  expect: expectReplace,
  now: () => Date.now(),
  scrollTop: () => capturePaneScroll(),
  restoreScroll: (top) => { restorePaneScroll(top); },
});

/** The camp of a taxonomy path: '/taxonomy/skp?node=x' -> 'skp'. */
function campOf(topic: TopicContext, path: string | undefined): string {
  const m = path?.match(/^\/taxonomy\/([a-z][a-z0-9]{1,15})/);
  return m && tabOfPrefix(topic, m[1]) ? m[1] : defaultCampPrefix(topic); // t/2713: a prefix the topic lacks falls to its first camp
}

/** The path of a tool's collection: for Taxonomy, the camp the user is in (or was last in) with nothing selected. */
export function collectionPathOf(topic: TopicContext, tool: ToolId, currentPath?: string): string {
  if (tool !== 'taxonomy') return COLLECTION_PATH[tool];
  const camp = currentPath?.startsWith('/taxonomy/') ? campOf(topic, currentPath) : campOf(topic, getToolState('taxonomy')?.path);
  return `/taxonomy/${camp}`;
}

/** The tab a tool opens on when its remembered place is shown by switching tabs. */
function tabOf(topic: TopicContext, tool: ToolId, path: string): TabId {
  if (tool === 'taxonomy') return tabOfPrefixOrDefault(topic, campOf(topic, path));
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

interface Situation {
  cur: ReturnType<ActivateDeps['history']['current']>;
  curTool: ToolId | null;
  active: boolean;
  onCollection: boolean;
  now: number;
}

function situation(deps: ActivateDeps, tool: ToolId): Situation {
  const cur = deps.history.current();
  const curTool = cur ? toolOfPlaceKey(cur.placeKey) : null;
  const active = curTool === tool;
  return { cur, curTool, active, onCollection: active && !!cur && isCollectionKey(cur.placeKey), now: deps.now() };
}

/** Click: the tool's last state (its collection when it has none). */
function activateLast(tool: ToolId, here: Situation, deps: ActivateDeps): void {
  if (here.active) return; // you are there
  if (here.curTool) keepScroll(here.curTool, deps.scrollTop(), here.now); // leaving a tool: keep where it was scrolled to
  const memory = getToolState(tool);
  if (!memory || isCollectionKey(memory.placeKey)) {
    announceToolActivation(`${TOOL_NAMES[tool]} list`);
    deps.goTo(collectionPathOf(deps.topic, tool, memory?.path));
    lastActivation = { tool, placeKey: collectionKeyOf(tool), at: here.now };
    return;
  }
  // The tool's own store may still hold the instance (a running debate, an open chat): then switching tabs shows it as it is.
  const tab = tabOf(deps.topic, tool, memory.path);
  markMemoryReturn(tool, here.now);
  announceToolActivation(null);
  if (deps.placeKeyIfActive(tab) === memory.placeKey) {
    clearMemoryReturn(); // nothing to load, so nothing can turn out stale
    deps.setTab(tab);
  } else {
    // The item loads after the route restores: its arrival replaces the interim entry instead of adding a second Back step.
    deps.expect(memory.placeKey, { sameToolOnly: true }); // no interim entry when the route restores in one step: then the arrival is a push
    deps.goTo(memory.path);
  }
  lastActivation = { tool, placeKey: memory.placeKey, at: here.now };
  if (memory.scrollTop > 0) deps.restoreScroll(memory.scrollTop);
}

/** Double-click, Shift+Enter, the context menu, a tap on the active tool: the collection. */
function activateCollection(tool: ToolId, here: Situation, deps: ActivateDeps): void {
  const collectionKey = collectionKeyOf(tool);
  const withinDouble = !!lastActivation
    && lastActivation.tool === tool
    && lastActivation.placeKey !== collectionKey
    && here.now - lastActivation.at < DOUBLE_CLICK_WINDOW_MS;
  if (here.onCollection) {
    // The first click's item is still loading, so the interim place is the collection: stop waiting for the item's arrival.
    if (withinDouble) deps.expect(null);
    return;
  }
  if (withinDouble && here.cur?.placeKey === lastActivation!.placeKey) deps.expect(collectionKey); // the first click's entry is replaced, not followed by a second one
  else if (withinDouble) deps.expect(null); // the first click's item is still loading: stop waiting for it
  clearMemoryReturn();
  announceToolActivation(`${TOOL_NAMES[tool]} list`);
  // The camp opens with nothing selected: skip the first-node auto-select once. Only when the camp tab is about to MOUNT (Taxonomy not on screen):
  // the hook runs on a camp change only, so with Taxonomy already open nothing would consume the mark and a later real navigation within its 3 s
  // window (another camp tab) would wrongly skip its own auto-select.
  if (tool === 'taxonomy' && !here.active) markCollectionArrival(here.now);
  deps.goTo(collectionPathOf(deps.topic, tool, here.active ? here.cur?.path : undefined));
  lastActivation = { tool, placeKey: collectionKey, at: here.now };
}

export function activateTool(tool: ToolId, mode: ActivateMode, deps: ActivateDeps): void {
  const here = situation(deps, tool);
  if (mode === 'last') activateLast(tool, here, deps);
  else activateCollection(tool, here, deps);
}
