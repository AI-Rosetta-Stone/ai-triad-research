// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1767 (t/1765 B): sub-crumbs. A pane extends the breadcrumb after the place's own crumbs (Debate > title > Brief > Cross examination > Round 2) with
// useSubCrumbs(). LocationBarHost appends them; they are cleared when the pane unmounts or the place changes. Tiny external store, no React context,
// so a pane anywhere under the shell can set them without threading props through the bar.
//
// SINGLE GLOBAL SLOT: there is one set of sub-crumbs for the whole app. A second caller replaces the first (last write wins), and the slot is cleared
// when its owner unmounts or the place changes. Do not call useSubCrumbs from two panes that can be mounted at once.

import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import type { Crumb } from './types';
import { navHistory } from './index';

export interface SubCrumb {
  /** Stable key for the crumb (the section id); React key and the change check. */
  key: string;
  text: string;
  /** In-page navigation (scroll to the section, switch the view): renders as a button, adds no history entry. */
  onSelect?: () => void;
}

/** Extras a pane publishes with its sub-crumbs. */
export interface SubCrumbOptions {
  /** t/1852: the action of the place's own last crumb (a debate's title): in-page, so it renders as a button. Cleared with the sub-crumbs. */
  titleSelect?: () => void;
}

interface SubCrumbState { owner: string; placeKey: string; crumbs: SubCrumb[]; titleSelect?: () => void }

let state: SubCrumbState | null = null;
const listeners = new Set<() => void>();
const emit = () => { listeners.forEach(l => l()); };

function setSubCrumbs(next: SubCrumbState | null): void {
  state = next;
  emit();
}

/** Drop sub-crumbs that belong to another place (the place changed under the pane). Called by LocationBarHost. */
export function clearSubCrumbsExcept(placeKey: string): void {
  if (state && state.placeKey !== placeKey) setSubCrumbs(null);
}

/** The sub-crumbs for `placeKey`, or []: a pane's crumbs never show on another place. */
export function subCrumbsFor(placeKey: string): readonly SubCrumb[] {
  return state && state.placeKey === placeKey ? state.crumbs : [];
}

/** The title action published for `placeKey`, or undefined: another place's action never applies. */
export function titleSelectFor(placeKey: string): (() => void) | undefined {
  return state && state.placeKey === placeKey ? state.titleSelect : undefined;
}

export function subscribeSubCrumbs(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Test seam: forget everything. */
export function __resetSubCrumbsForTests(): void { state = null; listeners.clear(); }

/**
 * For LocationBarHost: the crumbs to append after `placeKey`'s own, re-rendering when they change, and dropping the other places' crumbs. None at phone
 * width (the bar stays `← title`, docs/ux/debate-three-views.md §7). Display only: Back and the new-window target never see them.
 */
export function useShownSubCrumbs(placeKey: string, isPhone: boolean): Crumb[] {
  const snapshot = useSyncExternalStore(subscribeSubCrumbs, () => state, () => null);
  useEffect(() => { clearSubCrumbsExcept(placeKey); }, [placeKey]);
  if (isPhone || !snapshot || snapshot.placeKey !== placeKey) return [];
  return snapshot.crumbs.map(c => ({ text: c.text, key: c.key, onSelect: c.onSelect }));
}

/**
 * For LocationBarHost: the title action the pane published for `placeKey` (none at phone width, where the bar stays `← title`), re-rendering when it
 * changes. The place's last crumb gets it as its `onSelect`.
 */
export function useShownTitleSelect(placeKey: string, isPhone: boolean): (() => void) | undefined {
  const snapshot = useSyncExternalStore(subscribeSubCrumbs, () => state, () => null);
  if (isPhone || !snapshot || snapshot.placeKey !== placeKey) return undefined;
  return snapshot.titleSelect;
}

/**
 * Extend the breadcrumb from a pane. `null` (or an empty list) removes this pane's sub-crumbs. Updates are silent (no live-region announcement) and the
 * back button and the new-window target ignore them. The pane's sub-crumbs go away when it unmounts or the place changes.
 */
export function useSubCrumbs(crumbs: SubCrumb[] | null, options?: SubCrumbOptions): void {
  const owner = useId();
  // onSelect closures change every render; the effect keys on the visible content only and calls the latest closure.
  const latest = useRef<SubCrumb[] | null>(crumbs);
  latest.current = crumbs;
  const latestTitle = useRef<(() => void) | undefined>(options?.titleSelect);
  latestTitle.current = options?.titleSelect;
  const hasTitle = !!options?.titleSelect;
  const signature = crumbs ? crumbs.map(c => `${c.key}\u0001${c.text}\u0001${c.onSelect ? 1 : 0}`).join('\u0002') : '';
  const hasCrumbs = (!!crumbs && crumbs.length > 0) || hasTitle;

  useEffect(() => {
    const current = latest.current;
    if ((!current || current.length === 0) && !hasTitle) {
      if (state?.owner === owner) setSubCrumbs(null);
      return;
    }
    const placeKey = navHistory.current()?.placeKey ?? '';
    setSubCrumbs({
      owner, placeKey,
      titleSelect: hasTitle ? () => latestTitle.current?.() : undefined,
      crumbs: (current ?? []).map((c, i) => ({ key: c.key, text: c.text, onSelect: c.onSelect ? () => latest.current?.[i]?.onSelect?.() : undefined })),
    });
  }, [owner, signature, hasCrumbs, hasTitle]);

  useEffect(() => () => { if (state?.owner === owner) setSubCrumbs(null); }, [owner]);
}
