// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4005 (Design t/3998, part 3): what the one list of problems shows, read from the saved draft. No rendering.

import { draftPositions } from '@lib/debate/draftTest/positions';
import { passageName as namedAt } from '@lib/debate/draftTest/passageName';
import { wordsIn } from '@lib/debate/draftTest/quote';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { readerAnswerLost, type numberedProblems } from './draftDebateModel';
import { changedSinceRead } from './draftProblemScreenModel';

export type Numbered = ReturnType<typeof numberedProblems>[number];

/** The draft's own label and heading where it has one, else "Passage 3" (t/4003). */
export const passageName = (draft: DraftTest, part: DraftPart): string => namedAt(draft.parts, draft.parts.indexOf(part));

export type ProblemState = 'open' | 'kept' | 'aside' | 'untested' | 'retested';

export const STATE_WORDS: Record<ProblemState, string> = {
  open: 'Not decided',
  kept: '✓ Closed: you kept your wording',
  aside: '✓ Closed: set aside, not a problem',
  untested: 'Changed, not tested yet',
  retested: 'Changed and retested',
};

/** The saved answer, never whether the problem was looked at. */
export function problemState(part: DraftPart, problem: DraftProblem): ProblemState {
  const kind = problem.answer?.kind;
  if (!kind) return 'open';
  if (kind === 'kept') return 'kept';
  if (kind === 'not_a_problem') return 'aside';
  return part.debated_text === part.text ? 'retested' : 'untested';
}

export const isClosed = (state: ProblemState): boolean => state === 'kept' || state === 'aside';

/** "2 of 15 problems decided · 2 closed · 0 changed, not tested". */
export function progressLine(rows: readonly Numbered[]): string {
  const states = rows.map(r => problemState(r.part, r.problem));
  const decided = states.filter(s => s !== 'open').length;
  return `${decided} of ${rows.length} ${rows.length === 1 ? 'problem' : 'problems'} decided · ${states.filter(isClosed).length} closed · ${states.filter(s => s === 'untested').length} changed, not tested`;
}

/** The last screen's counts, over the same problems the list counts. */
export function decidedLine(rows: readonly Numbered[]): string {
  const states = rows.map(r => problemState(r.part, r.problem));
  const count = (...wanted: ProblemState[]) => states.filter(s => wanted.includes(s)).length;
  return `${count('untested', 'retested')} changed · ${count('kept')} kept · ${count('aside')} set aside · ${count('open')} not decided`;
}

/** What says where to start. Nothing when every problem, or none, was raised by more than one critic. */
export function startLine(rows: readonly Numbered[], cannotWork = 0): string {
  const more = rows.filter(r => r.problem.raised_by.length > 1).length;
  const counted = more === 0 || more === rows.length ? '' : `${more} of them ${more === 1 ? 'was' : 'were'} raised by more than one critic.`;
  // t/4005: what can't work as written replaces "start with those".
  if (cannotWork > 0) return [counted, `${cannotWork} can’t work as written. Start ${cannotWork === 1 ? 'there' : 'with those'}.`].filter(Boolean).join(' ');
  return counted && `${counted} Start with ${more === 1 ? 'that one' : 'those'}.`;
}

const GROUP_TITLES = ['Raised by one', 'Raised by two', 'Raised by all three'];

/** The list by how many critics raised each, keeping the numbers' order. */
export function raisedGroups(rows: readonly Numbered[]): { title: string; rows: Numbered[] }[] {
  const size = (row: Numbered) => Math.min(Math.max(row.problem.raised_by.length, 1), GROUP_TITLES.length);
  return [3, 2, 1].flatMap(n => {
    const mine = rows.filter(row => size(row) === n);
    return mine.length > 0 ? [{ title: GROUP_TITLES[n - 1], rows: mine }] : [];
  });
}

/** `at` is its place among all the wording notes. */
export interface WordingNote { label: string; at: number; part: DraftPart; problem: DraftProblem }

/** Noted while reading, never debated: W1, W2. */
export const wordingNotes = (draft: DraftTest): WordingNote[] =>
  draft.parts.flatMap(part => (part.problems ?? []).filter(p => p.from_wording).map(problem => ({ part, problem })))
    .map((note, i) => ({ label: `W${i + 1}`, at: i, ...note }));

const AROUND = 90;

export interface Excerpt { before: string; quote: string; after: string }

