// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4005 (Design t/3998, part 3): what the one list of problems shows, read from the saved draft. No rendering.

import { draftPositions } from '@lib/debate/draftTest/positions';
import { passageName as namedAt } from '@lib/debate/draftTest/passageName';
import { wordsIn } from '@lib/debate/draftTest/quote';
import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { countWord, readerAnswerLost, type numberedProblems } from './draftDebateModel';
import { changedSinceRead, joinNames } from './draftProblemScreenModel';
import { isHardWrapped } from './draftReflow';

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

const states = (rows: readonly { part: DraftPart; problem: DraftProblem }[]) => rows.map(r => problemState(r.part, r.problem));
const countOf = (all: readonly ProblemState[], ...wanted: ProblemState[]) => all.filter(s => wanted.includes(s)).length;

/** "1 changed, 1 kept, 1 set aside", leaving out what there is none of. */
const decisions = (all: readonly ProblemState[]): string[] => ([
  [countOf(all, 'untested', 'retested'), 'changed'], [countOf(all, 'kept'), 'kept'], [countOf(all, 'aside'), 'set aside'],
] as const).flatMap(([n, word]) => (n > 0 ? [`${n} ${word}`] : []));

const notTested = (all: readonly ProblemState[]): string => {
  const n = countOf(all, 'untested');
  return n > 0 ? ` ${n} ${n === 1 ? 'change' : 'changes'} not tested yet.` : '';
};

/** "3 of 29 decided: 1 changed, 1 kept, 1 set aside." The rows are the problems and the wording notes. */
export function progressLine(rows: readonly { part: DraftPart; problem: DraftProblem }[]): string {
  const all = states(rows);
  const made = decisions(all);
  return `${all.length - countOf(all, 'open')} of ${all.length} decided${made.length > 0 ? `: ${made.join(', ')}` : ''}.${notTested(all)}`;
}

/** The last screen's counts, over the same rows the list counts. */
export function decidedLine(rows: readonly { part: DraftPart; problem: DraftProblem }[]): string {
  const all = states(rows);
  const open = countOf(all, 'open');
  // An untested change stays under "Still open", so the line says why that count is higher than "not decided".
  return `${[...decisions(all), ...(open > 0 ? [`${open} not decided`] : [])].join(', ')}.${notTested(all)}`;
}

const some = (n: number, one: string) => (n > 0 ? `${n} ${one}${n === 1 ? '' : 's'}` : '');

/** "27 problems and 2 wording notes": a note is not counted as a problem (D-333). Empty when there is neither. */
export const countedItems = (problems: number, notes: number): string => [some(problems, 'problem'), some(notes, 'wording note')].filter(Boolean).join(' and ');

