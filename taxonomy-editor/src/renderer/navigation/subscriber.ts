// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { TopicContext } from '@lib/topic/browser';
import type { NavHistory, HistoryEntry, PlaceInfo } from './types';
import type { TaxonomyStore } from '../hooks/useTaxonomyStore';
import { placeOf, type AppState } from './placeOf';
import { recordNav } from './navRecord';
import { pagePath } from '../lib/siteAddress';

/** Why the subscriber wrote an entry — recorded with each write (t/4769). */
type WriteReason = 'boot' | 'user' | 'expected' | 'label' | 'view' | 'no-entry' | 'resync';

/**
 * Global restoring guard: when true, store subscribers skip pushing/replacing.
 * Set during restore() so that setActiveTab() and other store mutations don't
 * trigger the subscriber and create unwanted history entries.
 */
let isRestoring = false;

export function setRestoringFlag(value: boolean): void {
  isRestoring = value;
}

export function getRestoringFlag(): boolean {
  return isRestoring;
}

/**
 * A place the app is about to reach on its own, not by a user action (t/4640#40 item 6): a
 * restore's async open landing, the Chat tab auto-opening the newest chat, Taxonomy
 * auto-selecting its first node. Reaching it REPLACES the current entry instead of pushing,
 * so it never adds a Back step. Cleared once reached, or by the next real push (the user
 * moved on before it arrived).
 */
let expectedPlaceKey: string | null = null;

/** When set, the expected arrival replaces the current entry only if it is the same tool's (the interim library); see expectReplace. */
let expectedSameToolOnly = false;

/**
 * `sameToolOnly` (t/1936, the tool switchers): the route may restore in one step with no interim entry, and then the arrival must be a push,
 * not a replace of the place the user came from (a Taxonomy node restored from Chat took Chat's entry).
 */
export function expectReplace(placeKey: string | null, opts?: { sameToolOnly?: boolean }): void {
  expectedPlaceKey = placeKey;
  expectedSameToolOnly = !!opts?.sameToolOnly && placeKey !== null;
}

/**
 * t/1338: a view inside a place (a How view's claim card) records an in-place Back step with
 * navHistory.pushAnchor. When Back/Forward lands on an entry of the SAME place, the app needs no
 * restore; this handler tells the view which anchor the entry holds (null for none).
 */
let anchorHandler: ((anchor: string | null) => void) | null = null;

export function onNavAnchor(handler: ((anchor: string | null) => void) | null): () => void {
  anchorHandler = handler;
  return () => { if (anchorHandler === handler) anchorHandler = null; };
}

const toolOf = (placeKey: string) => placeKey.split(':')[0];

/** t/2046: a user push drops the pending expectation, except the push of the library a tool switcher's restore shows before the item it expected has loaded (the item's arrival then replaces that entry). */
function dropExpectationUnlessInterim(placeKey: string): void {
  const interim = expectedSameToolOnly && expectedPlaceKey !== null && toolOf(placeKey) === toolOf(expectedPlaceKey);
  if (!interim) expectedPlaceKey = null;
}

/** Set by installNavSubscriber; lets resyncToState() reach the installed subscriber. */
let resyncHook: (() => void) | null = null;

/**
 * A Zustand store's plain subscribe(listener) + getState(). None of these stores is created with
 * subscribeWithSelector, so the (selector, listener) form would never call the listener (t/4640).
 */
export interface SubscribableStore<S> {
  subscribe: (listener: (state: S, prevState: S) => void) => () => void;
  getState: () => S;
}

/**
 * The stores a "place" is read from. Which item is open lives in each tool's own store (t/4640
 * PR 4), so the subscriber must listen to all of them — listening to the taxonomy store alone
 * would miss opening a chat, debate, op-ed set or question answer.
 */
export interface NavStores {
  taxonomy: SubscribableStore<TaxonomyStore>;
  debate?: SubscribableStore<NonNullable<AppState['debateStore']>>;
  chat?: SubscribableStore<NonNullable<AppState['chatStore']>>;
  opEd?: SubscribableStore<NonNullable<AppState['opEdStore']>>;
  inquiry?: SubscribableStore<NonNullable<AppState['inquiryStore']>>;
}

export function readAppState(stores: NavStores): AppState {
  const taxonomyStore = stores.taxonomy.getState();
  return {
    taxonomyStore,
    debateStore: stores.debate?.getState(),
    chatStore: stores.chat?.getState(),
    opEdStore: stores.opEd?.getState(),
    inquiryStore: stores.inquiry?.getState(),
    activeTab: taxonomyStore.activeTab,
  };
}

