// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2336 (Design docs/ux/debate-round-headings.md): the text of the heading above each round's first card, keyed by that entry's id. The number is the
// outline's own (lib/debate/roundCycles, the rule the outline uses), the title comes from the same map as the outline (roundTitleMap), so the two cannot
// disagree. A debate with no stored title gets no headings at all; in a debate with at least one, an untitled round shows `Round N` alone.

import { roundCycles } from '@lib/debate/roundCycles';

export function roundHeadingMap(
  transcript: readonly { id: string; type: string; speaker?: string | null }[],
  titles: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (titles.size === 0) return out;
  for (const r of roundCycles(transcript)) {
    const title = titles.get(r.entryId);
    out.set(r.entryId, title ? `Round ${r.round}: ${title}` : `Round ${r.round}`);
  }
  return out;
}
