// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3996 (Design t/3998, part 4): one card for each critic on a problem. Who raised it, who agreed when asked, who said it is
// not a problem for it and whose answer was lost never look alike, and a lost answer is never "not a problem". No rendering.

import type { DraftPart, DraftProblem, DraftWhy } from '@lib/debate/draftTest/types';
import type { TranscriptEntry } from '@lib/debate/types';
import { readerAnswerLost } from './draftDebateModel';
import { readerColumns, type ReaderColumn, type Verdict } from './draftProblemScreenModel';

/** `noted`: it saw this in the wording and did not raise it, so it is never counted as raising it. */
export type CriticCard = { camp: string; noted?: true } & (
  | { kind: 'raised'; column: ReaderColumn }
  | { kind: 'agreed'; verdict: Verdict; why?: DraftWhy }
  | { kind: 'not' }
  /** An answer of its was lost, or it was never asked: the card says which. */
  | { kind: 'lost' | 'unasked'; lines: string[] }
);

export const STANCE_WORDS: Record<Verdict, string> = { objection: 'Objects', condition: 'Would accept it with a change' };

const ORDER: readonly CriticCard['kind'][] = ['raised', 'agreed', 'not', 'lost', 'unasked'];

export function criticCards(part: DraftPart, problem: DraftProblem, camps: readonly { id: string; label: string }[], transcript: readonly TranscriptEntry[]): CriticCard[] {
  const raised = readerColumns(part, problem, transcript).map((column): CriticCard => ({ camp: column.camp, kind: 'raised', column }));
  const others = camps.filter(c => !problem.raised_by.includes(c.id)).map(({ id: camp, label }): CriticCard => {
    const stand = problem.stand?.[camp];
    const why = problem.why?.[camp];
    const noted = problem.noted_by?.includes(camp) ? { noted: true as const } : {};
    if (stand === 'none') return { camp, ...noted, kind: 'not' };
    if (stand) return { camp, ...noted, kind: 'agreed', verdict: stand, ...(typeof why === 'object' ? { why } : {}) };
    const lines: string[] = [];
    if (readerAnswerLost(part, camp, transcript)) lines.push(`Some of the ${label}’s answers on this passage could not be used, so it may have raised this too.`);
    if (why === 'unread') lines.push(`The ${label}’s answer about this problem could not be used, so it is not known whether it agrees.`);
    if (lines.length === 2) return { camp, ...noted, kind: 'lost', lines: [`Some of the ${label}’s answers on this passage could not be used, so it is not known whether it raised this or agrees.`] };
    if (lines.length > 0) return { camp, ...noted, kind: 'lost', lines };
    if (noted.noted) return { camp, kind: 'unasked', lines: [`The ${label} noted this in the wording. It was not asked for its reasons.`] };
    return { camp, kind: 'unasked', lines: [`The ${label} did not raise this, and has not been asked about it.`] };
  });
  return [...raised, ...others].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** What each critic says a change must achieve, raisers first. */
export const needsOf = (cards: readonly CriticCard[]): { camp: string; must: string }[] => cards.flatMap(card => {
  const why = card.kind === 'agreed' ? card.why : card.kind === 'raised' && card.column.state === 'why' ? card.column.why : undefined;
  return why?.must_achieve ? [{ camp: card.camp, must: why.must_achieve }] : [];
});
