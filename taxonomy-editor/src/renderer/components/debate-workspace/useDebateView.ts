// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768: the debate's current view. The requested view is read from the history entry (?view=) on open and on Back / Forward within the place; a
// switch pushes an entry (pushView, a Back step). A missing or unknown ?view= is normalised with a replace (no Back step). The view is also held in state, so a
// history rewrite that drops the query (the nav subscriber rewrites a community debate's path) does not change the page.

import { useCallback, useEffect, useState } from 'react';
import { navHistory, pushView, replaceCurrentView } from '../../navigation';
import { parseView, parseHow, parseAt, parseEntry, parseTab, resolveView, withView, withHow, withEntry, type DebateView } from './debateViews';
import { warnFallback } from './fallbackWarn';

export interface HowRequest { item: string | null; at: string | null; entry?: string | null; tab?: string | null }

export function useDebateView(debateId: string, hasReport: boolean, hasTerms = false, hasEvidence = true): { view: DebateView; setView: (v: DebateView) => void; how: HowRequest; setHow: (item: string, at?: string) => void; normaliseHow: (item: string) => void;
  /** t/1850: open a transcript entry in How (details) (a push), return to the list (a push), keep the entry's tab (a replace), drop an unknown entry (a replace). */
  openEntry: (entryId: string | null) => void; setEntryTab: (tab: string) => void; normaliseEntry: () => void } {
  const placeKey = `debate:${debateId}`;
  const [requested, setRequested] = useState<{ id: string; view: DebateView | null }>(() => ({ id: debateId, view: parseView(navHistory.current()?.path) }));
  // Another debate: start from its entry's query.
  const current = requested.id === debateId ? requested.view : parseView(navHistory.current()?.path);
  if (requested.id !== debateId) setRequested({ id: debateId, view: current });
  const view = resolveView(current, hasReport, hasTerms, hasEvidence);

  // t/1812: the How (details) item (?how=, ?at=) is read from the current entry; the entry is the one source, so Back and Forward restore it.
  const [howTick, setHowTick] = useState(0);
  const entryNow = navHistory.current();
  const how: HowRequest = entryNow && entryNow.placeKey === placeKey ? { item: parseHow(entryNow.path), at: parseAt(entryNow.path), entry: parseEntry(entryNow.path), tab: parseTab(entryNow.path) } : { item: null, at: null, entry: null, tab: null };
  void howTick;

  // Back and Forward inside the place carry their own ?view=; an entry without one keeps the view shown.
  useEffect(() => navHistory.subscribe(entry => {
    if (entry.placeKey !== placeKey) return;
    const v = parseView(entry.path);
    if (v) setRequested({ id: debateId, view: v });
    setHowTick(t => t + 1);
  }), [placeKey, debateId]);

  // Normalise the entry's ?view= to the view shown (replace, never a Back step): a missing or unknown value, and a Report asked for with no synthesis (the
  // Brief is shown). The requested view follows, so a synthesis arriving later never switches the page (t/1765 spec §3, §5).
  useEffect(() => {
    const entry = navHistory.current();
    if (!entry || entry.placeKey !== placeKey) return;
    const written = parseView(entry.path);
    if (written === view) return;
    if (written) warnFallback('useDebateView', 'ViewFallback', `?view=${written} is not available here; showing ${view}`);
    else if (new URLSearchParams(entry.path.split('?')[1] ?? '').has('view')) warnFallback('useDebateView', 'UnknownView', `unknown ?view= value replaced by ${view}`);
    replaceCurrentView(withView(entry.path, view), placeKey);
    setRequested(r => (r.id === debateId && r.view !== view ? { id: debateId, view } : r));
  }, [placeKey, debateId, view]);

  const setView = useCallback((next: DebateView) => {
    if (next === 'report' && !hasReport) return;
    if (next === 'terms' && !hasTerms) return;
    if (next === 'evidence' && !hasEvidence) return;
    setRequested({ id: debateId, view: next });
    const entry = navHistory.current();
    if (entry && entry.placeKey === placeKey) pushView(withView(entry.path, next), placeKey);
  }, [debateId, placeKey, hasReport, hasTerms, hasEvidence]);

  /** Open a How (details) item; the first open from another view and a change of item each earn a Back step. */
  const setHow = useCallback((item: string, at?: string) => {
    setRequested({ id: debateId, view: 'how' });
    const entry = navHistory.current();
    if (entry && entry.placeKey === placeKey) pushView(withHow(entry.path, item, at), placeKey);
    setHowTick(t => t + 1);
  }, [debateId, placeKey]);

  /** An unknown ?how= value is replaced by the theory page (a replace, no Back step). */
  const normaliseHow = useCallback((item: string) => {
    const entry = navHistory.current();
    if (!entry || entry.placeKey !== placeKey) return;
    replaceCurrentView(withHow(entry.path, item), placeKey);
    setHowTick(t => t + 1);
  }, [placeKey]);

  const openEntry = useCallback((entryId: string | null) => {
    setRequested({ id: debateId, view: 'how' });
    const entry = navHistory.current();
    if (entry && entry.placeKey === placeKey) pushView(withEntry(entry.path, entryId), placeKey);
    setHowTick(t => t + 1);
  }, [debateId, placeKey]);

  const setEntryTab = useCallback((tab: string) => {
    const entry = navHistory.current();
    if (!entry || entry.placeKey !== placeKey) return;
    const id = parseEntry(entry.path);
    if (id) replaceCurrentView(withEntry(entry.path, id, tab), placeKey);
    setHowTick(t => t + 1);
  }, [placeKey]);

  const normaliseEntry = useCallback(() => {
    const entry = navHistory.current();
    if (!entry || entry.placeKey !== placeKey) return;
    // An entry that cannot be shown (not in the transcript, or on another item): the item's own page, with a replace.
    replaceCurrentView(withHow(entry.path, parseHow(entry.path) ?? 'theory'), placeKey);
    setHowTick(t => t + 1);
  }, [placeKey]);

  return { view, setView, how, setHow, normaliseHow, openEntry, setEntryTab, normaliseEntry };
}
