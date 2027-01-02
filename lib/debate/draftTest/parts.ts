// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Splits a draft into parts that are exact slices of the author's text (t/3790). No AI call: the draft leaves the machine at the sort, not here. Browser-safe.

import { splitSentences } from '../claimSentences.js';
import { ActionableError } from '../errors.js';
import type { DraftPart, DraftTest } from './types.js';

const TITLE_WORDS = 8;
const HEADING_MAX_CHARS = 80;

const BLANK_LINES = /\n[ \t\r]*\n\s*/g;
/** A number or letter that opens a list item: "1.", "2)", "3.1", "(a)", "b)", "c.", "(iv)", "B.". */
const MARKER = String.raw`(?:\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+|\((?:\d+|[a-z]|[ivx]+)\)|(?:[a-zA-Z]|[ivx]+)\)|(?:[a-z]|[A-H]|[ivx]+)\.)`;
/** A line that opens an item or a section ("Section 4 Appeals", "Article 5", "§ 6"). "section 4 of the Act" wrapped onto a new line is not one. */
const NUMBERED_LINE = new RegExp(String.raw`\n(?=[ \t]*(?:${MARKER}[ \t]|(?:Section|SECTION|Sec\.|SEC\.|Article)[ \t]+\d+(?:\.\d+)*[.:)]?(?=[ \t]*(?:\r?\n|$|[—–A-Z-]))|§[ \t]*\d))`, 'g');
/** A numbered, lettered or bulleted item. */
const LIST_ITEM = new RegExp(String.raw`^(?:${MARKER}|[-*•])[ \t]`);
/** A numbered or lettered item; the group is its number. */
const NUMBERED_ITEM = new RegExp(String.raw`^(${MARKER})[ \t]`);
/** This many unmarked short lines in a row are a list, not headings stacked on one body. */
const LIST_RUN = 3;

/** The start of a bill's heading in capitals ("SECTION 1.", "SEC. 2.", "TITLE I"). */
const CAPITAL_HEADING = /^(?:SECTION|SEC\.|TITLE|SUBTITLE|CHAPTER|PART)[ \t]+(?:\d+[A-Z]?|[IVXLC]+)(?![A-Za-z0-9])/;
/** The clause that ends a bill's front matter. */
const ENACTING = /^(?:be it (?:further )?enacted\b|the people of [^\n]{0,80}do enact)/i;
/** A bill's title block is shorter than this. A longer run of text above an enacting line is a preamble, cut as usual. */
const FRONT_MATTER_MAX_WORDS = 300;

/** A bill's heading (t/3980): all capitals, with or without a closing period, on one line or several. */
export const isCapitalHeading = (text: string): boolean => CAPITAL_HEADING.test(text) && !/[a-z]/.test(text);

/**
 * Which units always stand with what follows them (t/3980): a bill's capital headings, its enacting line, and the title
 * block above that line.
 */
function billLeads(units: readonly string[]): boolean[] {
  const enacting = units.findIndex(u => ENACTING.test(u.trim()));
  const front = enacting > 0 && units.slice(0, enacting).join(' ').split(/\s+/).length <= FRONT_MATTER_MAX_WORDS;
  return units.map((u, i) => i === enacting || (front && i < enacting) || isCapitalHeading(u.trim()));
}