/**
 * A view's query (e.g. an op-ed's `?pov=`, written by replaceView) belongs to the entry until the
 * place itself names a query. Without this, the next unrelated store change in the same place
 * would strip it again.
 */
function samePath(place: PlaceInfo, entry: HistoryEntry): boolean {
  if (place.path === entry.path) return true;
  const [placeBase, placeQuery = ''] = place.path.split('?');
  const [entryBase, entryQuery = ''] = entry.path.split('?');
  if (placeBase !== entryBase) return false;
  if (!placeQuery) return true;
  // t/1767 (TL p/10#993): the place names its own query (a community item's `?community=1`); the entry may add a view's keys
  // (`?view=`) to it, so keep the entry when every key the place names is there with the same value.
  const entryParams = new URLSearchParams(entryQuery);
  for (const [k, v] of new URLSearchParams(placeQuery)) if (entryParams.get(k) !== v) return false;
  return true;
}

/**
 * `path` with the `view` query of `source` added, when `source` names the same place (same path before the `?`) and `path` names no view of its own.
 * A pasted or reloaded deep link (`/debate/x?view=transcript`) reaches the subscriber as the browser's URL while the stores still show the library;
 * the boot write and the 'expected' replace that follow would otherwise write the place's own path and drop the view (t/1765, TL review of #6527).
 */
export function carryView(path: string, source: string | null): string {
  if (!source) return path;
  const [base, query = ''] = path.split('?');
  const [sourceBase, sourceQuery = ''] = source.split('?');
  if (base !== sourceBase) return path;
  const view = new URLSearchParams(sourceQuery).get('view');
  const params = new URLSearchParams(query);
  if (view === null || params.has('view')) return path;
  params.set('view', view);
  return `${base}?${params.toString()}`;
}

/** The URL the page was opened at (web), for carryView; '' where there is no address bar worth reading. */
function openedAt(navHistory: NavHistory): string {
  const entry = navHistory.current();
  if (entry) return entry.path;
  return typeof window === 'undefined' ? '' : pagePath() + window.location.search;
}

/**
 * Install the two-way sync between app state and the history stack.
 *
 * - **State → history:** a new place pushes; the same place with a new path or label replaces
 *   (a label change is a title arriving, never a Back step). Compares against
 *   navHistory.current(), so async opens compare against the restored entry.
 * - **History → state:** when the history moves on its own (Back, Forward, Recent, browser
 *   popstate) to an entry whose place isn't the current one, `restorePath(entry.path)` brings
 *   the app there (t/4640#40 item 5: before this, the URL moved and the view stuck).
 *
 * Boot: replaces (never pushes) the first entry — the AC6 no-trap rule.
 * `topic` (t/1970 S1b) is taken once, here, from the edge that has it, and names the camps a place is built from.
 * Returns a function that unsubscribes from every store and the history.
 */
