// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md): ONE per-tool "last state" store, used by the rail, the bottom nav and the More menu.
// The last state of a tool is the most recent place the user viewed IN THAT TOOL (instance, view, section: the path the bar records;
// the collection's My/Community variant; the main pane's scroll). Going to the collection by any route makes the collection the
// last state, so there is no separate "forget" step. Per window, per session: sessionStorage on the web build, module memory on
// desktop; cleared on sign-out, a user switch and a data-root switch.
// This file folds in the old lastVariant.ts (kept as a re-export) so the variant is not a second store (TL, t/1935#3).

import { getGlobalRecorder } from '@lib/flight-recorder/index';

export type ToolId = 'rosetta-stone' | 'debate' | 'chat' | 'opeds' | 'inquiry' | 'taxonomy';
export type LibraryVariantKey = 'chat' | 'debate' | 'opeds' | 'inquiry';

export const TOOL_NAMES: Record<ToolId, string> = {
  'rosetta-stone': 'Rosetta Stone',
  debate: 'Debate',
  chat: 'Chat',
  opeds: 'Op-Ed Studies',
  inquiry: 'Ask a Question',
  taxonomy: 'Taxonomy',
};

/** A place left less than this long after it opened is a quick pass: its scroll is not kept (spec section 3). */
export const QUICK_PASS_MS = 2000;

export interface ToolState {
  path: string;
  placeKey: string;
  /** The instance's title, or null on a collection. */
  title: string | null;
  /** When the current place was first reached (ms since epoch); a view change in the same place keeps it. */
  openedAt: number;
  /** The main pane's scroll when the user left the tool; 0 when none was kept. */
  scrollTop: number;
}

interface Persisted {
  tools: Partial<Record<ToolId, ToolState>>;
  variants: Partial<Record<LibraryVariantKey, 'my' | 'community'>>;
}

const STORAGE_KEY = 'tool_memory_v1';
const isWeb = import.meta.env.VITE_TARGET === 'web';

let tools: Partial<Record<ToolId, ToolState>> = {};
let variants: Partial<Record<LibraryVariantKey, 'my' | 'community'>> = {};
let version = 0;
const listeners = new Set<() => void>();

const warn = (message: string, err: unknown): void => {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'tool-memory', level: 'warn', message,
    error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
  });
};

function load(): void {
  if (!isWeb || typeof sessionStorage === 'undefined') return;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    tools = parsed.tools ?? {};
    variants = parsed.variants ?? {};
  } catch (err) {
    warn('tool memory: stored state unreadable, starting empty', err);
    tools = {};
    variants = {};
  }
}

function save(): void {
  version++;
  if (isWeb && typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ tools, variants } satisfies Persisted));
    } catch (err) {
      warn('tool memory: could not persist to sessionStorage; keeping it in memory only', err);
    }
  }
  listeners.forEach(l => l());
}

load();

/** The tool a place key belongs to, or null for a place outside the six tools (Conflicts, Cruxes, ...). */
export function toolOfPlaceKey(placeKey: string): ToolId | null {
  const head = placeKey.split(':')[0];
  return head in TOOL_NAMES ? (head as ToolId) : null;
}

/** A collection place: the tool's list page (rosetta-stone is its own home page). */
export function isCollectionKey(placeKey: string): boolean {
  return placeKey === 'rosetta-stone' || placeKey.endsWith(':none');
}

/** The placeKey of a tool's collection. */
export function collectionKeyOf(tool: ToolId): string {
  return tool === 'rosetta-stone' ? 'rosetta-stone' : `${tool}:none`;
}

/** The instance title carried by a history label ("Debate: Pause on frontier AI"), or null on a collection. */
function titleFromLabel(tool: ToolId, placeKey: string, label: string): string | null {
  if (isCollectionKey(placeKey)) return null;
  const prefix = `${TOOL_NAMES[tool]}: `;
  const title = label.startsWith(prefix) ? label.slice(prefix.length) : label;
  return title || null;
}

