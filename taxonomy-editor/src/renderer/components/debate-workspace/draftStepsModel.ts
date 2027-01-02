// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3991: the saved AI calls (t/3990) behind each card of the debate page, and what the app's own steps did. No rendering.

import type { DraftPart } from '@lib/debate/draftTest/types';
import type { DraftCallRecord, StoredDraftCall } from '@lib/debate/types/diagnostics';

/** The tries of one call, oldest first. A label says whose, where a step made more than one call. */
export interface CallGroup { camp?: string; calls: StoredDraftCall[] }

type Step = DraftCallRecord['step'];

const ofPart = (calls: readonly StoredDraftCall[], step: Step, part: DraftPart): StoredDraftCall[] =>
  calls.filter(c => c.step === step && c.part_id === part.id && (c.run ?? 0) === (part.run ?? 0));

/** The run an earlier result's calls were made in; none of them is known when no turn of it was used. */
export const runOf = (calls: readonly StoredDraftCall[], entryIds: readonly string[]): number =>
  calls.find(c => c.entry_id !== undefined && entryIds.includes(c.entry_id))?.run ?? -1;

/** One reader's tries in one round. The try that became the turn names its run, so an older run's calls stay apart. */
export function turnCalls(calls: readonly StoredDraftCall[], part: DraftPart, turn: { id: string; camp: string; round: number }): StoredDraftCall[] {
  const run = calls.find(c => c.entry_id === turn.id)?.run ?? part.run ?? 0;
  return calls.filter(c => c.step === 'turn' && c.part_id === part.id && (c.run ?? 0) === run && c.round === turn.round && c.camp === turn.camp);
}

/** A step of the app's on one section, one group per reader it asked about. */
export function stepCalls(calls: readonly StoredDraftCall[], step: 'summary' | 'check' | 'why', part: DraftPart): CallGroup[] {
  return byCamp(ofPart(calls, step, part));
}

/** The first look reads the whole draft once for each reader, so its calls belong to every section. */
export const firstLookCalls = (calls: readonly StoredDraftCall[]): CallGroup[] => byCamp(calls.filter(c => c.step === 'first_look'));

function byCamp(calls: StoredDraftCall[]): CallGroup[] {
  return [...new Set(calls.map(c => c.camp))].map(camp => ({ camp, calls: calls.filter(c => c.camp === camp) }));
}

/** Sections that have been debated, which are the ones the page can show. */
export const debatedSections = <T extends { turns: readonly unknown[] }>(sections: readonly T[]): T[] => sections.filter(s => s.turns.length > 0);

// The three lines the app writes at the head of a first answer (reply.ts), in section words, and what each says.
const OPENINGS: readonly [string, string][] = [
  ['I object to this section.', 'Objects'],
  ['I would accept this section only on a condition.', 'Accepts on a condition'],
  ['No objection to this section.', 'No objection'],
];

/** The app's opening line goes to the card's header, so the text starts at the reader's own words. It stays where
 *  nothing follows it. */
export function splitOpening(text: string): { says?: string; rest: string } {
  for (const [line, says] of OPENINGS) {
    if (text.startsWith(`${line}\n\n`)) return { says, rest: text.slice(line.length + 2) };
  }
  return { rest: text };
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What the list step made: the problems the readers raised. A wording note is not one (D-333). */
export function listStatement(part: DraftPart): string {
  if (!part.problems) return 'No list was saved for this passage.';
  const n = part.problems.filter(p => !p.from_wording).length;
  return n === 0 ? 'No problem was listed from the critics’ answers.' : `${plural(n, 'problem')} listed from the critics’ objections.`;
}

export function checkStatement(part: DraftPart): string {
  if (!part.checked_by) return 'The second check did not finish, so the list is unchecked.';
  const removed = Object.values(part.checked_by.dropped ?? {}).reduce((sum, n) => sum + (n ?? 0), 0);
  if (removed > 0) return `A second model read the list and removed ${plural(removed, 'item')} that the answers did not support.`;
  return 'A second model read the list and removed nothing.';
}

/** Whether the readers were asked why, as far as the saved state shows. */
export const askedWhy = (part: DraftPart, calls: readonly StoredDraftCall[]): boolean =>
  ofPart(calls, 'why', part).length > 0 || (part.problems ?? []).some(p => p.why && Object.keys(p.why).length > 0);

const ANSWER: Record<string, string> = { objection: 'objects', condition: 'sets a condition', none: 'has no objection' };

/** What each reader answered about this section on first reading. */
export function firstLookLines(part: DraftPart, label: (camp: string) => string): string[] {
  return Object.entries(part.sort ?? {}).map(([camp, answer]) => {
    const needs = part.sort_needs?.[camp];
    return `The ${label(camp)} ${ANSWER[answer] ?? answer}${needs ? `: ${needs}` : '.'}`;
  });
}
