// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Splits a draft into parts that are exact slices of the author's text (t/3790). No AI call: the draft leaves the machine at the sort, not here. Browser-safe.

import { ActionableError } from '../errors.js';
import type { DraftPart, DraftTest } from './types.js';

/** Above this many parts, neighbours are grouped (spec 4.2). */
export const MAX_PARTS = 8;
const TITLE_WORDS = 8;
const HEADING_MAX_CHARS = 80;

const BLANK_LINES = /\n[ \t\r]*\n\s*/g;
/** A number or letter that opens a list item: "1.", "2)", "3.1", "(a)", "b)", "c.", "(iv)", "B.". */
const MARKER = String.raw`(?:\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+|\((?:\d+|[a-z]|[ivx]+)\)|(?:[a-zA-Z]|[ivx]+)\)|(?:[a-z]|[A-H]|[ivx]+)\.)`;
/** A line that opens an item or a section ("Section 4 Appeals", "Article 5", "§ 6"). "section 4 of the Act" wrapped onto a new line is not one. */
const NUMBERED_LINE = new RegExp(String.raw`\n(?=[ \t]*(?:${MARKER}[ \t]|(?:Section|Sec\.|Article)[ \t]+\d+(?:\.\d+)*[.:)]?(?=[ \t]*(?:\r?\n|$|[—–A-Z-]))|§[ \t]*\d))`, 'g');
/** A numbered, lettered or bulleted item. */
const LIST_ITEM = new RegExp(String.raw`^(?:${MARKER}|[-*•])[ \t]`);
/** A numbered or lettered item; the group is its number. */
const NUMBERED_ITEM = new RegExp(String.raw`^(${MARKER})[ \t]`);
/** This many unmarked short lines in a row are a list, not headings stacked on one body. */
const LIST_RUN = 3;

/** One short line that ends no sentence: what a heading looks like, and also what an unpunctuated list item looks like. */
function isShortLine(unit: string): boolean {
  const line = unit.trim();
  return !line.includes('\n') && line.length <= HEADING_MAX_CHARS && !/[.;:!?]["'”’)]?$/.test(line);
}

const isShortNumbered = (unit = ''): boolean => isShortLine(unit) && NUMBERED_ITEM.test(unit.trim());

/** "3.1" under "3.", or "(a)" under "1." */
function isUnder(child = '', parent = ''): boolean {
  const number = (unit: string): string | undefined => NUMBERED_ITEM.exec(unit.trim())?.[1].replace(/[.)]$/, '');
  const [c, p] = [number(child), number(parent)];
  if (c === undefined || p === undefined) return false;
  return c.startsWith(`${p}.`) || (/\d/.test(p) && !/\d/.test(c));
}

/**
 * Whether unit `i` stands with what follows it. A Markdown heading or an unmarked short line does. A numbered or
 * lettered short line does when it introduces its own sub-items, or when unmarked text follows and it is not one of a
 * run of such lines ("1. Scope" then its paragraph, as against the third item of a list before a closing paragraph).
 */
function isHeading(units: readonly string[], i: number): boolean {
  const line = units[i].trim();
  if (line.startsWith('#')) return !line.includes('\n');
  if (!isShortLine(line)) return false;
  if (!LIST_ITEM.test(line)) return true;
  const [before, after] = [units[i - 1], units[i + 1]?.trim()];
  if (!NUMBERED_ITEM.test(line) || after === undefined) return false;
  if (isUnder(after, line)) return true;
  return !LIST_ITEM.test(after) && !after.startsWith('#') && (!isShortNumbered(before) || isUnder(line, before));
}

/** The offsets where a new paragraph or numbered item starts. */
function unitStarts(draft: string): number[] {
  const starts = new Set([0]);
  for (const m of draft.matchAll(BLANK_LINES)) starts.add(m.index + m[0].length);
  for (const m of draft.matchAll(NUMBERED_LINE)) starts.add(m.index + 1);
  return [...starts].filter(s => s < draft.length && draft.slice(s).trim() !== '').sort((a, b) => a - b);
}

/** Slices of the draft, each with its headings, before grouping. Leading blank space stays with the first. */
function units(draft: string): string[] {
  const starts = unitStarts(draft);
  const slices = starts.map((s, i) => draft.slice(s, starts[i + 1]));
  if (starts.length > 0 && starts[0] === 0 && slices.length > 1 && slices[0].trim() === '') slices.splice(0, 2, slices[0] + slices[1]);
  const out: string[] = [];
  let held: string[] = [];
  const isList = (): boolean => held.length >= LIST_RUN && held.every(s => !s.trim().startsWith('#') && !LIST_ITEM.test(s.trim()));
  slices.forEach((slice, i) => {
    if (isHeading(slices, i)) { held.push(slice); return; }
    // Text after a run of short lines keeps the last of them: it is the text's heading (a title block, then "Scope").
    if (isList()) out.push(...held.slice(0, -1), held[held.length - 1] + slice);
    else out.push(held.join('') + slice);
    held = [];
  });
  if (isList()) out.push(...held);
  else if (held.length > 0) out.push(held.join(''));   // a heading with nothing after it
  return out;
}

