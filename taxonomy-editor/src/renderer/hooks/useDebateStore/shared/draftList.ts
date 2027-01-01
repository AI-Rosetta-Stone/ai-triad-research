// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3808: what a finished part's problem list still needs. The store's run and the draft screen read the same rule.

import type { DraftEarlier, DraftPart } from '@lib/debate/draftTest/types';

/** `stale`: written before the latest round. `unchecked`: the second reader left no mark; a list made only of wording
 *  notes has nothing to check. Null when nothing is left to do. */
export function listShortfall(part: DraftPart): 'missing' | 'stale' | 'unchecked' | null {
  if (!part.problems) return 'missing';
  if (part.list_stale) return 'stale';
  return !part.checked_by && part.problems.some(p => !p.from_wording) ? 'unchecked' : null;
}

/** The part was debated as it now reads, so a run carries on from that debate instead of paying for another. */
export function debatedAsItIs(part: DraftPart): boolean {
  return part.state === 'done' && part.debated_text === part.text && (part.debated_fixed === true) === (part.fixed === true);
}

/** t/3963: whether running the agenda has anything to do for this part: not finished, not listed, its text changed since
 *  its debate, or its list still short of something the debate it already had can supply. */
export function needsRun(part: DraftPart): boolean {
  if (part.state !== 'done' || !part.problems) return true;
  if (part.debated_text !== undefined && part.debated_text !== part.text) return true;
  return !!listShortfall(part) && debatedAsItIs(part);
}

/** t/3962: the last finished result, to show while a part with no current list is debated again. */
export function lastResult(part: DraftPart): DraftEarlier | undefined {
  return [...(part.earlier ?? [])].reverse().find(e => e.result);
}
