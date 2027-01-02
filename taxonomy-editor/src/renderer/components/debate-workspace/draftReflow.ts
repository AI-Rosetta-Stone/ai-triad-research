// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4002 (Design, third capture): a passage pasted from a bill file is hard-wrapped and indented with spaces. For
// display only, wrapped lines are joined and each item is indented by its marker's level. Every place is an offset into
// the stored text, so the marked words stay the same words.

export interface Item { from: number; to: number; level: number }

/** List markers and the level each indents to. Roman numerals come before letters, which they would also match. */
const MARKERS: readonly (readonly [RegExp, number])[] = [
  [/^(?:SEC\.|SECTION|Sec\.|Section)\s+\d+\./, 0],
  [/^\([ivx]+\)/, 4],
  [/^\([IVX]+\)/, 5],
  [/^\([a-z]{1,2}\)/, 1],
  [/^\(\d{1,3}\)/, 2],
  [/^\([A-Z]{1,2}\)/, 3],
  [/^(?:[-•*]|\d{1,2}[.)])\s/, 1],
];

/** A marker opens an item only after a line that ends one: "subparagraph\n(B)." is the same sentence going on. */
const ENDS_ITEM = /(?:--|—|[.;:]|\band|\bor)$/;

const markerOf = (line: string) => MARKERS.find(([re]) => re.test(line));

/** Several long lines that run on into the next, and no very long one: wrapped by the file, not by the author. */
export function isHardWrapped(text: string): boolean {
  const lines = text.split('\n').map(l => l.trimEnd());
  if (lines.some(l => l.length > 100)) return false;
  return lines.filter((l, i) => l.length >= 45 && !!lines[i + 1]?.trim() && !markerOf(lines[i + 1].trim())).length >= 3;
}

/** The passage as display items: a new one only at a blank line or a list marker. */
export function itemsOf(text: string): Item[] {
  const items: Item[] = [];
  let gap = true;
  let previous = '';
  let offset = 0;
  for (const line of text.split('\n')) {
    const body = line.trim();
    if (body) {
      const from = offset + line.length - line.trimStart().length;
      const to = offset + line.trimEnd().length;
      const marker = markerOf(body);
      if (gap || (marker && ENDS_ITEM.test(previous))) items.push({ from, to, level: marker?.[1] ?? 0 });
      else items[items.length - 1].to = to;
      previous = body;
    }
    gap = !body;
    offset += line.length + 1;
  }
  return items;
}

export const unbroken = (text: string): string => text.replace(/([A-Za-z])-[ \t\r]*\n\s*/g, '$1-');

export const joinWrapped = (text: string): string => unbroken(text).replace(/[ \t\r]*\n\s*/g, ' ');

/** The items holding any of the places, with the lead-in items above each. All of them when no place is found. */
export function itemsAround(items: readonly Item[], places: readonly { from: number; to: number }[]): Item[] {
  const keep = new Set<number>();
  items.forEach((item, i) => {
    if (!places.some(p => p.from < item.to && p.to > item.from)) return;
    keep.add(i);
    let level = item.level;
    for (let j = i - 1; j >= 0 && level > 0; j--) {
      if (items[j].level >= level) continue;
      keep.add(j);
      level = items[j].level;
    }
  });
  return keep.size ? items.filter((_, i) => keep.has(i)) : [...items];
}
