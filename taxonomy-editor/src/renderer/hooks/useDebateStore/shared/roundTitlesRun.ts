// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2294 (t/2252): the renderer's trigger of the round-titles pass, like leadImageRun.ts. Once per debate, after its first synthesis is saved, and only when
// the debate has a concluding entry and neither `round_titles` nor `round_titles_attempt` (lib `roundTitlesDue`, the one rule for desktop and hosted), this asks
// main/the server to write the titles (`api.runDebateRoundTitles`, which takes the debate id and nothing else; the usage and model are resolved there, never
// here) and merges the answer into the CURRENT debate if it is still the same one, then saves, so the next save carries both fields. Fire and forget: it
// never blocks or fails the synthesis; a failure is a WARN and changes nothing. A published community copy is skipped.
import { isDraftDebate } from '../../../bridge/draftConfinement';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { roundTitlesDue } from '@lib/debate/roundTitles';

/** Debates this window has already asked for (once per debate); a failed ask is not retried until the debate is reopened. */
const asked = new Set<string>();

/** Test hook. */
export function __resetRoundTitlesAskedForTests(): void { asked.clear(); }

/** The pass is wanted: this debate is open, not a community copy, due by the lib's rule, and not asked for already. */
function pickWanted(state: any, debateId: string): boolean {
  const debate = state.activeDebate;
  // t/3823: not asked for a draft debate; the call would send it to another company.
  if (state.communityReadOnly || !debate || debate.id !== debateId || isDraftDebate(debate)) return false;
  if (!Array.isArray(debate.transcript) || !roundTitlesDue(debate)) return false;
  return !asked.has(debateId);
}

/** The debate with the answer merged in: the titles only when there are some, the attempt always. */
function mergeAnswer(debate: any, answer: { round_titles?: unknown; round_titles_attempt: unknown }): any {
  return { ...debate, ...(answer.round_titles ? { round_titles: answer.round_titles } : {}), round_titles_attempt: answer.round_titles_attempt };
}

/**
 * Ask for the round titles of the active debate and merge the answer. Call without awaiting after the synthesis save. Never throws.
 */
export async function runRoundTitles(get: () => any, set: (partial: any) => void, debateId: string): Promise<void> {
  try {
    if (!pickWanted(get(), debateId)) return;
    asked.add(debateId);
    const answer = await api.runDebateRoundTitles(debateId);
    if (!answer) return;
    // The CURRENT debate, not the copy captured when the call started: the user may have switched debates, or the transcript moved on.
    const current = get().activeDebate;
    if (!current || current.id !== debateId) return;
    set({ activeDebate: mergeAnswer(current, answer) });
    await get().saveDebate('roundTitles');
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn', message: 'Round titles: Non-critical, the rounds keep their numbers only', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    console.warn('[RoundTitles] Non-critical failure:', err);
  }
}
