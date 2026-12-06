// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Which camps spoke in a debate (t/1306, t/1310). One shared helper for every debate-list producer
 * (the debate index, the desktop and web My lists, the community listing), so camps never become a
 * fifth copy of the turn_count filter.
 *
 * It looks only at the entries that count as turns (type 'statement' or 'opening', the same filter as
 * `turn_count` in debateIndex.ts), maps each debater speaker id to its camp (legacy character names
 * too, via migrateSpeakerId), ignores moderator, user, system and anything it does not recognise, and
 * returns the camps in the fixed order acc, saf, skp.
 */

import { migrateSpeakerId } from './types/phase.js';

/** The camp short ids used in list rows (the same ids as the Op-Ed camp tags). */
export type DebateCamp = 'acc' | 'saf' | 'skp';

/** The fixed display order. */
export const DEBATE_CAMP_ORDER: readonly DebateCamp[] = ['acc', 'saf', 'skp'];

const CAMP_BY_SPEAKER: Readonly<Record<string, DebateCamp>> = {
  accelerationist: 'acc',
  safetyist: 'saf',
  skeptic: 'skp',
};

/**
 * The camps that spoke, in the fixed order acc, saf, skp, without duplicates.
 * A non-array input, or a transcript with no debater turn, gives []. Never throws.
 */
export function campsFromTranscript(transcript: unknown): DebateCamp[] {
  if (!Array.isArray(transcript)) return [];
  const seen = new Set<DebateCamp>();
  for (const entry of transcript) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { type, speaker } = entry as { type?: unknown; speaker?: unknown };
    if (type !== 'statement' && type !== 'opening') continue;
    if (typeof speaker !== 'string') continue;
    const camp = CAMP_BY_SPEAKER[migrateSpeakerId(speaker)];
    if (camp) seen.add(camp);
  }
  return DEBATE_CAMP_ORDER.filter(c => seen.has(c));
}
