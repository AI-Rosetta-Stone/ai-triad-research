// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768: the debate's current view. The requested view is read from the history entry (?view=) on open and on Back / Forward within the place; a
// switch pushes an entry (pushView, a Back step). A missing or unknown ?view= is normalised with a replace (no Back step). The view is also held in state, so a
// history rewrite that drops the query (the nav subscriber rewrites a community debate's path) does not change the page.

import { useCallback, useEffect, useState } from 'react';
import { navHistory, pushView, replaceCurrentView } from '../../navigation';
import { parseView, resolveView, withView, type DebateView } from './debateViews';

export function useDebateView(debateId: string, hasReport: boolean): { view: DebateView; setView: (v: DebateView) => void } {
  const placeKey = `debate:${debateId}`;
  const [requested, setRequested] = useState<{ id: string; view: DebateView | null }>(() => ({ id: debateId, view: parseView(navHistory.current()?.path) }));
  // Another debate: start from its entry's query.
  const current = requested.id === debateId ? requested.view : parseView(navHistory.current()?.path);
  if (requested.id !== debateId) setRequested({ id: debateId, view: current });
  const view = resolveView(current, hasReport);

  // Back and Forward inside the place carry their own ?view=; an entry without one keeps the view shown.
  useEffect(() => navHistory.subscribe(entry => {
    if (entry.placeKey !== placeKey) return;
    const v = parseView(entry.path);
    if (v) setRequested({ id: debateId, view: v });
  }), [placeKey, debateId]);

  // Normalise a missing or unknown ?view= to the view shown (replace, never a Back step).
  useEffect(() => {
    const entry = navHistory.current();
    if (!entry || entry.placeKey !== placeKey || parseView(entry.path)) return;
    replaceCurrentView(withView(entry.path, view), placeKey);
  }, [placeKey, view]);

  const setView = useCallback((next: DebateView) => {
    if (next === 'report' && !hasReport) return;
    setRequested({ id: debateId, view: next });
    const entry = navHistory.current();
    if (entry && entry.placeKey === placeKey) pushView(withView(entry.path, next), placeKey);
  }, [debateId, placeKey, hasReport]);

  return { view, setView };
}
