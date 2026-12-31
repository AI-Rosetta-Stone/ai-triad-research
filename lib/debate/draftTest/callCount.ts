// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// How many AI calls a run of some parts takes (t/3795), for the counts shown before a run. Browser-safe.

import { ATTEMPTS, MAX_ROUNDS, MAX_ROUNDS_FIXED } from './runPart.js';
import type { DraftTest } from './types.js';

/** After a part's rounds: one summary call and one check call (t/3793), each retried like a debater's reply. */
const AFTER_ROUNDS = 2;

function chosen(test: DraftTest, partIds: readonly string[]): DraftTest['parts'] {
  return test.parts.filter(p => partIds.includes(p.id));
}

const rounds = (fixed: boolean | undefined): number => (fixed ? MAX_ROUNDS_FIXED : MAX_ROUNDS);

export interface DraftCallCounts {
  /** One round that nobody objects in: no summary or check follows. */
  fewest: number;
  /** Every round plus the summary and check, with no reply asked for again. */
  most: number;
  /** The most calls possible, retries included. */
  ceiling: number;
}

/**
 * The counts for these parts. `debaters` is how many the debate has (two to five), never a constant. Ids that are not
 * parts of this draft are not counted.
 */
export function draftCallCounts(test: DraftTest, partIds: readonly string[], debaters: number): DraftCallCounts {
  const parts = chosen(test, partIds);
  const most = parts.reduce((sum, p) => sum + debaters * rounds(p.fixed) + AFTER_ROUNDS, 0);
  return { fewest: parts.length * debaters, most, ceiling: ATTEMPTS * most };
}

/** One added round of one part (t/3808), then the list rebuilt: the summary and, when it lists anything, the check. */
export function draftFurtherCounts(debaters: number): DraftCallCounts {
  const most = debaters + AFTER_ROUNDS;
  return { fewest: debaters + 1, most, ceiling: ATTEMPTS * most };
}

/** The first look: one call per debater for the whole draft (t/3791), counted apart from the parts. */
export function draftFirstLookCounts(debaters: number): DraftCallCounts {
  return { fewest: debaters, most: debaters, ceiling: ATTEMPTS * debaters };
}
