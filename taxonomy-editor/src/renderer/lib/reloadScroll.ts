// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1994 (Design review on #6774): the silent service-worker reload for an anonymous viewer (t/1988) must not return them to the top of a long
// statement or report. Just before that reload the main pane's scroll position is saved in sessionStorage under the current page (path + query);
// after the page loads it is restored once, when the content is tall enough, and the key is cleared. A save older than MAX_AGE_MS, for another
// page, or never reachable within RESTORE_GIVE_UP_MS is dropped. Open cards, Find text and expanded rows are not restored (out of scope).
//
// Pure helpers are exported for tests; the DOM is read only through `root`. Rosetta Stone's per-tool store (t/1936, navigation/toolMemory.ts)
// is per tool, drops quick passes and restores only on a tool switch, so it cannot serve a full reload (p/390#27).

import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const RELOAD_SCROLL_KEY = 'reload_scroll_v1';
export const MAX_AGE_MS = 2 * 60_000;
export const RESTORE_POLL_MS = 250;
export const RESTORE_GIVE_UP_MS = 8_000;

export interface SavedScroll { page: string; path: string; top: number; at: number }

const pageKey = (loc: Pick<Location, 'pathname' | 'search'> = window.location): string => `${loc.pathname}${loc.search}`;

function scrollsVertically(el: Element): boolean {
  const overflowY = getComputedStyle(el).overflowY;
  return (overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1;
}

const cssEscape = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, ch => `\\${ch}`);

/** A short DOM path (tag, first class, :nth-child) from `root` down to `el`, stable across a reload of the same page. */
export function domPath(el: Element, root: Element): string {
  const parts: string[] = [];
  for (let node: Element | null = el; node && node !== root; node = node.parentElement) {
    const parent: Element | null = node.parentElement;
    const index = parent ? Array.prototype.indexOf.call(parent.children, node) + 1 : 1;
    const cls = node.classList.item(0);
    parts.unshift(`${node.tagName.toLowerCase()}${cls ? `.${cssEscape(cls)}` : ''}:nth-child(${index})`);
  }
  return parts.join(' > ');
}

/** The main pane's scroller: the largest scrollable element that is actually scrolled down (the page itself counts), or null. */
export function findMainScroller(root: HTMLElement = document.body): Element | null {
  const page = document.scrollingElement;
  let best: Element | null = page && page.scrollTop > 0 ? page : null;
  let bestArea = best ? best.clientWidth * best.clientHeight : 0;
  for (const el of Array.from(root.querySelectorAll('*'))) {
    if (el.scrollTop <= 0 || !scrollsVertically(el)) continue;
    const area = el.clientWidth * el.clientHeight;
    if (!best || area > bestArea) { best = el; bestArea = area; }
  }
  return best;
}

/** Save the main pane's scroll position for the page about to reload. Never throws; saves nothing when the page is at the top. */
export function saveScrollForReload(root: HTMLElement = document.body, now: number = Date.now()): boolean {
  try {
    const scroller = findMainScroller(root);
    if (!scroller) return false;
    const isPage = scroller === document.scrollingElement;
    const saved: SavedScroll = { page: pageKey(), path: isPage ? '' : domPath(scroller, root), top: Math.round(scroller.scrollTop), at: now };
    sessionStorage.setItem(RELOAD_SCROLL_KEY, JSON.stringify(saved));
    return true;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'reloadScroll', level: 'warn', message: 'Could not save the scroll position before the reload', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return false;
  }
}

/** The saved position if it is for this page and fresh, else null. Reading clears nothing. */
export function readSavedScroll(now: number = Date.now()): SavedScroll | null {
  try {
    const raw = sessionStorage.getItem(RELOAD_SCROLL_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Partial<SavedScroll>;
    if (typeof saved.top !== 'number' || typeof saved.at !== 'number' || typeof saved.page !== 'string' || typeof saved.path !== 'string') return null;
    if (saved.page !== pageKey() || now - saved.at > MAX_AGE_MS || saved.top <= 0) return null;
    return saved as SavedScroll;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'reloadScroll', level: 'warn', message: 'Could not read the saved scroll position', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return null;
  }
}

function clearSaved(): void {
  try {
    sessionStorage.removeItem(RELOAD_SCROLL_KEY);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'reloadScroll', level: 'warn', message: 'Could not clear the saved scroll position', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }
}

let restoreStarted = false;

/**
 * Restore the saved position once per page load. The content loads after mount, so it retries every RESTORE_POLL_MS until the pane is tall
 * enough to reach the position (then sets it and stops), and gives up after RESTORE_GIVE_UP_MS. A pane the reader has already scrolled (scrollTop above 0) is left where it is. The key is cleared at the first read, so a
 * later reload never replays it. Returns a stop function.
 */
export function restoreScrollAfterReload(root: HTMLElement = document.body): () => void {
  if (restoreStarted) return () => undefined;
  restoreStarted = true;
  const saved = readSavedScroll();
  clearSaved();
  if (!saved) return () => undefined;
  let waited = 0;
  const attempt = (): boolean => {
    const target = saved.path ? root.querySelector(saved.path) : document.scrollingElement;
    if (!target) return false;
    if (target.scrollTop > 0) return true; // the reader (or the browser) has already scrolled this pane: never move them (Design, #6790)
    if (target.scrollHeight < saved.top + target.clientHeight) return false;
    target.scrollTop = saved.top;
    return true;
  };
  if (attempt()) return () => undefined;
  const timer = setInterval(() => {
    waited += RESTORE_POLL_MS;
    if (attempt() || waited >= RESTORE_GIVE_UP_MS) clearInterval(timer);
  }, RESTORE_POLL_MS);
  return () => clearInterval(timer);
}

/** Test seam. */
export function __resetReloadScrollForTests(): void { restoreStarted = false; }
