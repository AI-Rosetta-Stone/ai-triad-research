// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What each reader's answer is in a part's saved list (t/3962). Browser-safe.

import type { TranscriptEntry } from '../types/session.js';
import type { PartTurn } from './listing.js';
import type { DraftPart, DraftSortAnswer } from './types.js';

/**
 * By camp id. Only a first reading states a position, so it is that answer, raised to an objection when the reader first
 * had none and the list credits them with a debated problem. Built from the first round and the saved list, so a later
 * round the list does not yet include cannot change it.
 */
export function draftPositions(part: DraftPart, transcript: readonly TranscriptEntry[]): Record<string, DraftSortAnswer> {
  const out: Record<string, DraftSortAnswer> = {};
  for (const entry of transcript) {
    const turn = part.entry_ids.includes(entry.id) ? (entry.metadata?.draft as PartTurn | undefined) : undefined;
    if (turn?.round === 1 && turn.reply?.position) out[turn.camp] = turn.reply.position;
  }
  for (const problem of part.problems ?? []) {
    if (problem.from_wording) continue;
    for (const camp of problem.raised_by) if (!out[camp] || out[camp] === 'none') out[camp] = 'objection';
  }
  return out;
}
