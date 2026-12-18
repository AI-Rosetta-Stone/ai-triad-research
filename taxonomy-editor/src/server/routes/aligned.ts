// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2511 (t/2509 'Aligned' tab): GET /api/nodes/:id/aligned. A public read of the other camps' items one BDI item agrees with, exactly `AlignedRow[]` from lib's
 * `alignedItems` with its defaults (t/2509#3). The edges and the node index are held per topic by `alignedSource.ts`, so the 16.9 MB edges file is not parsed per request.
 *
 *   400  the id is not a safe id        404  the id is not an item of this topic        200  the rows (an empty array when nothing agrees)
 */

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { createAlignedSource } from '../alignedSource.js';
import * as fileIO from '../storage/fileIO.js';

const SAFE_NODE_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** A row's rationale is edge text the server did not write: cap what one response carries (Security p/246#104, non-blocking). */
export const ALIGNED_RATIONALE_MAX = 500;
function capRationale<T extends { rationale: string | null }>(row: T): T {
  if (row.rationale === null || row.rationale.length <= ALIGNED_RATIONALE_MAX) return row;
  const cut = row.rationale.slice(0, ALIGNED_RATIONALE_MAX);
  const last = cut.charCodeAt(cut.length - 1);
  return { ...row, rationale: last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut }; // never end on half of a surrogate pair (t/2570)
}

export function registerAlignedRoutes(r: Router, ctx: ServerCtx): void {
  const { get } = r;
  const source = createAlignedSource({
    readEdges: () => fileIO.readEdgesFileWithVersion(),
    readCampNodes: (fileStem) => fileIO.readTaxonomyFile(fileStem),
    warn: (message) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'aligned', level: 'warn', message }); },
  });

  get('/api/nodes/:id/aligned', async (req, res) => {
    const id = param(req, 'id', '/api/nodes/:id/aligned');
    if (!SAFE_NODE_ID.test(id)) { error(res, 'Invalid node id', 400); return; }
    try {
      const topic = await ctx.topic.current(); // one resolution per request (ADR-0004)
      // The readers above (`fileIO.readEdgesFileWithVersion`, `readTaxonomyFile`) are NOT topic-aware yet (t/2173): they read the DEFAULT topic's data root, while the source caches by
      // topic id. Serving them for another topic would show the default topic's edges under that topic's id (Security p/246#104, Second Opinion p/367#6). So: 404 for any other topic.
      if (topic.id !== ctx.defaultTopicId) { error(res, 'Node not found', 404); return; }
      const rows = await source.rowsFor(topic, id);
      if (rows === null) { error(res, 'Node not found', 404); return; }
      json(res, rows.map(capRationale));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'aligned', level: 'error', message: 'Aligned rows could not be computed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, 'Aligned items unavailable', 500);
    }
  });
}