/** One short line that ends no sentence: what a heading looks like, and also what an unpunctuated list item looks like. */
export function isShortLine(unit: string): boolean {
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

/** Slices of the draft, each with its headings. Leading blank space stays with the first. */
function units(draft: string): string[] {
  const starts = unitStarts(draft);
  const slices = starts.map((s, i) => draft.slice(s, starts[i + 1]));
  if (starts.length > 0 && starts[0] === 0 && slices.length > 1 && slices[0].trim() === '') slices.splice(0, 2, slices[0] + slices[1]);
  const out: string[] = [];
  let held: string[] = [];
  // A bill's title block is several short lines, not a list.
  const leads = billLeads(slices);
  let bill = false;
  const isList = (): boolean => !bill && held.length >= LIST_RUN && held.every(s => !s.trim().startsWith('#') && !LIST_ITEM.test(s.trim()));
  slices.forEach((slice, i) => {
    bill ||= leads[i];
    if (leads[i] || isHeading(slices, i)) { held.push(slice); return; }
    // Text after a run of short lines keeps the last of them: it is the text's heading (a title block, then "Scope").
    if (isList()) out.push(...held.slice(0, -1), held[held.length - 1] + slice);
    else out.push(held.join('') + slice);
    held = [];
    bill = false;
  });
  if (isList()) out.push(...held);
  else if (held.length > 0) out.push(held.join(''));   // a heading with nothing after it
  return out;
}

/** A bill's own section heading at the start of a line. Law the bill quotes opens with quote marks, so never matches. */
const BILL_SECTION = /^[ \t]*(?:SECTION|SEC\.)[ \t]+\d+[A-Z]?\./gm;
/** The heading of a group of sections, which goes with the section under it. */
const BILL_GROUP = /^[ \t]*(?:TITLE|SUBTITLE|Subtitle|CHAPTER|PART)[ \t]+(?:\d+|[IVXLC]+|[A-Z])(?![A-Za-z0-9])/;
/** A line that opens a lettered item. */
const LETTERED = /^[ \t]*\(([a-z]+)\)[ \t]/gm;

/** Where the part of a section starts: at its heading, or at the title or subtitle headings above it. */
function startWithGroups(draft: string, heading: number): number {
  let start = heading;
  for (;;) {
    const before = draft.slice(0, start).trimEnd();
    const blank = [...before.matchAll(BLANK_LINES)].pop();
    const paragraph = blank ? blank.index + blank[0].length : 0;
    const from = before.lastIndexOf('\n', paragraph - 1) + 1;
    if (paragraph >= start || !BILL_GROUP.test(before.slice(from))) return start;
    start = from;
  }
}

/**
 * Where each subsection after "(a)" starts. Only the next letter in order counts, so the "(i)" of a list under a
 * paragraph is not taken for the subsection after "(h)": that one is followed by "(ii)".
 */
function subsectionStarts(section: string): number[] {
  const marks = [...section.matchAll(LETTERED)];
  const starts: number[] = [];
  let next = 'a';
  marks.forEach((m, i) => {
    if (m[1] !== next || (next === 'i' && marks[i + 1]?.[1] === 'ii')) return;
    if (next !== 'a') starts.push(m.index);
    next = String.fromCharCode(next.charCodeAt(0) + 1);
  });
  return starts;
}

/**
 * A draft laid out as a bill is cut at its sections and their "(a)" subsections (t/3980#3), not at every paragraph.
 * The title block goes with the first section; a longer preamble is cut as any other text. Undefined for a draft that
 * has no section heading in capitals.
 */
function billSlices(draft: string): string[] | undefined {
  const headings = [...draft.matchAll(BILL_SECTION)].map(m => m.index);
  if (headings.length === 0) return undefined;
  const sections = headings.map(h => startWithGroups(draft, h));
  const preamble = draft.slice(0, sections[0]);
  const long = preamble.trim().split(/\s+/).length > FRONT_MATTER_MAX_WORDS;
  const cuts = sections.flatMap((start, i) => {
    const end = sections[i + 1] ?? draft.length;
    return [start, ...subsectionStarts(draft.slice(headings[i], end)).map(at => headings[i] + at)];
  });
  if (!long) cuts[0] = 0;
  const slices = cuts.map((c, i) => draft.slice(c, cuts[i + 1]));
  return long ? [...units(preamble), ...slices] : slices;
}

/** The first line's first words, without heading or list markers. */
export function partTitle(text: string): string {
  const line = (text.trim().split('\n')[0] ?? '').replace(/^#+\s*/, '').replace(LIST_ITEM, '').trim();
  const words = line.split(/\s+/);
  return words.length > TITLE_WORDS ? `${words.slice(0, TITLE_WORDS).join(' ')}…` : line;
}

/** A listed problem's title (t/3971): the whole first sentence of its description, never cut, without its full stop. */
export function problemTitle(what: string): string {
  const first = splitSentences(what.trim())[0]?.text ?? '';
  return first.replace(/(?<!\.)\.$/, '');
}

function makePart(id: string, slice: string): DraftPart {
  const text = slice.trimEnd();
  return { id, title: partTitle(text), text, after: slice.slice(text.length), state: 'not_started', entry_ids: [] };
}

/**
 * The parts of a draft. Joined by {@link joinDraft} they are the draft again, character for character. An empty draft has
 * none. Short parts are never merged and there is no limit on their number: only the author groups them (t/3770#9).
 * A bill is the exception: see {@link billSlices}.
 */
export function splitDraft(draft: string): DraftPart[] {
  return (billSlices(draft) ?? units(draft)).map((slice, i) => makePart(`P${i + 1}`, slice));
}

/** A line that names a section: Markdown, "Section 4", "§ 6", or a short numbered line. */
export const SECTION_LINE = new RegExp(String.raw`^(?:#{1,6}[ \t]|(?:Section|SECTION|Sec\.|SEC\.|Article|ARTICLE)[ \t]+\d|§[ \t]*\d|\d+(?:\.\d+)*\.?[ \t]+[A-Z])`);

/** An item in capitals, "(A) SCOPE" or "(IV) SCOPE", which {@link LIST_ITEM} does not take. "(AI) SYSTEMS" is not one. */
const CAPITAL_ITEM = /^\((?:[A-Z]|[IVX]+)\)[ \t]/;

/** A line that carries a bill's heading on: capitals, and not a list item or the next heading. */
const continuesHeading = (line: string | undefined): boolean =>
  !!line && /[A-Z]/.test(line) && !/[a-z]/.test(line) && !LIST_ITEM.test(line) && !CAPITAL_ITEM.test(line) && !CAPITAL_HEADING.test(line);

/**
 * The bill heading starting at line `i`, and the last line it takes. Text from a PDF leaves a blank line between the
 * lines of one heading (t/3984), so blank lines are stepped over until the heading reaches its period.
 */
function wholeHeading(lines: readonly string[], i: number): { heading: string; last: number } {
  const whole = [lines[i]];
  let last = i;
  for (;;) {
    let next = last + 1;
    while (lines[next] === '' && !whole[whole.length - 1].endsWith('.')) next++;
    if (!continuesHeading(lines[next])) return { heading: whole.join(' '), last };
    whole.push(lines[next]);
    last = next;
  }
}

/** The section headings of a text, in order. A bill's capital heading is taken whole, though it may run over lines. */
export function sectionHeadings(text: string): string[] {
  const lines = text.split('\n').map(l => l.trim());
  const found: string[] = [];
  // Once a bill has shown a capital heading, a short numbered line is a wrapped line with its printed number (t/3984).
  let bill = false;
  for (let i = 0; i < lines.length; i++) {
    if (isCapitalHeading(lines[i])) {
      const { heading, last } = wholeHeading(lines, i);
      found.push(heading);
      i = last;
      bill = true;
    } else if (!bill && SECTION_LINE.test(lines[i]) && isShortLine(lines[i])) found.push(lines[i]);
  }
  return found;
}

/** The section heading a text opens with, if it opens with one. */
export function openingHeading(text: string): string | undefined {
  const lines = text.trim().split('\n').map(l => l.trim());
  if (isCapitalHeading(lines[0])) return wholeHeading(lines, 0).heading;
  return SECTION_LINE.test(lines[0]) && isShortLine(lines[0]) ? lines[0] : undefined;
}

/**
 * What a part's nodes are matched against (t/3770#9 point 8): the part, under the nearest section heading before it when
 * the part does not open with one of its own.
 */
export function withSectionHeading(parts: readonly DraftPart[], id: string): string {
  const i = indexOfPart(parts, id, 'Match a part to the taxonomy');
  const { text } = parts[i];
  if (openingHeading(text) !== undefined) return text;
  const heading = sectionHeadings(joinDraft(parts.slice(0, i))).pop();
  return heading ? `${heading}\n${text}` : text;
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
