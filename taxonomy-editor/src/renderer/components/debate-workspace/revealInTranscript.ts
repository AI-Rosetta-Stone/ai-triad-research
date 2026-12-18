// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2523 (Design t/2523#2, p/14#678): 'Show in transcript' says WHERE in the statement. revealInTranscript({ entryId, passage? }) opens the card, switches to the
// Transcript, finds the best-matching span of what the card shows (passageMatch.ts), scrolls that span into view and marks it with the CSS Custom Highlight API
// (no DOM change; a browser without it shows the card outline only). The card keeps a 2px --focus-ring outline for as long as the mark is on. With no match
// the whole card is shown, with one muted line saying so. There is no timer: the mark clears on Esc, a click, a scroll of 400px away from it, the next
// reveal, or when the card leaves the page. Focus goes to the card header and one polite message says what is shown. Reduced motion: an instant scroll.

import { setTurnCollapsed } from './turnCollapse';
import { scrollerOf } from '../../utils/scrollWithin';
import { whenEntryMounted } from './viewSwitcher';
import { bestPassage } from './passageMatch';
import { LANDED_CLASS } from './landOnStatement';
import './revealInTranscript.css';

export const HIGHLIGHT_NAME = 'debate-reveal';
export const SCROLL_DISMISS_PX = 400;
/** A scroll within this long of a wheel, touch drag or scroll key is the reader's own. */
const GESTURE_MS = 1200;
const SCROLL_KEYS = new Set(['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' ']);
const LIVE_ID = 'debate-reveal-live';
/** Air between the sticky stack and what a reveal lands on, and the least distance from the top of the pane it lands at (Design: about 96px, as a find hit does). */
export const LAND_AIR_PX = 16;
export const LAND_MIN_PX = 96;
export const NOT_FOUND = 'The exact passage was not found; showing the whole statement.';
export const NOT_FOUND_IN_VIEW = 'The exact passage was not found in this view; showing the whole statement.';

interface HighlightRegistryLike { set(name: string, h: unknown): void; delete(name: string): void }
const registry = (): HighlightRegistryLike | null => (typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights ?? null : null);
const highlightCtor = (): (new (...r: Range[]) => unknown) | null => (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight ?? null;

let active: { dismiss: () => void } | null = null;

/** Clears the current reveal (the mark, the outline, the note, the listeners). Safe to call when there is none. */
export function clearReveal(): void { active?.dismiss(); }

function textNodesOf(root: Element): { node: Text; start: number }[] {
  const out: { node: Text; start: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    out.push({ node: t, start: pos });
    pos += t.data.length;
  }
  return out;
}

function rangeFor(nodes: { node: Text; start: number }[], start: number, end: number): Range | null {
  const at = (off: number, isEnd: boolean): { node: Text; offset: number } | null => {
    for (const n of nodes) {
      const len = n.node.data.length;
      if (off < n.start + len || (isEnd && off === n.start + len)) return { node: n.node, offset: off - n.start };
    }
    return null;
  };
  const a = at(start, false);
  const b = at(end, true);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  return r;
}

/** The height of what is stuck to the top of `scroller` (the phone's pill and breadcrumb stack, the desktop strip): each sticky box's `top` offset plus its height. */
function stickyHeight(scroller: HTMLElement): number {
  let bottom = 0;
  scroller.querySelectorAll<HTMLElement>('*').forEach(node => {
    const cs = getComputedStyle(node);
    if (cs.position !== 'sticky' || cs.display === 'none') return;
    const h = node.getBoundingClientRect().height;
    if (h > 0) bottom = Math.max(bottom, (parseFloat(cs.top) || 0) + h);
  });
  return bottom;
}

/** The scrollTop that puts something now at `targetTop` (viewport coordinates) below the top of the scroller by the sticky stack plus 16px, and never less than 96px. */
export function revealScrollTop(p: { targetTop: number; scrollerTop: number; scrollTop: number; stickyBottom: number; maxScroll: number }): number {
  const want = p.scrollTop + (p.targetTop - p.scrollerTop) - Math.max(p.stickyBottom + LAND_AIR_PX, LAND_MIN_PX);
  return Math.max(0, Math.min(want, p.maxScroll));
}

/** Scrolls so the marked passage's first line, or the note, or the card top, is clear of the sticky stack at this width. */
function landScroll(range: Range | null, note: HTMLElement | null, el: HTMLElement): void {
  const first = range && typeof range.getClientRects === 'function' ? range.getClientRects()[0] : undefined; // a test DOM has no layout for ranges
  const rect = first ?? (note ?? el).getBoundingClientRect();
  const scroller = scrollerOf(note ?? el);
  if (!scroller) return;
  const top = revealScrollTop({
    targetTop: rect.top, scrollerTop: scroller.getBoundingClientRect().top, scrollTop: Number.isFinite(scroller.scrollTop) ? scroller.scrollTop : 0,
    stickyBottom: stickyHeight(scroller), maxScroll: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
  });
  const behavior = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ top, behavior });
  else scroller.scrollTop = top;
}

function announce(text: string): void {
  let live = document.getElementById(LIVE_ID);
  if (!live) {
    live = document.createElement('div');
    live.id = LIVE_ID;
    live.className = 'sr-only';
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    document.body.appendChild(live);
  }
  live.textContent = '';
  window.setTimeout(() => { if (live) live.textContent = text; }, 30); // a changed text node is what a live region announces
}

const statementLabel = (el: HTMLElement): string => (el.querySelector('.stmt-label')?.textContent ?? '').replace(/^Statement\s*/, '').trim();

/** The range of the card text that best matches `passage`, or null (no passage, no match). */
function matchRange(body: HTMLElement, passage: string | undefined): Range | null {
  if (!passage) return null;
  const nodes = textNodesOf(body);
  const m = bestPassage(nodes.map(n => n.node.data).join(''), passage);
  return m ? rangeFor(nodes, m.start, m.end) : null;
}

/** Paints `range` with the Custom Highlight API; false when the browser has none. */
function paint(range: Range | null): boolean {
  const reg = registry();
  const Hl = highlightCtor();
  if (!range || !reg || !Hl) return false;
  reg.set(HIGHLIGHT_NAME, new Hl(range));
  return true;
}

function announcement(label: string, marked: boolean, found: boolean, passage: string | undefined): string {
  if (marked) return `Showing the passage in statement ${label}`;
  return passage && !found ? `Showing statement ${label}. The exact passage was not found.` : `Showing statement ${label}`;
}

/** Dismissal: Esc, a click, the reader's own scroll of 400px (from where it began), the card leaving the page. Returns the dismiss function. */
function armDismissal(el: HTMLElement, note: HTMLElement | null): () => void {
  const scroller = el.closest<HTMLElement>('.debate-scroll-content');
  // Only the reader's scroll counts: the landing scroll, however long it takes, and any later scroll the app makes (a view switch laying out) never do.
  // A wheel, a touch drag or a scroll key marks a gesture; the distance is measured from where the gesture began.
  let gestureAt = -Infinity;
  let baseline = 0;
  const gesture = () => {
    const now = performance.now();
    if (now - gestureAt > GESTURE_MS) baseline = scroller?.scrollTop ?? 0;
    gestureAt = now;
  };
  const onScroll = () => {
    if (scroller && performance.now() - gestureAt <= GESTURE_MS && Math.abs(scroller.scrollTop - baseline) > SCROLL_DISMISS_PX) dismiss();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') dismiss();
    else if (SCROLL_KEYS.has(e.key)) gesture();
  };
  const onDown = () => dismiss();
  const gone = new MutationObserver(() => { if (!el.isConnected) dismiss(); });
  function dismiss(): void {
    scroller?.removeEventListener('scroll', onScroll);
    scroller?.removeEventListener('wheel', gesture);
    scroller?.removeEventListener('touchmove', gesture);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
    gone.disconnect();
    registry()?.delete(HIGHLIGHT_NAME);
    note?.remove();
    el.classList.remove(LANDED_CLASS);
    if (active?.dismiss === dismiss) active = null;
  }
  scroller?.addEventListener('scroll', onScroll, { passive: true });
  scroller?.addEventListener('wheel', gesture, { passive: true });
  scroller?.addEventListener('touchmove', gesture, { passive: true });
  document.addEventListener('keydown', onKey, true);
  window.setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0); // not the click that started this reveal
  gone.observe(document.body, { childList: true, subtree: true });
  return dismiss;
}

