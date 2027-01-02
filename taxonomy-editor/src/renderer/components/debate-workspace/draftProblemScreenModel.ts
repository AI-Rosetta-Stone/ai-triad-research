// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r1 and r5): what the problem screen and the overview show, read from the saved draft. No rendering.

import { draftPositions } from '@lib/debate/draftTest/positions';
import type { DraftEarlier, DraftFix, DraftPart, DraftProblem, DraftTest, DraftWhy } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { lastResult, listShortfall } from '../../hooks/useDebateStore/shared/draftList';
import { countWord } from './draftDebateModel';

/** One reader's column. `dropped`: asked for its reasons, it no longer holds the problem, so it has no verdict. */
export type ReaderColumn = { camp: string } & (
  | { state: 'why'; verdict: Verdict; why: DraftWhy }
  | { state: 'unread' | 'unasked'; verdict: Verdict }
  | { state: 'dropped' }
);
export type Verdict = 'objection' | 'condition';

export const VERDICT_WORDS: Record<Verdict, string> = { objection: 'Objects', condition: 'Accepts only with a change' };

export function readerColumns(part: DraftPart, problem: DraftProblem, transcript: readonly TranscriptEntry[]): ReaderColumn[] {
  const positions = draftPositions(part, transcript);
  return problem.raised_by.map(camp => {
    const why = problem.why?.[camp];
    if (why === 'dropped') return { camp, state: 'dropped' };
    const verdict: Verdict = positions[camp] === 'condition' ? 'condition' : 'objection';
    if (why === undefined) return { camp, state: 'unasked', verdict };
    if (why === 'unread') return { camp, state: 'unread', verdict };
    return { camp, state: 'why', verdict, why };
  });
}

/** What is said of a reader with no reasons, by why it has none. */
export const NO_REASONS = {
  dropped: "Asked for its reasons, it said it doesn't hold this problem.",
  unread: 'Its reasons could not be read.',
  unasked: 'Its reasons have not been asked for.',
} as const;

export interface ReasonRow {
  key: 'must' | 'belief' | 'desire' | 'intention' | 'granted';
  label: string;
  /** Shown under the label. */
  hint?: string;
  /** A reader's own words, if it gave any. */
  of: (why: DraftWhy) => string | undefined;
  /** In a reader's cell with nothing in it. */
  empty: string;
  /** One cell across, when no reader on the card filled it. */
  none: string;
}

export const REASON_ROWS: readonly ReasonRow[] = [
  { key: 'must', label: 'Any change has to achieve', of: w => w.must_achieve, empty: 'It stated nothing a change has to achieve.', none: 'No reader stated anything a change has to achieve.' },
  { key: 'belief', label: 'Believes', hint: 'what it thinks is true', of: w => w.belief?.text, empty: 'It stated no belief about this.', none: 'No reader stated a belief about this.' },
  { key: 'desire', label: 'Wants', of: w => w.desire?.text, empty: 'It stated nothing it wants about this.', none: 'No reader stated anything it wants about this.' },
  { key: 'intention', label: 'Would do', of: w => w.intention?.text, empty: 'It stated nothing it would do about this.', none: 'No reader stated anything it would do about this.' },
  { key: 'granted', label: 'The words take for granted', of: w => w.takes_for_granted, empty: 'It stated nothing about this.', none: 'No reader stated anything about this.' },
];

/** The row is one cell only when every reader was heard and none filled it: an unheard reader may yet. */
export const rowIsEmpty = (row: ReasonRow, columns: readonly ReaderColumn[]): boolean =>
  columns.every(c => c.state === 'why' && !row.of(c.why));

export interface OfferedChange {
  fix: DraftFix;
  /** The one reader it was written for, when its statements name exactly one. */
  camp?: string;
}

/** The change offered under a problem: the first with the sentence it would leave, else the first that only describes itself (t/3975). */
export function offeredChange(problem: DraftProblem, transcript: readonly TranscriptEntry[]): OfferedChange | undefined {
  const fix = problem.fixes.find(f => f.revised?.trim()) ?? problem.fixes.find(f => f.text?.trim());
  if (!fix) return undefined;
  const camps = new Set(transcript
    .filter(e => fix.entry_ids.includes(e.id))
    .map(e => (e.metadata?.draft as { camp?: string } | undefined)?.camp)
    .filter((c): c is string => !!c));
  return { fix, ...(camps.size === 1 ? { camp: [...camps][0] } : {}) };
}

