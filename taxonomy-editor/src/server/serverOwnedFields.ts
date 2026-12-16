// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2247 (TL p/16#1135, Security's ruling on t/2243#10): `lead_image` and `lead_image_attempt` of a debate are SERVER-OWNED; t/2293 (TL t/2252#5)
 * adds `round_titles` and `round_titles_attempt` under the same rule (their only writer is the round titles route / the desktop handler). Only the synthesis
 * phase writes them, after the image has been fetched and stored; no client request may set, change or remove them. A client that sent them
 * could otherwise point the record at another debate's file, claim a licence, or name a source that never was searched.
 *
 * So a client write (PUT /api/debates, PATCH /api/debates/:id) is treated like this:
 *  - what the client SENT for these fields is dropped, whatever it is;
 *  - what is STORED for them is kept: a full PUT writes the stored values back, and a delta never touches them (the merge keeps the stored session).
 * Server code that writes a debate (the synthesis phase) calls fileIO directly and is not affected.
 */

/** Top-level fields of a debate session that only the server writes. */
export const SERVER_OWNED_DEBATE_FIELDS = ['lead_image', 'lead_image_attempt', 'round_titles', 'round_titles_attempt'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The session a PUT may write: the client's body without the server-owned fields, plus the STORED values of those fields when there are any.
 * Returns a new object; the body and the stored session are not changed. A body that is not an object is returned as it is (the save refuses it).
 */
export function keepStoredServerOwnedFields<T>(clientBody: T, stored: unknown): T {
  if (!isRecord(clientBody)) return clientBody;
  const out: Record<string, unknown> = { ...clientBody };
  for (const field of SERVER_OWNED_DEBATE_FIELDS) {
    delete out[field];
    if (isRecord(stored) && stored[field] !== undefined) out[field] = stored[field];
  }
  return out as T;
}

/**
 * A PATCH delta without the server-owned fields in its `changedFields` overlay. Mutates `delta` (the request's own parsed body) and returns it.
 * The merge of a delta into the stored session keeps every field the delta does not name, so the stored values stay.
 */
export function dropServerOwnedFromDelta<T extends { changedFields?: unknown }>(delta: T): T {
  if (isRecord(delta) && isRecord(delta.changedFields)) {
    for (const field of SERVER_OWNED_DEBATE_FIELDS) delete delta.changedFields[field];
  }
  return delta;
}