function land(el: HTMLElement, passage: string | undefined): void {
  clearReveal();
  document.querySelectorAll(`.${LANDED_CLASS}`).forEach(other => other.classList.remove(LANDED_CLASS));
  const range = matchRange(el.querySelector<HTMLElement>('.debate-statement-content') ?? el, passage);
  const marked = paint(range);
  let note: HTMLElement | null = null;
  if (passage && !range) {
    note = document.createElement('p');
    note.className = 'debate-reveal-note';
    note.textContent = el.querySelector('.debate-read-more button[aria-expanded="false"]') ? NOT_FOUND_IN_VIEW : NOT_FOUND;
    el.prepend(note);
  }
  el.classList.add(LANDED_CLASS);
  landScroll(marked ? range : null, note, el);
  const header = el.querySelector<HTMLElement>('.debate-statement-header');
  if (header) { header.tabIndex = -1; header.focus({ preventScroll: true }); }
  announce(announcement(statementLabel(el), marked, !!range, passage));
  active = { dismiss: armDismissal(el, note) };
}

/** Show a statement, and the passage of it an item came from, in the Transcript. `passage` is the item's own text (a position, an argument, a claim). */
export function revealInTranscript({ entryId, passage, debateId }: { entryId: string; passage?: string; debateId?: string | null }): void {
  if (debateId) setTurnCollapsed(debateId, entryId, false);
  // From the Report this switches to the Transcript first; a frame later the opened card has laid out and its text can be measured.
  whenEntryMounted(entryId, el => window.requestAnimationFrame(() => land(el, passage?.trim() || undefined)));
}
