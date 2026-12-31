// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3808: what a finished part's problem list still needs. The store's run and the draft screen read the same rule.

import type { DraftPart } from '@lib/debate/draftTest/types';

/** `stale`: written before the latest round. `unchecked`: the second reader left no mark; a list made only of wording
 *  notes has nothing to check. Null when nothing is left to do. */
export function listShortfall(part: DraftPart): 'missing' | 'stale' | 'unchecked' | null {
  if (!part.problems) return 'missing';
  if (part.list_stale) return 'stale';
  return !part.checked_by && part.problems.some(p => !p.from_wording) ? 'unchecked' : null;
}
