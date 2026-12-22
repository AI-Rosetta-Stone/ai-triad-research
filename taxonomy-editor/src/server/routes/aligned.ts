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
import { json, error, param, statusForError } from '../httpKit.js';
import { isAnonymousUser } from '../security/userContext.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { createAlignedSource } from '../alignedSource.js';
import * as fileIO from '../storage/fileIO.js';
import { readTaxonomyFileFor, readEdgesFileWithVersionFor, type TopicReadScope } from '../storage/topicPackReaders.js';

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
  // t/2569 (t/2170 slice 2 A): the DEFAULT topic keeps reading through fileIO's process-wide backend, byte for byte as before; any other topic reads through ITS OWN
  // backend from the registry (a repo-less topic: a filesystem backend at its dataRoot; a repo topic: its own GitHub backend) with the topic-aware pack readers, so a topic
  // never sees another topic's edges or camp files.
  const isDefault = (context: { id: string }): boolean => context.id === ctx.defaultTopicId;
  const scopeOf = async (context: TopicReadScope['ctx']): Promise<TopicReadScope> => ({ backend: (await ctx.topicBackends.get(context.id)).backend, ctx: context });
  const source = createAlignedSource({
    readEdges: async (context) => (isDefault(context) ? fileIO.readEdgesFileWithVersion() : readEdgesFileWithVersionFor(await scopeOf(context))),
    readCampNodes: async (context, camp) => (isDefault(context) ? fileIO.readTaxonomyFile(camp.fileStem) : readTaxonomyFileFor(await scopeOf(context), camp.key)),
    warn: (message) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'aligned', level: 'warn', message }); },
  });

  get('/api/nodes/:id/aligned', async (req, res) => {
    const id = param(req, 'id', '/api/nodes/:id/aligned');
    if (!SAFE_NODE_ID.test(id)) { error(res, 'Invalid node id', 400); return; }
    try {
      const topic = await ctx.topic.forRequest(); // one resolution per request (ADR-0004); t/2170 B2 group 3b: the request topic
      // A NON-default topic is served to an anonymous caller only when its site entry says `anonymousReading` (default false): the same 404 as an unknown topic, so a gated topic is not
      // probeable (Security p/93#532). Which signed-in users may read a gated topic is t/2170's topic-gating call, not this route's.
      if (!isDefault(topic) && isAnonymousUser() && !ctx.topicAllowsAnonymousReading(topic.id)) { error(res, 'Unknown topic', 404); return; }
      const rows = await source.rowsFor(topic, id);
      if (rows === null) { error(res, 'Node not found', 404); return; }
      json(res, rows.map(capRationale));
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'aligned', level: 'error', message: 'Aligned rows could not be computed',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      error(res, 'Aligned items unavailable', statusForError(err)); // t/2738: a transient backend failure is the 503 it is, not a 500
    }
  });
}
