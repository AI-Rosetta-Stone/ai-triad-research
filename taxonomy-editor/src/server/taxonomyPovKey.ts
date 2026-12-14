// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S1 (t/1295) then S2: the one path-to-POV-key helper (it was two private copies, routes/sync.ts for node-conflicts and server.ts for
// broadcastTaxonomyUpdate, the client toast labels of Phase 5F / t/652). From S2 the set of names comes from the topic context, passed in as a
// REQUIRED argument: the taxonomy file of each camp, the situations file and its fallback, taken from the manifest. For the built-in AI pack that is
// accelerationist, safetyist, skeptic, situations and cross-cutting, exactly the fixed set it replaces.

import type { TopicContext } from '../../../lib/topic/context.js';

/** The key (file name without .json) of every taxonomy file the topic declares. */
function taxonomyFileKeys(topic: TopicContext): Set<string> {
  const { camps, situations } = topic.manifest;
  const files = [...camps.map((c) => c.taxonomyFile), situations.file, ...(situations.fallbackFile === undefined ? [] : [situations.fallbackFile])];
  return new Set(files.map((f) => f.slice(0, -'.json'.length)));
}

/** Map a committed file path to its POV key, or null if it isn't a taxonomy file of this topic. */
export function povKeyForPath(p: string, topic: TopicContext): string | null {
  const base = p.split('/').pop() ?? p;
  if (!base.endsWith('.json')) return null;
  const key = base.slice(0, -'.json'.length);
  return taxonomyFileKeys(topic).has(key) ? key : null;
}
