// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4007 (Design t/3998, part 9): where each problem sits on the author's draft, paragraph by paragraph. No rendering.

import type { DraftPart, DraftProblem, DraftTest } from '@lib/debate/draftTest/types';
import { numberedProblems } from './draftDebateModel';
import { placesIn } from './draftJoinedModel';
import { wordingNotes } from './draftListModel';
import { isHardWrapped, itemsOf, joinWrapped } from './draftReflow';

export interface PlacedProblem {
  /** "3", or "note 1" for a wording note. */
  mark: string;
  /** "Problem 3", or "Wording note 1". */
  name: string;
  /** Its place on the problem screen. */
  at: number;
  part: DraftPart;
  problem: DraftProblem;
}

/** A run of the paragraph's text: which problems' words it is part of, and which end with it. */
export interface Segment { text: string; covering: PlacedProblem[]; ending: PlacedProblem[] }

export interface MarkedParagraph { segments: Segment[]; cards: PlacedProblem[]; level?: number }

/** Every problem and wording note, numbered as the list numbers them. */
export function placedProblems(draft: DraftTest): PlacedProblem[] {
  const problems = numberedProblems(draft).map(({ part, problem }, i) => ({ mark: String(i + 1), name: `Problem ${i + 1}`, at: i, part, problem }));
  const notes = wordingNotes(draft).map(({ label, part, problem }, i) => ({ mark: `note ${i + 1}`, name: label, at: problems.length + i, part, problem }));
  return [...problems, ...notes];
}

interface Span { from: number; to: number }

/** The blank lines stay out of the paragraphs, so a passage is its paragraphs and the breaks between them. */
function paragraphsOf(text: string): Span[] {
  const out: Span[] = [];
  let from = 0;
  for (const gap of text.matchAll(/\n[ \t\r]*\n\s*/g)) {
    out.push({ from, to: gap.index });
    from = gap.index + gap[0].length;
  }
  out.push({ from, to: text.length });
  return out.filter(p => text.slice(p.from, p.to).trim() !== '');
}

/** The passage as the author has it now, with each problem beside the paragraph its words start in. A problem whose words
 *  the passage no longer holds has no mark, and its card stands by the last paragraph. */
export function markedPassage(part: DraftPart, placed: readonly PlacedProblem[]): MarkedParagraph[] {
  const mine = placed.filter(p => p.part.id === part.id);
  // A problem joined from several is marked at each place; its card stands once, by the first.
  const found = mine.flatMap(p => placesIn(part.text, p.problem).map((place, nth) => ({ ...p, ...place, first: nth === 0 })));
  // A hard-wrapped passage is marked item by item, each at its level.
  const wrapped = isHardWrapped(part.text);
  const spans: (Span & { level?: number })[] = wrapped ? itemsOf(part.text) : paragraphsOf(part.text);
  const shown = (from: number, to: number) => (wrapped ? joinWrapped(part.text.slice(from, to)) : part.text.slice(from, to));
  return spans.map((span, i) => {
    const here = found.filter(f => f.from < span.to && f.to > span.from);
    const cuts = [...new Set([span.from, span.to, ...here.flatMap(f => [f.from, f.to])])]
      .filter(c => c >= span.from && c <= span.to).sort((a, b) => a - b);
    const segments = cuts.slice(0, -1).map((from, k) => {
      const to = cuts[k + 1];
      return { text: shown(from, to), covering: here.filter(f => f.from < to && f.to > from), ending: here.filter(f => f.to > from && f.to <= to) };
    });
    const starting = found.filter(f => f.first && f.from >= span.from && f.from < (spans[i + 1]?.from ?? Infinity));
    const lost = i === spans.length - 1 ? mine.filter(p => !found.some(f => f.at === p.at)) : [];
    return { segments, cards: [...starting, ...lost].sort((a, b) => a.at - b.at), ...(span.level ? { level: span.level } : {}) };
  });
}
