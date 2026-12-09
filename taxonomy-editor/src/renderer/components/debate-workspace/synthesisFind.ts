// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/809 (spec §12): in-debate find reaches the synthesis panel text. The panel sits above the
// transcript, so its matches come first. `synthesisFindTexts` lists every highlightable string in
// the order the panel renders it (keyed, so the panel and the counter cannot drift); while a find
// is active the panel renders fully expanded so every counted match has an element.

import { countOccurrences } from './utils';
import { reasonBody } from './disputeReasonText';
import type { SynthesisView } from '@lib/debate/synthesisView';
import { whyFindTexts } from './whyFind';
import type { WhyState } from './whyGrounding';

/** The panes of the tab bar (t/1154), in tab order. Everything above the tab bar (bottom line, disputes) is not a tab. */
export type SynthesisTab = 'common-ground' | 'strongest-arguments' | 'why' | 'cruxes' | 'open-questions' | 'next-moves';

/** Keyed text in render order, with the tab it sits in (null: above the tab bar). Keys are what the panel passes to its highlighter. */
function keyedTexts(view: SynthesisView, why?: WhyState): [string, string, SynthesisTab | null][] {
  const out: [string, string, SynthesisTab | null][] = [];
  const bl = view.bottomLine;
  if (bl.paragraph) out.push(['bl', bl.paragraph, null]);
  if (bl.more) out.push(['blmore', bl.more, null]);
  if (bl.decisiveCrux) out.push(['crux', bl.decisiveCrux, null]);
  for (const d of view.disputes) {
    out.push([`${d.n}.point`, d.point, null]);
    if (d.why) out.push([`${d.n}.why`, reasonBody(d.why), null]); // the text the winner's popover shows (t/1679)
    d.positions.forEach((p, i) => out.push([`${d.n}.pos${i}`, p.stance, null]));
  }
  view.agreements.items.forEach((t, i) => out.push([`ag${i}`, t, 'common-ground']));
  for (const camp of view.strongestArguments) for (const a of camp.items) out.push([`arg.${camp.camp.id}.${a.id}`, a.text, 'strongest-arguments']);
  if (why) for (const t of whyFindTexts(why)) out.push([t.key, t.text, 'why']); // t/1699: the Why tab sits between Strongest arguments and Cruxes
  for (const c of view.cruxes) {
    out.push([c.n, c.question, 'cruxes']);
    if (c.ifYes) out.push([`${c.n}.yes`, c.ifYes, 'cruxes']);
    if (c.ifNo) out.push([`${c.n}.no`, c.ifNo, 'cruxes']);
  }
  // Render order: themed groups can reorder the questions.
  view.openQuestionGroups.forEach(g => g.questions.forEach(q => out.push([q.id, q.text, 'open-questions'])));
  view.nextMoves.forEach((m, i) => {
    out.push([`move${i}.title`, m.title, 'next-moves']);
    if (m.context) out.push([`move${i}.ctx`, m.context, 'next-moves']);
    if (m.body) out.push([`move${i}.body`, m.body, 'next-moves']);
  });
  return out;
}

/** Keyed text in render order. */
export function synthesisFindTexts(view: SynthesisView, why?: WhyState): [string, string][] {
  return keyedTexts(view, why).map(([k, t]) => [k, t]);
}

/** The tab that holds match number `current` (null: the match is above the tab bar, or there is none). A hit in a
 *  hidden tab must open its tab (t/1154). */
export function synthesisFindTabAt(view: SynthesisView, query: string, current: number, why?: WhyState): SynthesisTab | null {
  if (!query || current < 0) return null;
  let seen = 0;
  for (const [, text, tab] of keyedTexts(view, why)) {
    seen += countOccurrences(text, query);
    if (current < seen) return tab;
  }
  return null;
}

export function synthesisFindOffsets(view: SynthesisView, query: string, why?: WhyState): { total: number; offsets: Map<string, number> } {
  const offsets = new Map<string, number>();
  let total = 0;
  if (!query) return { total, offsets };
  for (const [key, text] of synthesisFindTexts(view, why)) {
    const n = countOccurrences(text, query);
    if (n > 0) { offsets.set(key, total); total += n; }
  }
  return { total, offsets };
}
