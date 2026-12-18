// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import { log } from '../logger.js';
import { type InquiryResult } from '../../../../lib/inquiry/index.js';


// ── Desktop Ask validation (t/4612, t/4744) ──

// A node ref is any object carrying a string `nodeId`. Every nodeId site in lib/inquiry/schema.ts
// (NodeRefSchema, SituationRefSchema) is an array element, so pruning removes array entries.
function isNodeRef(v: unknown): v is { nodeId: string } {
  return typeof v === 'object' && v !== null && typeof (v as { nodeId?: unknown }).nodeId === 'string';
}

/**
 * Every nodeId anywhere in `value` (B3). Generic rather than per-path, so a nodeId site added to
 * the schema later is still seen. Iterative, not recursive: the payload is client-supplied and its
 * passthrough objects (e.g. `grounding`) can nest arbitrarily, which would overflow a recursive walk.
 */
export function collectAllNodeIds(value: unknown): string[] {
  const ids = new Set<string>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null) continue;
    if (isNodeRef(v)) ids.add(v.nodeId);
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push(child);
  }
  return [...ids];
}

export type NodeRefPruneResult =
  | { ok: true; result: InquiryResult; droppedRefs: string[] }
  /** Every ref was unknown (route maps to 400), or an unknown ref sat outside an array and so
   *  could not be removed (fail closed rather than store it). */
  | { ok: false; reason: 'all_refs_unknown' | 'unprunable_ref'; droppedRefs: string[] };

/**
 * Remove every node ref whose nodeId isn't in `known` from a client-supplied result (B2, F1 D3).
 * Works on a copy; the input is untouched. Entries that merely contain refs (camp verdicts,
 * convergences) are kept with their `nodes` filtered: their text isn't a taxonomy claim.
 */
export function pruneUnknownNodeRefs(result: InquiryResult, known: ReadonlySet<string>): NodeRefPruneResult {
  const allIds = collectAllNodeIds(result);
  const droppedRefs = allIds.filter(id => !known.has(id));
  if (allIds.length > 0 && droppedRefs.length === allIds.length) {
    return { ok: false, reason: 'all_refs_unknown', droppedRefs };
  }
  if (droppedRefs.length === 0) return { ok: true, result: structuredClone(result), droppedRefs };

  // One WARN per payload, not per ref: a hostile payload can carry thousands of refs.
  log.server.warn({ count: droppedRefs.length, sample: droppedRefs.slice(0, 20) },
    'Desktop Ask: pruning unknown nodeIds (F1 D3)');

  const pruned = structuredClone(result);
  const stack: unknown[] = [pruned];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== 'object' || v === null) continue;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) {
        const item: unknown = v[i];
        if (isNodeRef(item) && !known.has(item.nodeId)) v.splice(i, 1);
      }
    }
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push(child);
  }

  // Defence in depth: an unknown ref that wasn't an array element survived. Don't store it.
  if (collectAllNodeIds(pruned).some(id => !known.has(id))) {
    return { ok: false, reason: 'unprunable_ref', droppedRefs };
  }
  return { ok: true, result: pruned, droppedRefs };
}
