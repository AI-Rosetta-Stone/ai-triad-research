// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3796 (spec 4.2): what the Problems to fix list shows, counted from the saved parts. The list is in the author's agenda order, with no severity score.

import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { listShortfall } from '../../hooks/useDebateStore/shared/draftList';

export interface ProblemEntry {
  part: DraftPart;
  /** The part's number in the draft (1-based): what every screen calls it. */
  partNumber: number;
  problem: DraftProblem;
  /** Within its part, counted over all its problems, so setting one aside renumbers nothing. */
  number: number;
  of: number;
  /** The part's text differs from the text that was debated. */
  textChanged: boolean;
}

export interface ProblemsView {
  open: ProblemEntry[];
  setAside: ProblemEntry[];
  /** Numbers of the parts being debated: their problems appear when they finish. */
  running: number[];
  /** One sentence that counts what was found and what is untested, so a short list cannot read as a clean draft. */
  summary: string;
}

const textChanged = (part: DraftPart): boolean => part.debated_text !== undefined && part.debated_text !== part.text;

/** Parts in agenda order, then the ones the author took off (their problems, if debated earlier, stay listed). */
function inAgendaOrder(draft: DraftTest): DraftPart[] {
  const byId = new Map(draft.parts.map(p => [p.id, p]));
  const onAgenda = draft.agenda.map(id => byId.get(id)).filter((p): p is DraftPart => !!p);
  return [...onAgenda, ...draft.parts.filter(p => !draft.agenda.includes(p.id))];
}

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** t/3793: viewpoints that still oppose a debated part although no listed problem carries their objection, in Design's words (p/14#908).
 *  Null = none. `subject` is how the sentence names the part. */
export function unlistedLine(part: DraftPart, campLabel: (id: string) => string, subject: 'this part' | 'it'): string | null {
  const camps = part.state === 'done' ? (part.unlisted_opposition ?? []).map(campLabel) : [];
  if (camps.length === 0) return null;
  const names = camps.length === 1 ? camps[0] : `${camps.slice(0, -1).join(', ')} and ${camps[camps.length - 1]}`;
  // t/3839: an edited part keeps the objection, said of the text that was debated. Dropping it would read as resolved.
  if (textChanged(part)) return `${names} opposed the earlier text of ${subject}, and no listed problem said why.`;
  return `${names} still ${camps.length === 1 ? 'opposes' : 'oppose'} ${subject}, but no listed problem says why.`;
}

export const NO_PROBLEM_LISTED = 'No problem listed.';

/** Design's words (p/14#912): on the part itself, and where parts are listed together. */
export const UNCHECKED_PART = 'This part was not double-checked by a second AI.';
const UNCHECKED_LISTED = 'ot double-checked by a second AI.';

/** t/3871: Design's words (p/25#1960) for a list that is missing, or written before the latest round. */
export const MISSING_PART = 'The debate finished, but its problem list could not be made.';
export const STALE_PART = 'This list is from before the latest debate of this part.';
const MISSING_LISTED = 'no problem list.';
const STALE_LISTED = 'list is from before the latest debate.';

/** A line that is shown in the warning style, on a part or in a list of parts. */
export const isWarningLine = (line: string): boolean =>
  line === MISSING_PART || line === STALE_PART || [UNCHECKED_LISTED, MISSING_LISTED, STALE_LISTED].some(end => line.endsWith(end)) || line === UNCHECKED_PART;

/** What a finished part's list still needs, by the store's own rule; nothing for a part that has not finished. */
export const shortfallOf = (part: DraftPart): ReturnType<typeof listShortfall> => (part.state === 'done' ? listShortfall(part) : null);

/** What each part's list must not be read without: unchecked, or an objection nothing carries. A part with no listed problem says that
 *  first, so it never reads as clean. */
export function partWarnings(draft: DraftTest, open: readonly ProblemEntry[], campLabel: (id: string) => string, subject: 'this part' | 'it'): string[] {
  return draft.parts.flatMap((part, i) => {
    const short = shortfallOf(part);
    // No list at all: nothing may be said about what it holds.
    if (short === 'missing') return [`Part ${i + 1}: ${MISSING_LISTED}`];
    const unchecked = short === 'unchecked';
    const line = unlistedLine(part, campLabel, subject);
    // Said once per part, ahead of whichever line comes first.
    const empty = !open.some(e => e.part.id === part.id);
    return [
      ...(short === 'stale' ? [`Part ${i + 1}: ${STALE_LISTED}`] : []),
      ...(unchecked ? [`Part ${i + 1}: ${empty ? `${NO_PROBLEM_LISTED} N` : 'n'}${UNCHECKED_LISTED}`] : []),
      ...(line ? [`Part ${i + 1}: ${empty && !unchecked ? `${NO_PROBLEM_LISTED} ` : ''}${line}`] : []),
    ];
  });
}

/** "No problems" is never said while a finished part has no list at all. */
function foundIn(draft: DraftTest, problems: number, parts: number): string {
  if (problems > 0) return ` ${count(problems, 'problem')} in ${count(parts, 'part')}.`;
  if (draft.parts.some(p => shortfallOf(p) === 'missing')) return '';
  return draft.parts.some(p => unlistedLine(p, id => id, 'it')) ? ' no problem listed, but some objections remain.' : ' no problems listed.';
}

