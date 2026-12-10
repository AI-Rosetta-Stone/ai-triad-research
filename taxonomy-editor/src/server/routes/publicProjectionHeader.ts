// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1832 (TL t/1832#9): when a public debate is served with taxonomy references left out because the published-taxonomy lookup was
// down, the response says so in a header, so a monitor or a reader's client can see it without parsing the body.
//   read:injection_manifest   this READ omitted the manifests (item.projection_degraded, never stored)
//   stored:manifest, stored:trace_refs   this item was PUBLISHED while the lookup was down (item.public_additions_degraded, t/1838 re-derives it)
// The /health field publicProjectionLookupFailures counts failed lookups per process (community/debatePublicAdditions.ts).

export const PROJECTION_DEGRADED_HEADER = 'X-Projection-Degraded';

const READ_TOKENS: ReadonlySet<string> = new Set(['injection_manifest']);
const STORED_TOKENS: ReadonlySet<string> = new Set(['manifest', 'trace_refs']);

/** The header value for a served item, or undefined when nothing was left out. Builds the value from fixed tokens only, never from item text. */
export function projectionDegradedHeader(item: unknown): string | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const rec = item as Record<string, unknown>;
  const tokens: string[] = [];
  if (Array.isArray(rec.projection_degraded)) {
    for (const t of rec.projection_degraded) if (typeof t === 'string' && READ_TOKENS.has(t)) tokens.push(`read:${t}`);
  }
  const stored = rec.public_additions_degraded;
  if (stored && typeof stored === 'object') { // an array has no token-named keys, so it adds nothing
    for (const k of Object.keys(stored)) if (STORED_TOKENS.has(k)) tokens.push(`stored:${k}`);
  }
  return tokens.length > 0 ? tokens.join(', ') : undefined;
}
