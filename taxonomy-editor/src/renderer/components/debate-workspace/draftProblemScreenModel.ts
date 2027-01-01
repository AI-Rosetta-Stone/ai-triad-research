// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3964 (Design t/3951, r1 and r5): what the problem screen and the overview show, read from the saved draft. No rendering.

import { draftPositions } from '@lib/debate/draftTest/positions';
import type { DraftFix, DraftPart, DraftProblem, DraftTest, DraftWhy } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';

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

/** The change offered under a problem: the first one that comes with the sentence it would leave. */
export function offeredChange(problem: DraftProblem, transcript: readonly TranscriptEntry[]): OfferedChange | undefined {
  const fix = problem.fixes.find(f => f.revised?.trim());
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
  /** The sentence the reader wrote for that reason on the first of them. Never the idea's label. */
  sentence: string;
}

const REASON_SLOTS = ['belief', 'desire', 'intention'] as const;

/** The first idea one reader's reasons carry on two or more problems. */
export function repeatedIdea(problems: readonly { number: number; problem: DraftProblem }[]): RepeatedIdea | undefined {
  const seen = new Map<string, RepeatedIdea>();
  for (const { number, problem } of problems) {
    for (const [camp, why] of Object.entries(problem.why ?? {})) {
      if (why === 'dropped' || why === 'unread') continue;
      for (const slot of REASON_SLOTS) {
        const reason = why[slot];
        if (!reason?.idea) continue;
        const key = `${camp} ${reason.idea}`;
        const held = seen.get(key);
        if (!held) seen.set(key, { camp, numbers: [number], sentence: reason.text });
        else if (!held.numbers.includes(number)) held.numbers.push(number);
      }
    }
  }
  return [...seen.values()].find(r => r.numbers.length > 1);
}
