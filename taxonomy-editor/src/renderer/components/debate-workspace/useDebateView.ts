// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768: the debate's current view. The requested view is read from the history entry (?view=) on open and on Back / Forward within the place; a
// switch pushes an entry (pushView, a Back step). A missing or unknown ?view= is normalised with a replace (no Back step). The view is also held in state, so a
// history rewrite that drops the query (the nav subscriber rewrites a community debate's path) does not change the page.

import { useCallback, useEffect, useState } from 'react';
import { navHistory, pushView, replaceCurrentView } from '../../navigation';
import { parseView, resolveView, withView, type DebateView } from './debateViews';
import { warnFallback } from './fallbackWarn';

export function useDebateView(debateId: string, hasReport: boolean, hasTerms = false): { view: DebateView; setView: (v: DebateView) => void } {
  const placeKey = `debate:${debateId}`;
  const [requested, setRequested] = useState<{ id: string; view: DebateView | null }>(() => ({ id: debateId, view: parseView(navHistory.current()?.path) }));
  // Another debate: start from its entry's query.
  const current = requested.id === debateId ? requested.view : parseView(navHistory.current()?.path);
  if (requested.id !== debateId) setRequested({ id: debateId, view: current });
  const view = resolveView(current, hasReport, hasTerms);

  // Back and Forward inside the place carry their own ?view=; an entry without one keeps the view shown.
  useEffect(() => navHistory.subscribe(entry => {
    if (entry.placeKey !== placeKey) return;
    const v = parseView(entry.path);
    if (v) setRequested({ id: debateId, view: v });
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
    setRequested({ id: debateId, view: next });
    const entry = navHistory.current();
    if (entry && entry.placeKey === placeKey) pushView(withView(entry.path, next), placeKey);
  }, [debateId, placeKey, hasReport, hasTerms]);

  return { view, setView };
}
