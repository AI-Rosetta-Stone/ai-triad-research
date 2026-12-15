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
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

/** The camp short ids used in list rows (the same ids as the Op-Ed camp tags). */
export type DebateCamp = 'acc' | 'saf' | 'skp';

/**
 * The fixed display order of the built-in AI topic's camps, read from it (the declared order). The element TYPE stays the three ids (type-level, phase 3).
 * @deprecated [topic-wrapper] A legacy export for current importers (t/1967 AC2); use ctx.camps.
 */
export const DEBATE_CAMP_ORDER: readonly DebateCamp[] = BUILTIN_AI_CONTEXT.camps.map(c => c.prefix) as DebateCamp[];

/**
 * The camps of `ctx` that spoke, as their camp ids (prefixes) in the topic's declared order, without duplicates.
 * A non-array input, or a transcript with no debater turn, gives []. Never throws.
 */
export function campsFromTranscriptIn(ctx: TopicContext, transcript: unknown): string[] {
  if (!Array.isArray(transcript)) return [];
  const seen = new Set<string>();
  for (const entry of transcript) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { type, speaker } = entry as { type?: unknown; speaker?: unknown };
    if (type !== 'statement' && type !== 'opening') continue;
    if (typeof speaker !== 'string') continue;
    const camp = ctx.campByKey(migrateSpeakerId(speaker))?.prefix;
    if (camp) seen.add(camp);
  }
  return ctx.camps.map(c => c.prefix).filter(p => seen.has(p));
}

/** The camps that spoke, in the fixed order acc, saf, skp, without duplicates. @deprecated [topic-wrapper] Reads the built-in AI context; use campsFromTranscriptIn(ctx, transcript). */
export function campsFromTranscript(transcript: unknown): DebateCamp[] {
  return campsFromTranscriptIn(BUILTIN_AI_CONTEXT, transcript) as DebateCamp[];
}
