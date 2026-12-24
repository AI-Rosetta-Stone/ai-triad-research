// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (t/2509, Design t/2514#2): the Aligned tab's data. Fetched when a BDI item opens (the tab is the default one), not when the tab is shown, so the tab label can carry the
// cross-camp count. The state is keyed to the item: a result for a node the reader has already left is dropped, and moving to another item starts from `loading` (no
// intermediate "empty" frame, Design t/2514#3).

import { useCallback, useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { AlignedRow } from '../../bridge/types';

export interface PossiblyRelated {
  status: 'loading' | 'ready' | 'error';
  rows: AlignedRow[];
  /** Rows in other camps; null until they have loaded (the tab label shows no count then). */
  crossCount: number | null;
  reload: () => void;
}

type Loaded = { nodeId: string; status: 'ready' | 'error'; rows: AlignedRow[] };

/** The tab's count: every row it lists, or none until they are loaded (t/3208). */
export function listedCount(related: Pick<PossiblyRelated, 'status' | 'rows'>): number | null {
  return related.status === 'ready' ? related.rows.length : null;
}

export function usePossiblyRelated(nodeId: string): PossiblyRelated {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.getAlignedItems(nodeId).then(
      rows => { if (!cancelled) setLoaded({ nodeId, status: 'ready', rows }); },
      err => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'prel-tab', level: 'error', message: 'Failed to load the aligned items', data: { nodeId },
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        if (!cancelled) setLoaded({ nodeId, status: 'error', rows: [] });
      },
    );
    return () => { cancelled = true; };
  }, [nodeId, attempt]);

  const reload = useCallback(() => { setLoaded(null); setAttempt(a => a + 1); }, []);
  const current = loaded && loaded.nodeId === nodeId ? loaded : null;
  if (!current) return { status: 'loading', rows: [], crossCount: null, reload };
  return { status: current.status, rows: current.rows, crossCount: current.status === 'ready' ? current.rows.filter(r => !r.sameCamp).length : null, reload };
}
