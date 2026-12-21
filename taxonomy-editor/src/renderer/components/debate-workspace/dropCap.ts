// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2710: whether a statement's first paragraph carries the two-line drop cap. CSS cannot count characters or tell prose from a list, so the
// card adds the `has-dropcap` class; the cap itself is CSS only (StatementCard.css) and the text is untouched.

/** A paragraph shorter than this would be shorter than the cap (Design, t/2710#2). */
export const DROPCAP_MIN_CHARS = 80;

// A block that opens with markdown structure (heading, list, quote, table, code, rule) or a link/inline mark is not plain text.
const NOT_PLAIN_START = /^(#|[-*+]\s|\d+[.)]\s|>|\||`|\[|<|!\[|---|\*\*\*|_{3})/;

// A one-letter first word ("I concede", "A prison year"): Chrome drops the space after a ::first-letter cap on it, so a selection copies as "Iconcede"
// (t/2051; reproduced in the built app for t/2710). No cap there.
const ONE_LETTER_WORD = /^[^\p{L}\p{N}]*[\p{L}\p{N}]\s/u;

export function hasDropCap(content: string): boolean {
  const first = content.trimStart().split(/\n\s*\n/)[0]?.trim() ?? '';
  return first.length >= DROPCAP_MIN_CHARS && !NOT_PLAIN_START.test(first) && !ONE_LETTER_WORD.test(first);
}
