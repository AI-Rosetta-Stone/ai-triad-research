// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (t/2509, the Aligned tab): the web bridge's read of one BDI item's aligned items, `GET /api/nodes/:id/aligned` (TaxonomyServer, t/2511). The route answers 404 for an id
// it does not know; that reads as "nothing aligned", not as a failure (TL t/2509#3). Kept out of web-bridge.ts (its size and complexity budgets) and given `get` so it can be tested.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { AlignedRow } from './types';

type Get = <T>(path: string) => Promise<T>;

/** The aligned rows for `nodeId`; `[]` when the server does not know the id (404). Any other failure is thrown for the caller to show. */
export async function fetchAlignedItems(nodeId: string, get: Get): Promise<AlignedRow[]> {
  try {
    return await get<AlignedRow[]>(`/api/nodes/${encodeURIComponent(nodeId)}/aligned`);
  } catch (err) {
    if ((err as { httpStatus?: number }).httpStatus !== 404) throw err;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'aligned-tab', level: 'warn', message: 'Aligned items: the server does not know this node (404), showing none',
      data: { nodeId }, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return [];
  }
}