export function installNavSubscriber(
  topic: TopicContext,
  stores: NavStores,
  navHistory: NavHistory,
  restorePath: (path: string) => void = () => {},
): () => void {
  // True while this subscriber writes to the history itself, so its own push/replace
  // notifications aren't mistaken for a history move to restore.
  let writing = false;
  const write = (kind: 'push' | 'replace', entry: Omit<HistoryEntry, 'timestamp'>, reason: WriteReason) => {
    const from = navHistory.current()?.placeKey ?? null;
    writing = true;
    try {
      navHistory[kind](entry);
    } finally {
      writing = false;
    }
    recordNav(kind === 'push' ? 'nav.push' : 'nav.replace', { from, to: entry.placeKey, path: entry.path, reason });
  };

  /** A restore that landed synchronously has nothing left to wait for — drop the expectation. */
  const clearExpectedIfReached = () => {
    if (expectedPlaceKey === placeOf(topic, readAppState(stores)).placeKey) expectedPlaceKey = null;
  };

  const initialPlace = placeOf(topic, readAppState(stores));
  // The deep link the page was opened at: its ?view= is carried onto the first write that names its place, then forgotten.
  let deepLink: string | null = openedAt(navHistory) || null;
  recordNav('nav.install', { placeKey: initialPlace.placeKey, path: initialPlace.path, expectedPlaceKey });
  write('replace', { path: carryView(initialPlace.path, deepLink), placeKey: initialPlace.placeKey, label: initialPlace.label }, 'boot');
  clearExpectedIfReached();

  resyncHook = () => {
    expectedPlaceKey = null;
    const place = placeOf(topic, readAppState(stores));
    const currentEntry = navHistory.current();
    if (currentEntry && currentEntry.placeKey !== place.placeKey) {
      write('replace', { path: place.path, placeKey: place.placeKey, label: place.label }, 'resync');
    }
  };

  const onStoreChange = () => {
    if (isRestoring) return;
    const newPlace = placeOf(topic, readAppState(stores));
    const entry = { path: newPlace.path, placeKey: newPlace.placeKey, label: newPlace.label };
    const currentEntry = navHistory.current();
    if (!currentEntry) {
      write('replace', entry, 'no-entry');
      return;
    }

    // The current entry is a restored item still loading (e.g. Back to /chat/:id clears the old
    // chat, then loads this one). Until it lands, placeOf() reports the tool's library; recording
    // that would push a new place and drop every Forward entry (Electron AC4 walk, t/4640).
    // Only the interim place is skipped; the item itself arriving falls through (title update).
    const stillLoading = expectedPlaceKey === currentEntry.placeKey
      && newPlace.placeKey !== currentEntry.placeKey
      && toolOf(newPlace.placeKey) === toolOf(currentEntry.placeKey);
    if (stillLoading) return;

    if (newPlace.placeKey !== currentEntry.placeKey) {
      if (newPlace.placeKey === expectedPlaceKey && !(expectedSameToolOnly && toolOf(newPlace.placeKey) !== toolOf(currentEntry.placeKey))) {
        expectedPlaceKey = null;
        write('replace', { ...entry, path: carryView(entry.path, deepLink) }, 'expected');
      } else {
        // t/2046: a tool switcher's restore shows the tool's library first (the interim place) and the item lands later. The interim is
        // a push (the user left the previous tool), but the expectation survives it, so the item's arrival replaces the interim entry.
        dropExpectationUnlessInterim(newPlace.placeKey);
        write('push', entry, 'user');
      }
      deepLink = null; // whichever write this was, the opening URL has had its turn
      return;
    }
    if (newPlace.placeKey === expectedPlaceKey) expectedPlaceKey = null;
    const keepPath = samePath(newPlace, currentEntry);
    if (!keepPath || newPlace.label !== currentEntry.label) {
      write('replace', { ...entry, path: keepPath ? currentEntry.path : newPlace.path }, keepPath ? 'label' : 'view');
    }
  };

  const onHistoryMove = (moved: HistoryEntry) => {
    if (writing) return;
    const here = placeOf(topic, readAppState(stores)).placeKey;
    const restored = moved.placeKey !== here;
    recordNav('nav.move', { from: here, to: moved.placeKey, path: moved.path, restored });
    if (!restored) {
      anchorHandler?.(moved.anchor ?? null);
      return;
    }
    restorePath(moved.path);
    clearExpectedIfReached();
  };

  const unsubscribes = [
    stores.taxonomy.subscribe(onStoreChange),
    stores.debate?.subscribe(onStoreChange),
    stores.chat?.subscribe(onStoreChange),
    stores.opEd?.subscribe(onStoreChange),
    stores.inquiry?.subscribe(onStoreChange),
    navHistory.subscribe(onHistoryMove),
  ].filter((u): u is () => void => typeof u === 'function');

  return () => {
    unsubscribes.forEach(unsubscribe => unsubscribe());
    resyncHook = null;
  };
}

/**
 * A restored item failed to load (t/4640 AC3): stop waiting for it, and replace the current
 * entry with the place the app is actually showing — the tool's library — so the URL and the
 * Back tooltip don't keep naming an item that isn't there. No Back step is added.
 *
 * Stops waiting even before the subscriber is installed: a pasted URL restores at boot, and its
 * load can fail before installNavSubscriber runs (the boot replace then records the library).
 */
export function resyncToState(): void {
  expectedPlaceKey = null;
  resyncHook?.();
}

/**
 * Record a view change inside the current place (t/4640: camp tabs, filters) — replaces the
 * current entry's path, never adds a Back step. With `placeKey`, applies only while that place
 * is current, so a late call can't rewrite some other entry's URL.
 */
export function replaceView(navHistory: NavHistory, path: string, placeKey?: string): void {
  const current = navHistory.current();
  if (!current || (placeKey && current.placeKey !== placeKey)) return;
  navHistory.replace({ path, placeKey: current.placeKey, label: current.label });
}

/**
 * Record a view change that earns a Back step (t/1767: switching a debate's Report / Brief / Transcript view). Like replaceView, the entry keeps the
 * current place and label and carries `path` (the `?view=` query belongs to the entry the way `?pov=` does), so the subscriber keeps the path while the
 * place is unchanged. With `placeKey`, applies only while that place is current. A no-op when `path` is already the current entry's path.
 */
export function pushView(navHistory: NavHistory, path: string, placeKey?: string): void {
  const current = navHistory.current();
  if (!current || (placeKey && current.placeKey !== placeKey) || current.path === path) return;
  navHistory.push({ path, placeKey: current.placeKey, label: current.label });
}
