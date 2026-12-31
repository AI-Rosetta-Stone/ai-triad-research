// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// 'Debate this further' (t/3808): one more later round on a part whose debate has ended, with the same prompt and the
// part's whole list. The host then calls summarizePart and checkPart to rebuild the list. Browser-safe.

import { ActionableError } from '../errors.js';
import type { TranscriptEntry } from '../types/session.js';
import { listing, type PartTurn } from './listing.js';
import { runPart, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftTest } from './types.js';

const turnsOfPart = (part: DraftPart, transcript: readonly TranscriptEntry[]): PartTurn[] =>
  transcript.filter(e => part.entry_ids.includes(e.id)).flatMap(e => (e.metadata?.draft ? [e.metadata.draft as PartTurn] : []));

/** A proposed change no other viewpoint has answered yet, or one whose latest answer from some viewpoint is an objection. */
function openChange(turns: readonly PartTurn[]): boolean {
  return listing(turns).fixes.some(fix => {
    const latest = new Map<string, boolean>();
    for (const turn of turns) {
      for (const v of turn.reply?.verdicts ?? []) if (v.on === fix.id && turn.camp !== fix.by) latest.set(turn.camp, v.agrees);
    }
    return latest.size === 0 || [...latest.values()].includes(false);
  });
}

/**
 * Whether the button is offered: the part has finished, its list is up to date, its text is what was debated, it can
 * change, and something about a proposed change is still open.
 */
export function canDebateFurther(part: DraftPart, transcript: readonly TranscriptEntry[]): boolean {
  return part.state === 'done' && !part.list_stale && !part.fixed && part.debated_fixed !== true && part.debated_text === part.text
    && openChange(turnsOfPart(part, transcript));
}

/**
 * Runs one more round. A round that is stopped, or that nobody answers, leaves the part `stopped` with its list as it
 * was, and `runPart` finishes that round when the author continues.
 */
export async function debateFurther(
  test: DraftTest, partId: string, transcript: readonly TranscriptEntry[], deps: RunPartDeps,
): Promise<{ test: DraftTest; added: TranscriptEntry[] }> {
  const part = test.parts.find(p => p.id === partId);
  if (!part || !canDebateFurther(part, transcript)) {
    throw new ActionableError({
      goal: 'Debate a part further', problem: part ? `${partId} has no finished debate with anything left open.` : `There is no part ${partId}.`,
      location: 'lib/debate/draftTest/further.ts', nextSteps: ['Offer the button only when canDebateFurther says so.'],
    });
  }
  const last = Math.max(...turnsOfPart(part, transcript).map(t => t.round));
  const again: DraftPart = { ...part, state: 'stopped', further_round: last + 1 };
  return runPart({ ...test, parts: test.parts.map(p => (p.id === partId ? again : p)) }, partId, transcript, deps);
}