/** Called for every place the history reaches (push, replace, Back, Forward): it becomes that tool's last state. */
export function recordPlace(entry: { path: string; placeKey: string; label: string }, now: number = Date.now()): void {
  const tool = toolOfPlaceKey(entry.placeKey);
  if (!tool) return;
  const prev = tools[tool];
  const samePlace = prev?.placeKey === entry.placeKey;
  tools = {
    ...tools,
    [tool]: {
      path: entry.path,
      placeKey: entry.placeKey,
      title: titleFromLabel(tool, entry.placeKey, entry.label),
      openedAt: samePlace ? prev!.openedAt : now,
      scrollTop: samePlace ? prev!.scrollTop : 0,
    },
  };
  save();
}

export function getToolState(tool: ToolId): ToolState | undefined {
  return tools[tool];
}

/** The scroll to keep for a tool the user is leaving: none (0) for a quick pass, else the pane's scroll. */
export function scrollToKeep(state: Pick<ToolState, 'openedAt'> | undefined, scrollTop: number, now: number = Date.now()): number {
  if (!state) return 0;
  return now - state.openedAt < QUICK_PASS_MS ? 0 : Math.max(0, Math.round(scrollTop));
}

/** Records the scroll of a tool the user is leaving (applies the quick-pass rule). */
export function keepScroll(tool: ToolId, scrollTop: number, now: number = Date.now()): void {
  const state = tools[tool];
  if (!state) return;
  const kept = scrollToKeep(state, scrollTop, now);
  if (kept === state.scrollTop) return;
  tools = { ...tools, [tool]: { ...state, scrollTop: kept } };
  save();
}

/** Forgets one tool's memory (the collection becomes its state again on the next place it reaches). */
export function clearTool(tool: ToolId): void {
  if (!(tool in tools)) return;
  const { [tool]: _gone, ...rest } = tools;
  tools = rest;
  save();
}

/** Sign-out, a user switch or a data-root switch: forget everything, variants included. */
export function clearToolMemory(): void {
  tools = {};
  variants = {};
  save();
}

export function setLastVariant(tool: LibraryVariantKey, variant: 'my' | 'community'): void {
  if (variants[tool] === variant) return;
  variants = { ...variants, [tool]: variant };
  save();
}

export function getLastVariant(tool: LibraryVariantKey): 'my' | 'community' | undefined {
  return variants[tool];
}

export function subscribeToolMemory(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A snapshot token for useSyncExternalStore: changes whenever the memory does. */
export function toolMemoryVersion(): number {
  return version;
}

/** Test-only: forget everything and drop the persisted copy. */
export function __resetToolMemoryForTest(): void {
  tools = {};
  variants = {};
  version = 0;
  listeners.clear();
  if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY);
}

/** Test-only: re-read the persisted copy (simulates a Reload of the same window). */
export function __reloadToolMemoryForTest(): void {
  tools = {};
  variants = {};
  load();
}

// ── Stale returns ──
// A return through the memory whose instance has gone (deleted, unshared) falls back to the list with one line through navNotice.
// The routes already fall back to the library when an item fails to load; this flag only makes them say the spec's line.
const NOUN: Record<ToolId, string> = {
  'rosetta-stone': 'page', debate: 'debate', chat: 'chat', opeds: 'op-ed set', inquiry: 'answer', taxonomy: 'node',
};
let memoryReturn: { tool: ToolId; at: number } | null = null;
const MEMORY_RETURN_TTL_MS = 60_000;

export function markMemoryReturn(tool: ToolId, now: number = Date.now()): void {
  memoryReturn = { tool, at: now };
}

/** The spec's stale-instance line when the fallback belongs to a return through the memory, else null (and the flag is spent). */
export function takeMemoryReturnNotice(tool: ToolId | null, now: number = Date.now()): string | null {
  const pending = memoryReturn;
  memoryReturn = null;
  if (!pending || !tool || pending.tool !== tool || now - pending.at > MEMORY_RETURN_TTL_MS) return null;
  return `That ${NOUN[tool]} is no longer available. Showing your list.`;
}

/** A tool arrived at its place: the pending stale-return flag is spent. */
export function clearMemoryReturn(): void {
  memoryReturn = null;
}