/** Joins the shortest neighbouring pair until there are at most `max`, keeping a headed section's start where it can. */
function group(slices: string[], max: number): string[] {
  const out = [...slices];
  const headed = (s: string): boolean => {
    const [first, ...rest] = s.trim().split('\n');
    return rest.length > 0 && (first.startsWith('#') || isShortLine(first));
  };
  while (out.length > max) {
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i + 1 < out.length; i++) {
      // A pair that would swallow a heading loses to every pair that would not.
      const score = out[i].length + out[i + 1].length + (headed(out[i + 1]) ? Number.MAX_SAFE_INTEGER / 2 : 0);
      if (score < bestScore) { best = i; bestScore = score; }
    }
    out.splice(best, 2, out[best] + out[best + 1]);
  }
  return out;
}

/** The first line's first words, without heading or list markers. */
export function partTitle(text: string): string {
  const line = (text.trim().split('\n')[0] ?? '').replace(/^#+\s*/, '').replace(LIST_ITEM, '').trim();
  const words = line.split(/\s+/);
  return words.length > TITLE_WORDS ? `${words.slice(0, TITLE_WORDS).join(' ')}…` : line;
}

function makePart(id: string, slice: string): DraftPart {
  const text = slice.trimEnd();
  return { id, title: partTitle(text), text, after: slice.slice(text.length), state: 'not_started', entry_ids: [] };
}

/** The parts of a draft. Joined by {@link joinDraft} they are the draft again, character for character. An empty draft has none. */
export function splitDraft(draft: string, max: number = MAX_PARTS): DraftPart[] {
  return group(units(draft), max).map((slice, i) => makePart(`P${i + 1}`, slice));
}

/** A line that names a section: Markdown, "Section 4", "§ 6", or a short numbered line. */
const SECTION_LINE = new RegExp(String.raw`^(?:#{1,6}[ \t]|(?:Section|SECTION|Sec\.|Article|ARTICLE)[ \t]+\d|§[ \t]*\d|\d+(?:\.\d+)*\.?[ \t]+[A-Z])`);

/**
 * What a part's nodes are matched against (t/3770#9 point 8): the part, under the nearest section heading before it when
 * the part does not open with one of its own.
 */
export function withSectionHeading(parts: readonly DraftPart[], id: string): string {
  const i = indexOfPart(parts, id, 'Match a part to the taxonomy');
  const isSection = (line: string): boolean => SECTION_LINE.test(line.trim()) && isShortLine(line);
  const { text } = parts[i];
  if (isSection(text.trim().split('\n')[0])) return text;
  const heading = joinDraft(parts.slice(0, i)).split('\n').reverse().find(isSection);
  return heading ? `${heading.trim()}\n${text}` : text;
}

export function joinDraft(parts: readonly DraftPart[]): string {
  return parts.map(p => p.text + p.after).join('');
}

function indexOfPart(parts: readonly DraftPart[], id: string, goal: string): number {
  const i = parts.findIndex(p => p.id === id);
  if (i < 0) throw new ActionableError({ goal, problem: `There is no part ${id}.`, location: 'lib/debate/draftTest/parts.ts', nextSteps: ['Use an id from draft_test.parts.'] });
  return i;
}

/** The highest part number this test has used, so an id that grouping removed is not given out again. */
const highestPartNumber = (test: DraftTest): number => Math.max(test.highest_part ?? 0, ...test.parts.map(p => Number(p.id.slice(1)) || 0));

/** The author groups a part with the one after it, before either is debated. The first keeps its id; the agenda drops the other. */
export function mergeWithNext(test: DraftTest, id: string): DraftTest {
  const { parts } = test;
  const i = indexOfPart(parts, id, 'Group two parts');
  const [a, b] = [parts[i], parts[i + 1]];
  if (!b || a.state !== 'not_started' || b.state !== 'not_started') {
    throw new ActionableError({ goal: 'Group two parts', problem: `${id} has no next part, or one of the two has been debated.`, location: 'lib/debate/draftTest/parts.ts', nextSteps: ['Group only neighbouring parts that have not been debated.'] });
  }
  const merged = makePart(a.id, a.text + a.after + b.text + b.after);
  if (a.fixed || b.fixed) merged.fixed = true;
  return { ...test, highest_part: highestPartNumber(test), parts: [...parts.slice(0, i), merged, ...parts.slice(i + 2)], agenda: test.agenda.filter(x => x !== b.id) };
}

/** The author splits a part that has not been debated, at a character offset in its text. The second half gets a new id, next on the agenda. */
export function splitPartAt(test: DraftTest, id: string, offset: number): DraftTest {
  const { parts } = test;
  const i = indexOfPart(parts, id, 'Split a part');
  const part = parts[i];
  const first = part.text.slice(0, offset);
  const second = part.text.slice(offset) + part.after;
  if (part.state !== 'not_started' || first.trim() === '' || second.trim() === '') {
    throw new ActionableError({ goal: 'Split a part', problem: `${id} has been debated, or the split would leave an empty part.`, location: 'lib/debate/draftTest/parts.ts', nextSteps: ['Split inside the text of a part that has not been debated.'] });
  }
  const number = highestPartNumber(test) + 1;
  const added = `P${number}`;
  const halves = [makePart(part.id, first), makePart(added, second)];
  if (part.fixed) for (const half of halves) half.fixed = true;
  return { ...test, highest_part: number, parts: [...parts.slice(0, i), ...halves, ...parts.slice(i + 1)], agenda: test.agenda.flatMap(x => x === id ? [x, added] : [x]) };
}
