// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1226 (t/1222; CL's display review, p/215#8): the harvest conflict's fallback label and description come from the
// disagreement's verbatim, which may be an array of spans. They are SAVED into the conflict, so they are plain text, not the
// quoted display form (formatVerbatim / previewVerbatim would put quote marks into saved data). Spans come from the one
// shared helper (lib/sourceIndex/verbatim.ts verbatimSpans); no .slice() of an array and no comma-join. A verbatim with no
// spans falls back to the point, as before.

import type { Verbatim } from '../../../../../lib/sourceIndex/types';
import { verbatimSpans } from '../../../../../lib/sourceIndex/verbatim';

export const HARVEST_LABEL_MAX = 60;

/** The first non-empty span, cut at 60 code points (a cut never splits a surrogate pair), with '…' only when it was cut. No quotes. */
export function harvestFallbackLabel(item: { verbatim?: Verbatim; point: string }): string {
  const [first] = verbatimSpans(item.verbatim);
  if (first === undefined) return item.point.slice(0, HARVEST_LABEL_MAX);
  const chars = Array.from(first);
  return chars.length <= HARVEST_LABEL_MAX ? first : `${chars.slice(0, HARVEST_LABEL_MAX).join('').trimEnd()}…`;
}

/** The non-empty spans as written, joined by ' ... ', no quotes. A single string comes out exactly as it did before arrays. */
export function harvestFallbackDescription(item: { verbatim?: Verbatim; point: string }): string {
  return verbatimSpans(item.verbatim).join(' ... ') || item.point;
}
