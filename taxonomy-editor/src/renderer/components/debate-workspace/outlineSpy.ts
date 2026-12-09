// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1700 (Design spec docs/ux/debate-outline-scroll-spy.md): which outline item is "current" as the reader scrolls. Pure, so the rule is tested
// without layout; TranscriptOutline measures the anchors and feeds the numbers in.

/** The reading line, as a fraction of the transcript scroller's height (spec §1). */
export const READING_LINE = 0.25;

/** How long the spy waits after the last scroll event of a click jump before it follows the reader again (spec §3). */
export const JUMP_SETTLE_MS = 150;

/**
 * The index of the current item.
 *
 * `tops` are each item's anchor top, in px from the top of the scroller's visible box (negative = scrolled past); `null` when the anchor is not
 * on the page. The current item is the anchor closest above the reading line, i.e. the section whose span contains the line, which also holds
 * when the outline's order differs from the page's (fact checks are grouped at the end of the outline but sit between turns). A tie goes to the
 * later item, so a Round wins over its Cross-examination heading and Fact Check 1 over its Fact Check heading (the most specific item, §1).
 *
 * Nothing above the line yet: the first item. At the very bottom of a scroller that can scroll: the lowest anchor on the page, so the last
 * section (Terms) becomes current even when its heading never reaches the line. A debate that fits without scrolling keeps the first item.
 */
export function currentOutlineIndex(tops: readonly (number | null)[], line: number, atBottom: boolean): number {
  if (tops.length === 0) return -1;
  let best = -1;
  let bestTop = -Infinity;
  for (let i = 0; i < tops.length; i++) {
    const t = tops[i];
    if (t === null) continue;
    const eligible = atBottom || t <= line;
    if (eligible && t >= bestTop) { best = i; bestTop = t; }
  }
  return best === -1 ? 0 : best;
}

export type OutlineKind = 'section' | 'round' | 'factcheck';

/** The group heading of a child item (a Round's Cross-examination, a Fact Check N's Fact Check), or -1 when the item is itself a section. */
export function groupIndexOf(kinds: readonly OutlineKind[], index: number): number {
  if (index < 0 || kinds[index] === 'section') return -1;
  for (let i = index - 1; i >= 0; i--) if (kinds[i] === 'section') return i;
  return -1;
}

/** True when the scroller can scroll and is at its end (a 2 px allowance for fractional scrollTop). */
export function isAtBottom(scrollTop: number, clientHeight: number, scrollHeight: number): boolean {
  return scrollHeight > clientHeight + 1 && scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2;
}
