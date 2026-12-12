// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S1 (t/1295): the one path-to-POV-key helper. It was two private copies, routes/sync.ts (node-conflicts) and server.ts
// (broadcastTaxonomyUpdate, the client toast labels of Phase 5F / t/652). Behaviour is unchanged; the topic context replaces the
// fixed name set in the next slice (t/1969 S2).

/** The POV/taxonomy file keys a committed path can map to (legacy shape: three camps plus the two situations names). */
const TAXONOMY_POV_FILES = new Set(['accelerationist', 'safetyist', 'skeptic', 'cross-cutting', 'situations']);

/** Map a committed file path to its POV key, or null if it isn't a taxonomy POV file. */
export function povKeyForPath(p: string): string | null {
  const base = p.split('/').pop() ?? p;
  if (!base.endsWith('.json')) return null;
  const key = base.slice(0, -'.json'.length);
  return TAXONOMY_POV_FILES.has(key) ? key : null;
}