/** "A", "A and B", "A, B and C". */
export const joinNames = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** The overview's line under a problem: who objects, then who accepts only with a change. */
export function verdictLine(columns: readonly ReaderColumn[], campLabel: (id: string) => string): string {
  const of = (verdict: Verdict) => columns.flatMap(c => (c.state !== 'dropped' && c.verdict === verdict ? [campLabel(c.camp)] : []));
  const objects = of('objection');
  const accepts = of('condition');
  return [
    objects.length > 0 ? `${joinNames(objects)} ${objects.length === 1 ? 'objects' : 'object'}` : '',
    accepts.length > 0 ? `${joinNames(accepts)} ${accepts.length === 1 ? 'accepts' : 'accept'} only with a change` : '',
  ].filter(Boolean).join(' · ') || 'Asked for its reasons, no reader said it holds this problem.';
}

export interface RepeatedIdea {
  camp: string;
  /** The problems' numbers, in order. */
  numbers: number[];
  /** The sentence the reader wrote for that reason on each, in the same order. One problem's sentence is never claimed for another. Never the idea's label. */
  sentences: string[];
}

const REASON_SLOTS = ['belief', 'desire', 'intention'] as const;

/** The first idea one reader's reasons carry on two or more problems. */
export function repeatedIdea(problems: readonly { number: number; problem: DraftProblem }[]): RepeatedIdea | undefined {
  const seen = new Map<string, RepeatedIdea>();
  for (const { number, problem } of problems) {
    for (const [camp, why] of Object.entries(problem.why ?? {})) {
      // Only readers who raised the problem: one that agreed when asked did not bring the idea to it (t/3995).
      if (!problem.raised_by.includes(camp) || why === 'dropped' || why === 'unread') continue;
      for (const slot of REASON_SLOTS) {
        const reason = why[slot];
        if (!reason?.idea) continue;
        const key = `${camp} ${reason.idea}`;
        const held = seen.get(key);
        if (!held) seen.set(key, { camp, numbers: [number], sentences: [reason.text] });
        else if (!held.numbers.includes(number)) { held.numbers.push(number); held.sentences.push(reason.text); }
      }
    }
  }
  return [...seen.values()].find(r => r.numbers.length > 1);
}

/** What one reader says about a section now, and what it had asked before. */
export interface ReaderNow {
  camp: string;
  /** `unheard`: no usable answer, which is never "no objection". */
  now: Verdict | 'none' | 'unheard';
  /** It objected or asked for a change in the reading before. */
  objectedBefore: boolean;
  /** What it had said any change must achieve. */
  asked: string[];
}

export interface Retest {
  part: DraftPart;
  before: DraftEarlier;
  readers: ReaderNow[];
}

/** t/3964 (r4, r6): a section whose changed wording has been debated and listed, beside its last finished result. The app
 *  knows only what each reader answers now, so nothing here pairs an old problem with a new one. */
export function retestOf(part: DraftPart, camps: readonly string[], transcript: readonly TranscriptEntry[]): Retest | undefined {
  const before = lastResult(part);
  if (!before?.result || before.text === part.text || part.debated_text !== part.text || part.state !== 'done' || listShortfall(part)) return undefined;
  const positions = draftPositions(part, transcript);
  const readers = camps.map((camp): ReaderNow => {
    const was = before.result!.positions[camp];
    const asked = before.problems.flatMap(p => {
      const why = p.raised_by.includes(camp) ? p.why?.[camp] : undefined;
      return why && why !== 'dropped' && why !== 'unread' && why.must_achieve ? [why.must_achieve] : [];
    });
    return { camp, now: positions[camp] ?? 'unheard', objectedBefore: !!was && was !== 'none', asked };
  });
  return { part, before, readers };
}

export const asksForChange = (r: ReaderNow): boolean => r.now === 'objection' || r.now === 'condition';

export function retestHeadline(readers: readonly ReaderNow[]): string {
  const asking = readers.filter(asksForChange).length;
  if (asking === 1) return 'One reader asks for a change';
  const word = countWord(asking);
  if (asking > 0) return `${asking === readers.length ? `All ${word}` : word.replace(/^./, c => c.toUpperCase())} readers ask for a change`;
  return readers.some(r => r.now === 'unheard') ? 'Not every reader answered' : 'No reader objects to this section now';
}

/** t/3964#13: sections whose wording is no longer the wording the readers read: changed and not tested, or a change undone. */
export const changedSinceRead = (draft: DraftTest): DraftPart[] =>
  draft.parts.filter(p => p.state === 'done' && p.debated_text !== undefined && p.debated_text !== p.text);

/** t/3964 (s05): every debated section was heard from every reader, and none objected, so there is nothing to list. */
export function noObjection(draft: DraftTest, camps: readonly string[], transcript: readonly TranscriptEntry[]): boolean {
  const read = draft.parts.filter(p => draft.agenda.includes(p.id) || p.state === 'done');
  return read.length > 0 && changedSinceRead(draft).length === 0 && read.every(part => {
    const positions = draftPositions(part, transcript);
    return part.state === 'done' && !lastResult(part) && !part.unlisted_opposition?.length && camps.every(c => positions[c] === 'none');
  });
}