/** The quote in the words around it, cut at a word and marked "…". The quote alone once the passage no longer holds it. */
export function excerptOf(text: string, quote: string): Excerpt {
  const held = wordsIn(text, quote);
  if (!held) return { before: '', quote, after: '' };
  const at = text.indexOf(held);
  const end = at + held.length;
  const from = at > AROUND ? text.indexOf(' ', at - AROUND) + 1 : 0;
  const next = text.indexOf(' ', end + AROUND);
  const to = next < 0 ? text.length : next;
  return { before: `${from > 0 ? '… ' : ''}${text.slice(from, at)}`, quote: held, after: `${text.slice(end, to)}${to < text.length ? ' …' : ''}` };
}

const LOST = ['', 'one answer lost', 'two answers lost', 'three answers lost'];

/** The line under "Raised by": who agreed when asked, and how many answers were lost. Empty on a list saved before
 *  critics were asked about each other's problems. No count of critics who agree. */
export function askedLine(part: DraftPart, problem: DraftProblem, camps: readonly { id: string }[], transcript: readonly TranscriptEntry[], label: (id: string) => string): string {
  const others = camps.map(c => c.id).filter(id => !problem.raised_by.includes(id));
  // The critic was asked about this problem and no reply of its could be used.
  const answerLost = (id: string) => problem.stand?.[id] === undefined && problem.why?.[id] === 'unread';
  if (!problem.stand && !others.some(answerLost)) return '';
  const agreed = others.filter(id => problem.stand?.[id] !== undefined && problem.stand[id] !== 'none');
  const unheard = others.filter(id => problem.stand?.[id] === undefined);
  const lost = unheard.filter(id => answerLost(id) || readerAnswerLost(part, id, transcript)).length;
  // "Nobody else" only when every other critic gave an answer or lost one.
  const nobody = others.length > 0 && unheard.length === lost ? 'Nobody else agreed when asked' : '';
  return [agreed.length > 0 ? `Agreed when asked: ${agreed.map(label).join(', ')}` : nobody, LOST[lost] ?? ''].filter(Boolean).join(' · ');
}

/** Every critic read this passage as it is now and said it has no objection, and nothing is listed for it. */
export function isQuiet(draft: DraftTest, part: DraftPart, camps: readonly { id: string }[], transcript: readonly TranscriptEntry[]): boolean {
  if (part.state !== 'done' || changedSinceRead(draft).includes(part) || part.unlisted_opposition?.length || part.problems?.some(p => !p.from_wording)) return false;
  const positions = draftPositions(part, transcript);
  return camps.every(c => positions[c.id] === 'none');
}

/** The line under the list for the passages every critic read and none objected to. */
export function quietLine(draft: DraftTest, camps: readonly { id: string }[], transcript: readonly TranscriptEntry[]): string {
  const names = draft.parts.filter(part => isQuiet(draft, part, camps, transcript)).map(part => passageName(draft, part));
  if (names.length === 0) return '';
  return `${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`} had no objections.`;
}

const BLANK_LINE = /\n[ \t]*\n/g;

/** The whole paragraph holding `words`, never cut mid-sentence; all of `text`, unmarked, once it holds them no longer. */
export function paragraphOf(text: string, words: string): Excerpt {
  const held = wordsIn(text, words);
  if (!held) return { before: text, quote: '', after: '' };
  const at = text.indexOf(held);
  const end = at + held.length;
  const breaks = [...text.matchAll(BLANK_LINE)];
  const last = breaks.filter(b => b.index + b[0].length <= at).pop();
  const next = breaks.find(b => b.index >= end);
  return { before: text.slice(last ? last.index + last[0].length : 0, at), quote: held, after: text.slice(end, next ? next.index : text.length) };
}

export interface EarlierWording { text: string; label: string }

/** The wording this problem's passage had, once it no longer has it: before the author's change, else what the critics read. */
export function earlierWording(draft: DraftTest, part: DraftPart, problem: DraftProblem): EarlierWording | undefined {
  const changes = (draft.changes ?? []).filter(c => c.part_id === part.id);
  const own = problem.answer?.kind === 'changed' ? [...changes].reverse().find(c => c.problem_id === problem.id)?.before : undefined;
  const text = own ?? part.debated_text;
  if (text === undefined || text === part.text) return undefined;
  return { text, label: changes.length > 0 ? 'It said before:' : 'The critics read:' };
}
