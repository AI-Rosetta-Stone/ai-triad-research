// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3797 (spec 4.2, rules t/3770#6): what each line of the agenda says. The sort is a first reading made before any debate; it skips nothing
// and never says a part is safe.

import { MISSING_PART, NO_PROBLEM_LISTED, STALE_PART, UNCHECKED_PART, shortfallOf, unlistedLine } from './draftProblemsModel';
import type { DraftPart, DraftTest } from '@lib/debate/draftTest/types';

export interface AgendaLine {
  part: DraftPart;
  /** The part's number in the draft (1-based). */
  number: number;
  status: string;
  /** Lines of the first reading; shown until the part is debated. */
  reading: string[];
  textChanged: boolean;
  /** Problems still listed (set-aside ones not counted); shown only for a finished part. */
  problems: number;
}

export interface AgendaView {
  onAgenda: AgendaLine[];
  takenOff: AgendaLine[];
  /** Ids of the agenda parts "run all" would debate, in agenda order. */
  notStarted: string[];
}

export interface Camp { id: string; label: string }

export const NOTHING_OPPOSES = 'No objection raised yet. That does not show the part is safe.';

/** The first reading of a part not yet debated, in Design's words (t/3797, p/14#877): a condition is opposition to the part as written, and a
 *  viewpoint with no answer is said so, never counted as no objection. Empty when the part was not sorted. */
export function firstReading(part: DraftPart, camps: readonly Camp[]): string[] {
  const sort = part.sort;
  if (!sort) return [];
  const opposing = camps.filter(c => sort[c.id] === 'objection' || sort[c.id] === 'condition');
  const silent = camps.filter(c => !sort[c.id]);
  const condition = (c: Camp) => {
    const needs = part.sort_needs?.[c.id]?.trim();
    return needs ? `${c.label} opposes it as written. Needs: ${needs}` : `${c.label} opposes it as written and asks for a change.`;
  };
  const lines = opposing.map(c => (sort[c.id] === 'objection' ? `${c.label} opposes it.` : condition(c)));
  lines.push(...silent.map(c => `No answer from ${c.label}.`));
  if (opposing.length > 0) lines.unshift(`${opposing.length} of ${camps.length} viewpoints ${opposing.length === 1 ? 'opposes' : 'oppose'} it as written.`);
  else if (silent.length === 0) lines.push(NOTHING_OPPOSES);
  return ['First reading, before any debate:', ...lines];
}

function statusOf(part: DraftPart, problems: number, textChanged: boolean): string {
  if (shortfallOf(part) === 'missing') return textChanged ? 'Text changed since debated · no problem list' : 'Done · no problem list';
  // An objection nothing carries: a count of 0 would read as clean, so none is shown.
  if (part.state === 'done' && !textChanged && problems === 0 && part.unlisted_opposition?.length) return 'Done';
  if (part.state === 'running') return 'Running';
  if (part.state === 'stopped') return 'Stopped before the end';
  if (part.state === 'done') {
    const found = `${problems} ${problems === 1 ? 'problem' : 'problems'}`;
    // Never "Done" once the text has changed: what was debated is no longer what is there.
    return textChanged ? `Text changed since debated · ${found} in the earlier text` : `Done · ${found}`;
  }
  return 'Not started';
}

function listWarnings(part: DraftPart, problems: number, camps: readonly Camp[]): string[] {
  const short = shortfallOf(part);
  if (short === 'missing') return [MISSING_PART];
  const unchecked = short === 'unchecked' ? UNCHECKED_PART : null;
  const line = unlistedLine(part, id => camps.find(c => c.id === id)?.label ?? id, 'this part');
  const unlisted = !line ? [] : problems === 0 ? [NO_PROBLEM_LISTED, line] : [line];
  if (short === 'stale') return [STALE_PART, ...unlisted];
  if (!unchecked) return unlisted;
  const none = problems === 0 && !line ? [NO_PROBLEM_LISTED] : [];
  return [...(unlisted[0] === NO_PROBLEM_LISTED ? [NO_PROBLEM_LISTED, unchecked, ...unlisted.slice(1)] : [...none, unchecked, ...unlisted])];
}

export function agendaViewOf(draft: DraftTest, camps: readonly Camp[]): AgendaView {
  const lines = new Map(draft.parts.map((part, i) => {
    const textChanged = part.debated_text !== undefined && part.debated_text !== part.text;
    const problems = (part.problems ?? []).filter(p => p.answer?.kind !== 'not_a_problem').length;
    return [part.id, { part, number: i + 1, textChanged, problems, status: statusOf(part, problems, textChanged), reading: part.state === 'not_started' ? firstReading(part, camps) : listWarnings(part, problems, camps) }];
  }));
  const onAgenda = draft.agenda.map(id => lines.get(id)).filter((l): l is AgendaLine => !!l);
  return {
    onAgenda,
    takenOff: [...lines.values()].filter(l => !draft.agenda.includes(l.part.id)),
    notStarted: onAgenda.filter(l => l.part.state === 'not_started').map(l => l.part.id),
  };
}
