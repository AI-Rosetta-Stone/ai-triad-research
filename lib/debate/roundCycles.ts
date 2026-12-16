// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2253 / t/2252: the one rule for "Round N" in a debate transcript, shared by the outline (renderer) and the
// round-title step (lib/debate). Pure and browser-safe: no imports, no I/O.
//
// A round is a speaker cycle over the debate-type entries (`statement`, `cross_respond`): it starts at the first
// debate entry after the opening, and a new round starts when a speaker repeats within the current one. Other
// entry types (system, fact-check, intervention, ...) never start or end a round. Rounds count from 1 and
// restart from 1 if an opening entry is followed by debate entries again.

/** The fields of a transcript entry the rule reads. */
export interface RoundEntry {
  id: string;
  type: string;
  speaker?: string | null;
}

export interface RoundStart {
  /** 1-based round number, as the outline labels it ("Round 3"). */
  round: number;
  /** The id of the round's FIRST entry (the outline's anchor, and the key a round title is stored under). */
  entryId: string;
  /** Ids of every debate entry in the round, in order. */
  entryIds: string[];
}

const DEBATE_TYPES: ReadonlySet<string> = new Set(['statement', 'cross_respond']);

/** The rounds of a transcript, in order. Empty when it has no debate entries. */
export function roundCycles(transcript: readonly RoundEntry[]): RoundStart[] {
  const rounds: RoundStart[] = [];
  let section: 'opening' | 'debate' | null = null;
  let speakers = new Set<string>();
  let round = 0;
  let current: RoundStart | null = null;
  for (const entry of transcript) {
    if (entry.type === 'opening') {
      section = 'opening';
    } else if (DEBATE_TYPES.has(entry.type)) {
      if (section !== 'debate') {
        section = 'debate';
        speakers = new Set();
        round = 0;
      }
      const speaker = entry.speaker ?? '';
      if (speaker && speakers.has(speaker)) speakers = new Set();
      if (speakers.size === 0) {
        round += 1;
        current = { round, entryId: entry.id, entryIds: [] };
        rounds.push(current);
      }
      if (speaker) speakers.add(speaker);
      current?.entryIds.push(entry.id);
    }
  }
  return rounds;
}
