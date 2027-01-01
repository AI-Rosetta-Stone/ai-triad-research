// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What each reader's answer is in a part's saved list (t/3962). Browser-safe.

import type { TranscriptEntry } from '../types/session.js';
import type { PartTurn } from './listing.js';
import type { DraftPart, DraftSortAnswer } from './types.js';

/** The readers the saved list credits with a debated problem they still hold. */
function holders(part: DraftPart): string[] {
  return (part.problems ?? []).filter(p => !p.from_wording).flatMap(p => p.raised_by.filter(camp => p.why?.[camp] !== 'dropped'));
}

/**
 * By camp id. Only a first reading states a position, so it is that answer, raised to an objection when the reader first
 * had none and the list credits them with a debated problem that they have not since said they do not hold (the reasons
 * call). Built from the first round and the saved list, so a later round the list does not yet include cannot change it.
 */
export function draftPositions(part: DraftPart, transcript: readonly TranscriptEntry[]): Record<string, DraftSortAnswer> {
  const out: Record<string, DraftSortAnswer> = {};
  for (const entry of transcript) {
    const turn = part.entry_ids.includes(entry.id) ? (entry.metadata?.draft as PartTurn | undefined) : undefined;
    if (turn?.round === 1 && turn.reply?.position) out[turn.camp] = turn.reply.position;
  }
  for (const camp of holders(part)) if (!out[camp] || out[camp] === 'none') out[camp] = 'objection';
  return out;
}
