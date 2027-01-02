// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4002: a hard-wrapped passage, reflowed, with the marked words kept.

import type { ReactNode } from 'react';
import { itemsAround, itemsOf, joinWrapped, type Item } from './draftReflow';
import './DraftReflow.css';

interface Span { from: number; to: number }

export function pieces(text: string, item: Pick<Item, 'from' | 'to'>, marks: readonly Span[]): ReactNode[] {
  const cuts = [...new Set([item.from, item.to, ...marks.flatMap(m => [m.from, m.to])])]
    .filter(c => c >= item.from && c <= item.to).sort((a, b) => a - b);
  return cuts.slice(0, -1).map((from, k) => {
    const words = joinWrapped(text.slice(from, cuts[k + 1]));
    return marks.some(m => m.from <= from && m.to > from) ? <mark key={from}>{words}</mark> : words;
  });
}

/** Unless `whole`, only the items holding `around` and their lead-ins are shown. */
export function Reflowed({ text, around, marks, whole }: { text: string; around: readonly Span[]; marks: readonly Span[]; whole?: boolean }) {
  const items = itemsOf(text);
  return (
    <blockquote className="dr-reflow">
      {(whole ? items : itemsAround(items, around)).map(item => <p key={item.from} className={`dr-level-${item.level}`}>{pieces(text, item, marks)}</p>)}
    </blockquote>
  );
}
