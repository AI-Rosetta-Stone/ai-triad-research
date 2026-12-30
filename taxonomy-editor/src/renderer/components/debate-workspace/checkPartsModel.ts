// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3814: where a part may be split, and what "add back to the agenda" means. No AI call: nothing has left the machine yet.

/** A sentence end or semicolon (with closing quotes or brackets) before white space, or a line break. */
const BOUNDARY = /[.!?;]["'”’)\]]*\s+|\n\s*/g;

/** The part's sentences and lines. `offset` is where each starts in the text, which is where a split there cuts. */
export function splitPieces(text: string): { offset: number; text: string }[] {
  const starts = [0];
  for (const m of text.matchAll(BOUNDARY)) {
    const next = m.index + m[0].length;
    if (next < text.length && text.slice(starts[starts.length - 1], next).trim() !== '' && text.slice(next).trim() !== '') starts.push(next);
  }
  return starts.map((offset, i) => ({ offset, text: text.slice(offset, starts[i + 1]).trim() }));
}

/** The agenda with `id` back on it, before the first listed part that follows it in the draft; the author's order is otherwise kept. */
export function backOnAgenda(agenda: readonly string[], draftOrder: readonly string[], id: string): string[] {
  const at = draftOrder.indexOf(id);
  const before = agenda.findIndex(a => draftOrder.indexOf(a) > at);
  return before < 0 ? [...agenda, id] : [...agenda.slice(0, before), id, ...agenda.slice(before)];
}
