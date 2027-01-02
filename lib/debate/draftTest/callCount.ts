// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// How many AI calls a run of some parts takes (t/3795), for the counts shown before a run. Browser-safe.

import { ATTEMPTS, MAX_ROUNDS, MAX_ROUNDS_FIXED } from './runPart.js';
import type { DraftTest } from './types.js';

/** After a part's rounds: the summary and check (t/3793), the joining and marking calls (t/4009), each retried once. */
const LIST_CALLS = 4;

/**
 * Whether the app and the command write each suggested change as exact wording (t/4030), which is one more call for a part that can
 * change. Off until the screen that shows and accepts the wording exists; t/4031 turns it on and removes this switch.
 */
export const draftWording = { on: false };

const wordingCalls = (fixed?: boolean): number => (draftWording.on && !fixed ? 1 : 0);

/** The list and its wording, then each reader asked once why it holds what the list credits to it (t/3962). */
const afterRounds = (debaters: number, fixed?: boolean): number => LIST_CALLS + wordingCalls(fixed) + debaters;

const counts = (fewest: number, most: number): DraftCallCounts => ({ fewest, most, ceiling: ATTEMPTS * most });

function chosen(test: DraftTest, partIds: readonly string[]): DraftTest['parts'] {
  return test.parts.filter(p => partIds.includes(p.id));
}

const rounds = (fixed: boolean | undefined): number => (fixed ? MAX_ROUNDS_FIXED : MAX_ROUNDS);

export interface DraftCallCounts {
  /** One round that nobody objects in: no summary or check follows. */
  fewest: number;
  /** Every round, the summary and check, and every reader's reasons, with no reply asked for again. */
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
  const most = parts.reduce((sum, p) => sum + debaters * rounds(p.fixed) + afterRounds(debaters, p.fixed), 0);
  return counts(parts.length * debaters, most);
}

/** One added round of one part (t/3808), then the list rebuilt and the reasons asked again. */
export function draftFurtherCounts(debaters: number): DraftCallCounts {
  return counts(debaters + 1, debaters + afterRounds(debaters));
}

/** The problem list made again without a debate: the summary, the check, and the reasons. */
export function draftRelistCounts(debaters: number): DraftCallCounts {
  return counts(1, afterRounds(debaters));
}

/** Asking `readers` readers for their reasons on their own (t/3962). */
export function draftReasonsCounts(readers: number): DraftCallCounts {
  return counts(Math.min(1, readers), readers);
}

/** The first look: one call per debater for the whole draft (t/3791), counted apart from the parts. */
export function draftFirstLookCounts(debaters: number): DraftCallCounts {
  return { fewest: debaters, most: debaters, ceiling: ATTEMPTS * debaters };
}
