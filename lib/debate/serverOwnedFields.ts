// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * SERVER-OWNED fields of a debate (t/2243, t/2247, TL review of #7492; t/2252 round titles). Only server-side code writes them: the lead-image pick
 * (`lead_image`, `lead_image_attempt`) and the round-titles pass (`round_titles`, `round_titles_attempt`). No client request may set, change or remove
 * them, and no client save of an older copy may erase them. One list and one carry-over rule, shared by every writer of a whole debate (hosted
 * `saveDebateSession`, the PUT and PATCH routes, the delta merge, the desktop main process), so they cannot disagree.
 *
 * Pure and browser-safe: no I/O.
 */

/** Top-level fields of a debate session that only the server writes. */
export const SERVER_OWNED_DEBATE_FIELDS = ['lead_image', 'lead_image_attempt', 'round_titles', 'round_titles_attempt'] as const;

/** The only keys a delta's `meta` may carry (DebateSessionMeta). Anything else in `meta` is ignored. */
export const DELTA_META_KEYS = ['title', 'updated_at', 'phase'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The session to write: `incoming` without the server-owned fields, plus the STORED values of those fields where the stored debate has them.
 * Returns a new object; neither argument is changed. An `incoming` that is not an object is returned as it is (the save refuses it).
 * `stored` is the debate as it is stored when the write happens (read under the versioned write), or null/undefined for a new debate.
 */
export function keepStoredServerOwnedFields<T>(incoming: T, stored: unknown): T {
  if (!isRecord(incoming)) return incoming;
  const out: Record<string, unknown> = { ...incoming };
  for (const field of SERVER_OWNED_DEBATE_FIELDS) {
    delete out[field];
    if (isRecord(stored) && stored[field] !== undefined) out[field] = stored[field];
  }
  return out as T;
}

/**
 * A client delta without anything a client may not write: the server-owned fields in its `changedFields` overlay, and every `meta` key outside
 * DELTA_META_KEYS. Mutates `delta` (the request's own parsed body) and returns it. The merge (`applyDebateDelta`) enforces the same rule again on its result.
 */
export function dropServerOwnedFromDelta<T extends { changedFields?: unknown; meta?: unknown }>(delta: T): T {
  if (!isRecord(delta)) return delta;
  if (isRecord(delta.changedFields)) for (const field of SERVER_OWNED_DEBATE_FIELDS) delete delta.changedFields[field];
  if (isRecord(delta.meta)) {
    const meta = delta.meta;
    for (const key of Object.keys(meta)) if (!(DELTA_META_KEYS as readonly string[]).includes(key)) delete meta[key];
  }
  return delta;
}

/** `dropServerOwnedFromDelta` on a copy: the delta and its `changedFields` and `meta` are not changed. */
export function withoutServerOwnedFields<T extends { changedFields?: unknown; meta?: unknown }>(delta: T): T {
  const copy: T = { ...delta };
  if (isRecord(copy.changedFields)) copy.changedFields = { ...copy.changedFields };
  if (isRecord(copy.meta)) copy.meta = { ...copy.meta };
  return dropServerOwnedFromDelta(copy);
}
