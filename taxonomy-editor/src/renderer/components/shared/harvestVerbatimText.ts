// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1226 (t/1222): the harvest conflict's fallback label and description come from the disagreement's verbatim, which may be an
// array of spans. They go through the one shared helper (lib/sourceIndex/verbatim.ts): never a .slice() or a comma-join of the
// array. A verbatim with no spans falls back to the point, as before.

import type { Verbatim } from '../../../../../lib/sourceIndex/types';
import { formatVerbatim, previewVerbatim } from '../../../../../lib/sourceIndex/verbatim';

export const HARVEST_LABEL_MAX = 60;

export function harvestFallbackLabel(item: { verbatim?: Verbatim; point: string }): string {
  return previewVerbatim(item.verbatim, HARVEST_LABEL_MAX) || item.point.slice(0, HARVEST_LABEL_MAX);
}

export function harvestFallbackDescription(item: { verbatim?: Verbatim; point: string }): string {
  return formatVerbatim(item.verbatim) || item.point;
}
