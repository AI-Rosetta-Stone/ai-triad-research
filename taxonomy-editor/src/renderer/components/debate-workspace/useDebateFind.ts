// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Find in debate (t/1322, Design spec t/1322#1). Moved out of DebateWorkspace.tsx and extended:
// - Opened from the More menu's 'Find in debate'. Ctrl/Cmd+F opens it only in the desktop app,
//   which has no built-in page find; on the web the browser's own find keeps the shortcut.
// - Case-insensitive plain text, starts at 2 characters, debounced 200 ms.
// - Going to a match shows it: a statement card that is collapsed opens (StatementCard's own
//   find rule), and a card on another view or on its Brief is switched to the full statement,
//   because the count is over the statement's full text. Then the match is scrolled to the centre
//   (clear of the sticky bars), with focus left in the input.
// - Esc / Close clears the query and returns focus to the More button.

import { useState, useEffect, useCallback, useMemo } from 'react';
import { isElectronMode } from '@bridge';
import type { useDebateStore } from '../../hooks/useDebateStore';
import { panelFindOffsets, type SynthesisTopData } from './SynthesisTop';
import { countOccurrences, lengthTier, modeOfTier, shownTier } from './utils';
import { scrollWithin } from '../../utils/scrollWithin';
import { useWhyCamps } from './whyGrounding';
import { VIEW_LABEL, type DebateView } from './debateViews';

type DWStore = ReturnType<typeof useDebateStore.getState>;

export const FIND_MIN_CHARS = 2;
export const FIND_DEBOUNCE_MS = 200;
/** Frames to wait for a switched card to render the current match before giving up on the scroll. */
const MAX_SCROLL_FRAMES = 20;
/** How long a card switched to its full statement takes to lay out (its flip animation) before the scroll. */
const SWITCH_SETTLE_MS = 450;

/** One transcript entry's slice of the global match numbering. */
interface EntryRange { entryId: string; start: number; count: number }

/** The count line and the live-region text: '3 of 12', or 'No matches' once a query is active. */
export function findCountText(query: string, current: number, total: number, paneLabel?: string): string {
  if (!query) return '';
  if (total === 0) return 'No matches';
  return paneLabel ? `${current + 1} of ${total} in ${paneLabel}` : `${current + 1} of ${total}`;
}

/** Another view that holds matches when the shown one holds none (docs/ux/debate-three-views.md §8). */
export interface FindElsewhere { view: DebateView; count: number }

/** The line under a find with no match in the shown view: where else it is, or nowhere. */
export function findElsewhereText(paneLabel: string, elsewhere: FindElsewhere | null): string {
  return elsewhere ? `No matches in ${paneLabel}. ${elsewhere.count} in ${VIEW_LABEL[elsewhere.view]}.` : 'No matches.';
}

/** The polite announcement for a count: '3 of 12 matches', 'No matches'. */
export function findAnnouncement(query: string, current: number, total: number): string {
  if (!query) return '';
  return total === 0 ? 'No matches' : `${current + 1} of ${total} matches`;
}