/** What says where to start. Nothing when every problem, or none, was raised by more than one critic. */
export function startLine(rows: readonly Numbered[], cannotWork = 0, cannotNotes = 0): string {
  const more = rows.filter(r => r.problem.raised_by.length > 1).length;
  const counted = more === 0 || more === rows.length ? '' : `${more} of them ${more === 1 ? 'was' : 'were'} raised by more than one critic.`;
  // t/4005: what can't work as written replaces "start with those".
  const cannot = countedItems(cannotWork, cannotNotes);
  if (cannot) return [counted, `${cannot} can’t work as written. Start ${cannotWork + cannotNotes === 1 ? 'there' : 'with those'}.`].filter(Boolean).join(' ');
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

/** Noted while reading, never debated: "Wording note 1". */
export const wordingNotes = (draft: DraftTest): WordingNote[] =>
  draft.parts.flatMap(part => (part.problems ?? []).filter(p => p.from_wording).map(problem => ({ part, problem })))
    .map((note, i) => ({ label: `Wording note ${i + 1}`, at: i, ...note }));

export interface Screen { at: number; part: DraftPart; problem: DraftProblem }

/** The problems and wording notes in the order the list shows them: what can't work as written, the groups, the other
 *  notes. `at` is a row's place on the problem screen, which holds the problems and then the notes. */
export function screenOrder(problems: readonly Numbered[], notes: readonly WordingNote[]): Screen[] {
  const row = (r: Numbered): Screen => ({ at: r.number - 1, part: r.part, problem: r.problem });
  const note = (n: WordingNote): Screen => ({ at: problems.length + n.at, part: n.part, problem: n.problem });
  return [
    ...problems.filter(r => r.problem.cannot_work).map(row), ...notes.filter(n => n.problem.cannot_work).map(note),
    ...raisedGroups(problems.filter(r => !r.problem.cannot_work)).flatMap(g => g.rows).map(row),
    ...notes.filter(n => !n.problem.cannot_work).map(note),
  ];
}

const isOpen = (screen: Screen): boolean => problemState(screen.part, screen.problem) === 'open';

export const firstOpen = (order: readonly Screen[]): number | undefined => order.find(isOpen)?.at;

/** Where `at` stands in the list's order, what is on each side of it, and the next one not decided, wrapping to the top. */
export function placeIn(order: readonly Screen[], at: number) {
  const pos = order.findIndex(screen => screen.at === at);
  return {
    pos,
    previous: order[pos - 1]?.at,
    next: order[pos + 1]?.at,
    nextOpen: firstOpen([...order.slice(pos + 1), ...order.slice(0, pos)]),
  };
}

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

const LOST = ['', ' One answer lost.', ' Two answers lost.', ' Three answers lost.'];

/** t/4033: who raised a problem and who agreed when asked, as one sentence; the two stay apart in it (D-379). A list saved
 *  before critics were asked about each other's problems says only who raised it. No count of critics who agree. */
export function raisedLine(part: DraftPart, problem: DraftProblem, camps: readonly { id: string }[], transcript: readonly TranscriptEntry[], label: (id: string) => string): string {
  const others = camps.map(c => c.id).filter(id => !problem.raised_by.includes(id));
  if (camps.length > 2 && others.length === 0) return `Raised by all ${countWord(camps.length)} critics.`;
  const raised = `Raised by ${joinNames(problem.raised_by.map(label))}`;
  // The critic was asked about this problem and no reply of its could be used.
  const answerLost = (id: string) => problem.stand?.[id] === undefined && problem.why?.[id] === 'unread';
  if (!problem.stand && !others.some(answerLost)) return `${raised}.`;
  const agreed = others.filter(id => problem.stand?.[id] !== undefined && problem.stand[id] !== 'none');
  const unheard = others.filter(id => problem.stand?.[id] === undefined);
  const lost = unheard.filter(id => answerLost(id) || readerAnswerLost(part, id, transcript)).length;
  return `${raised}${restOf(problem, others, agreed, unheard.length === lost, label)}.${LOST[lost] ?? ''}`;
}

/** What follows the names of who raised it. "Nobody else" and "did not agree" only when they are true. */
function restOf(problem: DraftProblem, others: readonly string[], agreed: readonly string[], allHeard: boolean, label: (id: string) => string): string {
  if (agreed.length > 0) return `, and ${joinNames(agreed.map(label))} agreed`;
  // With every other answer lost, nobody was heard, so neither can be said.
  const declined = others.filter(id => problem.stand?.[id] === 'none');
  if (!allHeard || declined.length === 0) return '';
  return problem.raised_by.length === 1 ? ', but nobody else agreed' : `, but ${joinNames(declined.map(label))} did not agree`;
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

/** Whether the passage is a hard-wrapped one, decided once, from its text before the author's first change: a long line
 *  they type into it must not turn line joining off (t/4014#8). */
export const wrappedAsWritten = (draft: Pick<DraftTest, 'changes'>, part: DraftPart): boolean =>
  isHardWrapped(draft.changes?.find(c => c.part_id === part.id)?.before ?? part.text);

export interface EarlierWording { text: string; label: string }

/** The wording this problem's passage had, once it no longer has it: before the author's change, else what the critics read. */
export function earlierWording(draft: DraftTest, part: DraftPart, problem: DraftProblem): EarlierWording | undefined {
  const changes = (draft.changes ?? []).filter(c => c.part_id === part.id);
  // While a change is untested: what the critics read, so a second save does not hide the first (t/4014#8). Once it is
  // tested again: the text before this problem's first change since the reading before that one.
  const mine = problem.answer?.kind === 'changed' ? changes.filter(c => c.problem_id === problem.id) : [];
  const own = mine.find(c => c.run === mine[mine.length - 1].run)?.before;
  const untested = part.debated_text !== undefined && part.debated_text !== part.text;
  const text = untested ? part.debated_text : own ?? part.debated_text;
  if (text === undefined || text === part.text) return undefined;
  return { text, label: changes.length > 0 ? 'It said before:' : 'The critics read:' };
}

/** "Sec. 101" of "Sec. 101: Open data". */
export const shortName = (name: string): string => name.split(': ')[0];

export interface ChangedPassage { partId: string; name: string }

/** The passages whose words are no longer what they were before the author's first change to them. */
export function changedPassages(draft: DraftTest): ChangedPassage[] {
  return draft.parts.flatMap(part => {
    const first = (draft.changes ?? []).find(c => c.part_id === part.id);
    return first && first.before !== part.text ? [{ partId: part.id, name: shortName(passageName(draft, part)) }] : [];
  });
}
