// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

export interface HistoryEntry {
  path: string;
  placeKey: string;
  label: string;
  scrollTop?: number;
  /** An in-place position inside the place (e.g. a claim card in a debate's How view), t/1338. */
  anchor?: string;
  timestamp: number;
}

export interface NavHistory {
  push(entry: Omit<HistoryEntry, 'timestamp'>): void;
  replace(entry: Omit<HistoryEntry, 'timestamp'>): void;
  /**
   * Add a Back step INSIDE the current place (t/1338): a new entry with the same path, placeKey
   * and label, carrying `anchor`. Applies only while `placeKey` is current. Listeners are not
   * notified (it is the caller's own move); Back/Forward onto it notify as usual and the
   * subscriber calls the handler registered with onNavAnchor.
   */
  pushAnchor(entry: { placeKey: string; anchor: string }): void;
  back(): void;
  forward(): void;
  go(delta: number): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  current(): HistoryEntry | null;
  peekBack(): HistoryEntry | null;
  peekForward(): HistoryEntry | null;
  entries(): HistoryEntry[];
  index(): number;
  subscribe(listener: (entry: HistoryEntry) => void): () => void;
}

/** One breadcrumb (docs/ux/navigation-location-bar.md § Breadcrumb). Always a human title, never an id. */
export interface Crumb {
  text: string;
  /** The full text when `text` is a short label of it (t/1804): the tooltip and accessible name; Recent, Back and the announcement use it too. */
  title?: string;
  /** Camp dot before the text. */
  camp?: string; // the camp prefix (t/2763): the dot takes the topic's colour through data-camp
  /** Set only on an ancestor that leads UP to a different place (§ Clickable breadcrumb). */
  href?: string;
  /** A sub-crumb (t/1767): in-page navigation, rendered as a button; adds no history entry. */
  onSelect?: () => void;
  /** A sub-crumb's stable key (the section id). */
  key?: string;
}

/** The tool a place belongs to — picks the bar's leading icon. */
export type PlaceTool =
  | 'rosetta-stone' | 'chat' | 'opeds' | 'inquiry' | 'debate' | 'taxonomy'
  | 'conflicts' | 'cruxes' | 'summaries' | 'validation' | 'organizations';

export interface PlaceInfo {
  path: string;
  placeKey: string;
  /** Short form for tooltips and the Recent menu: the last crumb's text. */
  label: string;
  tool: PlaceTool;
  crumbs: Crumb[];
}
