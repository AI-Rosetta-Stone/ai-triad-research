// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4002 (Design, third capture): a passage pasted from a bill file is hard-wrapped and indented with spaces. For
// display only, wrapped lines are joined and each item is indented by its marker's level. Every place is an offset into
// the stored text, so the marked words stay the same words.

interface Span { from: number; to: number }
export interface Item extends Span { level: number }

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

/** (i), (v) and (x), and their capitals, are a roman numeral or the letter after (h), (u) or (w). */
const AMBIGUOUS: Record<string, string> = { i: 'h', v: 'u', x: 'w', I: 'H', V: 'U', X: 'W' };
const ROMAN_BEFORE: Record<string, string> = { v: 'iv', x: 'ix', V: 'IV', X: 'IX' };

const nameOf = (body: string) => /^\(([A-Za-z]{1,6})\)/.exec(body)?.[1] ?? '';

/** The letter reading: it follows its predecessor at that depth, and no roman list runs through it. A first "(i)" is
 *  roman when "(ii)" comes next. */
function isLetter(name: string, later: readonly string[], letter: string, roman: string): boolean {
  if (AMBIGUOUS[name] !== letter) return false;
  if (ROMAN_BEFORE[name]) return roman !== ROMAN_BEFORE[name];
  const second = name + name;
  // Its own children are in the other case, so the next marker in the same case is its sibling or its child.
  return later.find(n => n !== '' && (n === n.toLowerCase()) === (name === name.toLowerCase())) !== second;
}

/** Each item's depth, reading the ambiguous markers by what came before them. */
function levelled(items: readonly (Span & { body: string })[]): Item[] {
  const names = items.map(i => nameOf(i.body));
  const last: Record<number, string> = {};
  let roman = '';
  return items.map(({ from, to, body }, k) => {
    const name = names[k];
    let level = markerOf(body)?.[1] ?? 0;
    if (AMBIGUOUS[name] && isLetter(name, names.slice(k + 1), last[name === name.toLowerCase() ? 1 : 3] ?? '', roman)) {
      level = name === name.toLowerCase() ? 1 : 3;
    }
    if (level === 0) { delete last[1]; delete last[3]; }
    if (level <= 1) roman = ''; // a roman list does not run past its subsection
    if (level === 1 || level === 3) last[level] = name;
    if (level >= 4) roman = name;
    return { from, to, level };
  });
}

/** The passage as display items: a new one only at a blank line or a list marker. */
export function itemsOf(text: string): Item[] {
  const items: (Span & { body: string })[] = [];
  let gap = true;
  let previous = '';
  let offset = 0;
  for (const line of text.split('\n')) {
    const body = line.trim();
    if (body) {
      const from = offset + line.length - line.trimStart().length;
      const to = offset + line.trimEnd().length;
      const marker = markerOf(body);
      if (gap || (marker && ENDS_ITEM.test(previous))) items.push({ from, to, body });
      else items[items.length - 1].to = to;
      previous = body;
    }
    gap = !body;
    offset += line.length + 1;
  }
  return levelled(items);
}

export const unbroken = (text: string): string => text.replace(/([A-Za-z])-[ \t\r]*\n\s*/g, '$1-');

export const joinWrapped = (text: string): string => unbroken(text).replace(/[ \t\r]*\n\s*/g, ' ');

/** The wanted items by index, with the lead-in items above each. */
export function leadIns(levels: readonly number[], wanted: (i: number) => boolean): Set<number> {
  const keep = new Set<number>();
  levels.forEach((own, i) => {
    if (!wanted(i)) return;
    keep.add(i);
    let level = own;
    for (let j = i - 1; j >= 0 && level > 0; j--) {
      if (levels[j] >= level) continue;
      keep.add(j);
      level = levels[j];
    }
  });
  return keep;
}

/** The items holding any of the places, with their lead-ins. All of them when no place is found. */
export function itemsAround(items: readonly Item[], places: readonly Span[]): Item[] {
  const keep = leadIns(items.map(i => i.level), i => places.some(p => p.from < items[i].to && p.to > items[i].from));
  return keep.size ? items.filter((_, i) => keep.has(i)) : [...items];
}
