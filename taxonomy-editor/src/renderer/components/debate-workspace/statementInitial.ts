// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1889 (docs/ux/debate-statement-readability.md §4.5): whether an OPEN statement gets the two-line initial letter. The CSS does the drawing
// (::first-letter on the first paragraph); this decides the cases the spec skips. The 390 px case is a media query in StatementCard.css.

const MIN_FIRST_PARAGRAPH_WORDS = 45; // about 3 lines at the 75ch measure: a shorter first paragraph would crowd the second
const MIN_MODERATOR_WORDS = 40;

const words = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** The first paragraph of the displayed text (the text after paragraphsForDisplay). */
const firstParagraph = (text: string): string => text.trim().split(/\n[ \t]*\n/)[0] ?? '';

/** True when the statement's first paragraph starts with a letter, is long enough, and the statement is not a fact check or a short system or Moderator line. */
export function showInitialLetter(entry: { type: string; speaker: string }, displayedText: string): boolean {
  if (entry.type === 'fact-check') return false;
  const first = firstParagraph(displayedText);
  if (!/^\p{L}/u.test(first)) return false;
  if (words(first) < MIN_FIRST_PARAGRAPH_WORDS) return false;
  const camp = entry.speaker === 'accelerationist' || entry.speaker === 'safetyist' || entry.speaker === 'skeptic';
  return camp || words(displayedText) >= MIN_MODERATOR_WORDS;
}

/** The `data-initial` value of the statement body: only for plain markdown statements (not find results, structured briefs or the concluding sections). */
export function initialAttr(entry: { type: string; speaker: string }, findQuery: unknown, structured: unknown, displayedText: string): 'true' | undefined {
  return !findQuery && !structured && entry.type !== 'concluding' && showInitialLetter(entry, displayedText) ? 'true' : undefined;
}