function summaryOf(draft: DraftTest, open: readonly ProblemEntry[]): string {
  const onAgenda = (p: DraftPart) => draft.agenda.includes(p.id);
  const states: [number, string][] = [
    [draft.parts.filter(p => p.state === 'running').length, 'running'],
    [draft.parts.filter(p => p.state === 'not_started' && onAgenda(p)).length, 'not started'],
    [draft.parts.filter(p => p.state === 'stopped').length, 'stopped before the end'],
    [draft.parts.filter(p => p.state === 'not_started' && !onAgenda(p)).length, 'taken off the agenda and not debated'],
    [draft.parts.filter(p => p.state === 'done' && textChanged(p)).length, 'changed since debated'],
    [draft.parts.filter(p => shortfallOf(p) === 'missing').length, 'with no problem list'],
  ];
  const untested = states.filter(([n]) => n > 0).map(([n, what]) => `${count(n, 'part')} ${what}`);
  const parts = new Set(open.map(e => e.part.id)).size;
  const rest = untested.length > 0 ? ` ${untested.join(', ')}.` : '';
  return `So far:${foundIn(draft, open.length, parts)}${rest} AI debate; not advice.`;
}

export function problemsViewOf(draft: DraftTest): ProblemsView {
  const numberOf = new Map(draft.parts.map((p, i) => [p.id, i + 1]));
  // No half-finished problems: only a finished part's are listed.
  const entries = inAgendaOrder(draft).filter(part => part.state === 'done').flatMap(part => {
    const problems = part.problems ?? [];
    return problems.map((problem, i): ProblemEntry => ({
      part, partNumber: numberOf.get(part.id) ?? 0, problem, number: i + 1, of: problems.length, textChanged: textChanged(part),
    }));
  });
  const open = entries.filter(e => e.problem.answer?.kind !== 'not_a_problem');
  return {
    open,
    setAside: entries.filter(e => e.problem.answer?.kind === 'not_a_problem'),
    running: draft.parts.filter(p => p.state === 'running').map(p => numberOf.get(p.id) ?? 0),
    summary: summaryOf(draft, open),
  };
}

/** t/3798: what the table and its exports lead with, so a handed-on list cannot read as a clean draft. Null line = nothing to say. */
export function untestedLinesOf(draft: DraftTest): { notRepresented: string | null; notDebated: string | null } {
  const numberOf = new Map(draft.parts.map((p, i) => [p.id, i + 1]));
  const groups: [string, (p: DraftPart) => boolean][] = [
    ['not started', p => p.state === 'not_started' && draft.agenda.includes(p.id)],
    ['running', p => p.state === 'running'],
    ['stopped before the end', p => p.state === 'stopped'],
    ['taken off the agenda', p => p.state === 'not_started' && !draft.agenda.includes(p.id)],
    ['changed since debated', p => p.state === 'done' && textChanged(p)],
  ];
  const listed = groups.flatMap(([what, is]) => {
    const numbers = draft.parts.filter(is).map(p => numberOf.get(p.id) ?? 0);
    if (numbers.length === 0) return [];
    const names = numbers.length === 1 ? `part ${numbers[0]}` : `parts ${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
    return [`${names} (${what})`];
  });
  return {
    notRepresented: draft.not_represented?.length ? `${draft.not_represented.join(', ')}.` : null,
    notDebated: listed.length > 0 ? `${listed.join(', ')}.` : null,
  };
}

export type TableGrouping = 'part' | 'who';

/** Rows in the list's order, gathered by the chosen column; rows with no label go last. */
export function groupedRows(open: readonly ProblemEntry[], by: TableGrouping): ProblemEntry[] {
  if (by === 'part') return [...open];
  const label = (e: ProblemEntry) => e.problem.who?.text ?? '';
  const order = [...new Set(open.map(label))].sort((a, b) => Number(!a) - Number(!b));
  return order.flatMap(l => open.filter(e => label(e) === l));
}

/** Drafting notes (D-333): wording gaps, never objections. Only `unclear` ones; the other kinds are problems (t/3778). */
export interface NoteGroup { key: string; quote: string; notes: { key: string; text: string; by: string[] }[] }

const same = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** Notes on one quoted passage sit together; only identical notes are merged, so each keeps who said it. */
export function draftingNotesOf(part: DraftPart): NoteGroup[] {
  const groups = new Map<string, NoteGroup>();
  for (const n of part.notes ?? []) {
    if (n.kind !== 'unclear') continue;
    const key = same(n.quote);
    const group = groups.get(key) ?? { key, quote: n.quote, notes: [] };
    groups.set(key, group);
    const note = group.notes.find(x => x.key === same(n.note));
    if (!note) group.notes.push({ key: same(n.note), text: n.note, by: [n.by] });
    else if (!note.by.includes(n.by)) note.by.push(n.by);
  }
  return [...groups.values()];
}

export const NOTES_LINE = 'Wording gaps, not objections.';
export const NOTES_HEADER = ['Part', 'Quoted words', 'What is unclear', 'Noted by'];

/** One row per note, every part, for the table and the two exports. */
export function noteRowsOf(draft: DraftTest, campLabel: (id: string) => string): string[][] {
  return draft.parts.flatMap((part, i) => draftingNotesOf(part).flatMap(g => g.notes.map(n => [String(i + 1), g.quote, n.text, n.by.map(campLabel).join(' and ')])));
}

/** Who is missing, when the saved draft does not say (t/3778#16): the table and exports are never silent on it. */
export function onlyViewpointsLine(viewpoints: readonly string[]): string {
  if (viewpoints.length === 0) return '';
  const names = viewpoints.length === 1 ? viewpoints[0] : `${viewpoints.slice(0, -1).join(', ')} and ${viewpoints[viewpoints.length - 1]}`;
  return `Only the ${names} ${viewpoints.length === 1 ? 'viewpoint' : 'viewpoints'} read this draft. No one else is represented, including the people it affects.`;
}