/** The effective query: the input once it has FIND_MIN_CHARS non-space characters, else ''. */
export function effectiveQuery(input: string): string {
  return input.trim().length >= FIND_MIN_CHARS ? input : '';
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The More button of the debate header, where focus returns when the bar closes. */
function focusMoreButton(): void {
  document.querySelector<HTMLButtonElement>('.debate-more-btn')?.focus();
}

export function useDebateFind(activeDebate: DWStore['activeDebate'], synthTop: SynthesisTopData | null, view: {
  defaultTier: DWStore['defaultDisplayTier'];
  setEntryDisplayTier: DWStore['setEntryDisplayTier'];
  /** t/1768: find searches the pane shown only: the Report's synthesis text, or the statements of Brief / Transcript. Default: the statements. */
  pane?: DebateView;
}) {
  const [findVisible, setFindVisible] = useState(false);
  const [findInput, setFindInput] = useState('');
  const [findQuery, setFindQuery] = useState('');
  const [findCurrentIndex, setFindCurrentIndex] = useState(0);
  // t/1699: the Why tab's text counts too (the same state the panel reads; the taxonomy lookup is read once).
  const why = useWhyCamps(synthTop ? activeDebate?.transcript : undefined);

  // Debounce the input into the query that drives counting and highlighting.
  useEffect(() => {
    const next = effectiveQuery(findInput);
    if (next === '') { setFindQuery(''); return; }
    const t = window.setTimeout(() => setFindQuery(next), FIND_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [findInput]);

  const pane = view.pane ?? 'brief';
  const { findTotal, findOffsets, ranges } = useMemo(() => {
    const offsets = new Map<string, number>();
    const rs: EntryRange[] = [];
    if (!findQuery || !activeDebate) return { findTotal: 0, findOffsets: offsets, ranges: rs };
    // t/1768: one pane at a time. The Report is the synthesis panel alone; Brief and Transcript are the statements (the synthesis entry is not shown there).
    if (pane === 'terms') return { findTotal: 0, findOffsets: offsets, ranges: rs };
    if (pane === 'report') return { findTotal: panelFindOffsets(synthTop, findQuery, why).total, findOffsets: offsets, ranges: rs };
    let total = 0;
    for (const entry of activeDebate.transcript) {
      if (synthTop && entry.id === synthTop.entry.id) continue;
      const count = countOccurrences(entry.content, findQuery);
      if (count > 0) { offsets.set(entry.id, total); rs.push({ entryId: entry.id, start: total, count }); total += count; }
    }
    return { findTotal: total, findOffsets: offsets, ranges: rs };
  }, [findQuery, activeDebate?.transcript, synthTop, why, pane]);

  // t/1768 §8: with no match in this view, the view that has them: the statements from the Report, else the Report.
  const findElsewhere = useMemo((): FindElsewhere | null => {
    if (!findQuery || !activeDebate || findTotal > 0) return null;
    if (pane === 'report') {
      const n = activeDebate.transcript.reduce((sum, e) => sum + (synthTop && e.id === synthTop.entry.id ? 0 : countOccurrences(e.content, findQuery)), 0);
      return n > 0 ? { view: 'transcript', count: n } : null;
    }
    const n = panelFindOffsets(synthTop, findQuery, why).total;
    return n > 0 ? { view: 'report', count: n } : null;
  }, [findQuery, findTotal, pane, activeDebate?.transcript, synthTop, why]);

  useEffect(() => { setFindCurrentIndex(0); }, [findQuery, findTotal]);

  // Show the current match: switch its card to the full statement when needed, then scroll to it.
  const { defaultTier, setEntryDisplayTier } = view;
  useEffect(() => {
    if (!findVisible || findTotal === 0) return;
    const range = ranges.find(r => findCurrentIndex >= r.start && findCurrentIndex < r.start + r.count);
    const entry = range && activeDebate?.transcript.find(e => e.id === range.entryId);
    let switched = false;
    if (entry && entry.type !== 'fact-check') {
      const tier = lengthTier(shownTier(entry.display_tier ?? defaultTier ?? 'brief'));
      if (tier !== 'detailed') { setEntryDisplayTier(entry.id, 'detailed'); switched = true; }
    }
    let frames = 0;
    let raf = 0;
    const tryScroll = () => {
      const el = document.querySelector(`[data-find-index="${findCurrentIndex}"]`);
      if (el) { scrollWithin(el, { block: 'center' }); return; }
      if (++frames < MAX_SCROLL_FRAMES) raf = window.requestAnimationFrame(tryScroll);
    };
    // A switched card grows (and flips) as it changes view; scrolling before it settles lands short of the match.
    const timer = window.setTimeout(() => { raf = window.requestAnimationFrame(tryScroll); }, switched ? SWITCH_SETTLE_MS : 0);
    return () => { window.clearTimeout(timer); window.cancelAnimationFrame(raf); };
    // ranges/activeDebate change only with the query or the transcript, which reset the index.
  }, [findCurrentIndex, findVisible, findQuery, findTotal]);

  // Ctrl/Cmd+F: desktop app only (t/1322: the browser's own find keeps the shortcut on the web).
  useEffect(() => {
    if (!isElectronMode()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        setFindVisible(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const findNext = useCallback(() => {
    if (findTotal === 0) return;
    setFindCurrentIndex(i => (i + 1) % findTotal);
  }, [findTotal]);

  const findPrev = useCallback(() => {
    if (findTotal === 0) return;
    setFindCurrentIndex(i => (i - 1 + findTotal) % findTotal);
  }, [findTotal]);

  const openFind = useCallback(() => setFindVisible(true), []);

  // Reopening starts empty; focus goes back to the More button the bar is opened from.
  const closeFind = useCallback(() => {
    setFindVisible(false);
    setFindInput('');
    setFindQuery('');
    focusMoreButton();
  }, []);

  // t/1322: while the debate's View is Why or How, say that the search reads the statement text.
  const searchingTextView = modeOfTier(shownTier(defaultTier ?? 'brief')) !== 'text';

  return {
    searchingTextView, findVisible, findInput, setFindInput, findQuery, findCurrentIndex, findTotal, findOffsets,
    findNext, findPrev, openFind, closeFind, findElsewhere,
  };
}
