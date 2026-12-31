// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The numbered list of problems and fixes a round is shown (t/3792#2), built in code from the replies. Browser-safe.

import type { SpeakerId } from '../types/phase.js';
import type { DraftReply } from './reply.js';

/** What a transcript entry of a per-part debate carries in `metadata.draft`. Without `reply`, the camp failed that round. */
export interface PartTurn {
  part: string;
  round: number;
  camp: SpeakerId;
  reply?: DraftReply;
  failed?: string;
  /** What the camp's taxonomy nodes were matched against for this reply. */
  matched?: 'part' | 'draft';
  /** Whether this reply's prompt held the camp's taxonomy ideas (t/3834). */
  ideas_given?: boolean;
}

export interface ListedProblem { id: string; by: SpeakerId; quote: string; what: string; reply?: string }
export interface ListedFix { id: string; by: SpeakerId; problem: string; change: string; cost?: string }

export interface Listing {
  problems: ListedProblem[];
  fixes: ListedFix[];
  /** The words of a listed item, for writing statements. */
  words: (id: string) => string;
  /** The list as the prompt shows it. A fixed part lists objections with their replies and no changes. */
  text: (fixedPart: boolean) => string;
}

/** Share of words two texts must have in common to count as the same item. Stipulated; measure it. */
const SAME_WORDING = 0.8;

const sameWording = (a: string, b: string): boolean => sharedWords(a, b) >= SAME_WORDING;

/** The share of the two texts' words that both have. */
export function sharedWords(a: string, b: string): number {
  const words = (s: string): Set<string> => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter(w => y.has(w)).length;
  return shared / Math.max(1, x.size + y.size - shared);
}

/** Turns in the order they were saved: by round, then camp. An item repeated in near-identical words is listed once. */
export function listing(turns: readonly PartTurn[]): Listing {
  const problems: ListedProblem[] = [];
  const fixes: ListedFix[] = [];
  for (const turn of turns) {
    const own = new Map<string, string>();   // the reply's N1.. to the listed id
    turn.reply?.problems.forEach((p, i) => {
      let listed = problems.find(q => q.quote === p.quote && sameWording(q.what, p.what));
      if (!listed) {
        listed = { id: `X${problems.length + 1}`, by: turn.camp, quote: p.quote, what: p.what, ...(p.reply ? { reply: p.reply } : {}) };
        problems.push(listed);
      }
      own.set(`N${i + 1}`, listed.id);
    });
    for (const f of turn.reply?.fixes ?? []) {
      const problem = own.get(f.problem) ?? f.problem;
      if (fixes.some(g => g.problem === problem && sameWording(g.change, f.change))) continue;
      fixes.push({ id: `F${fixes.length + 1}`, by: turn.camp, problem, change: f.change, ...(f.cost ? { cost: f.cost } : {}) });
    }
  }
  const words = (id: string): string => fixes.find(f => f.id === id)?.change ?? problems.find(p => p.id === id)?.what ?? id;
  const line = (p: ListedProblem, fixedPart: boolean): string => [
    `${p.id}. On "${p.quote}": ${p.what} (raised by ${p.by})`,
    ...(fixedPart
      ? [p.reply ? `   Reply: ${p.reply}` : '']
      : fixes.filter(f => f.problem === p.id).map(f => `   ${f.id}. Change: ${f.change}${f.cost ? ` Cost: ${f.cost}` : ''} (proposed by ${f.by})`)),
  ].filter(Boolean).join('\n');
  return { problems, fixes, words, text: fixedPart => problems.map(p => line(p, fixedPart)).join('\n') };
}
