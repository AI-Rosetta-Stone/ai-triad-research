// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Splits a draft into parts that are exact slices of the author's text (t/3790). No AI call: the draft leaves the machine at the sort, not here. Browser-safe.

import { ActionableError } from '../errors.js';
import type { DraftPart } from './types.js';

/** Above this many parts, neighbours are grouped (spec 4.2). */
export const MAX_PARTS = 8;
const TITLE_WORDS = 8;
const HEADING_MAX_CHARS = 80;

const BLANK_LINES = /\n[ \t\r]*\n\s*/g;
/** A line that opens a numbered item: "1.", "2)", "3.1", "Section 4", "Article 5", "§ 6". */
const NUMBERED_LINE = /\n(?=[ \t]*(?:\d+(?:\.\d+)*[.)][ \t]|\d+(?:\.\d+)+[ \t]|(?:Section|Sec\.|Article)[ \t]+\d|§[ \t]*\d))/g;

/** A heading stands with what follows it: a Markdown heading, or one short line that ends no sentence. */
function isHeading(unit: string): boolean {
  const line = unit.trim();
  if (line.includes('\n')) return false;
  return line.startsWith('#') || (line.length <= HEADING_MAX_CHARS && !/[.;:!?]["'”’)]?$/.test(line));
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
  let held = '';
  for (const slice of slices) {
    if (isHeading(slice)) { held += slice; continue; }
    out.push(held + slice);
    held = '';
  }
  if (held) out.push(held);   // a heading with nothing after it
  return out;
}

/** Joins the shortest neighbouring pair until there are at most `max`, keeping a headed section's start where it can. */
function group(slices: string[], max: number): string[] {
  const out = [...slices];
  const headed = (s: string): boolean => isHeading(s.trim().split('\n')[0]);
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
  const line = (text.trim().split('\n')[0] ?? '').replace(/^#+\s*|^\s*(?:\d+(?:\.\d+)*[.)]?|[-*•])\s+/, '').trim();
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

export function joinDraft(parts: readonly DraftPart[]): string {
  return parts.map(p => p.text + p.after).join('');
}

function indexOfPart(parts: readonly DraftPart[], id: string, goal: string): number {
  const i = parts.findIndex(p => p.id === id);
  if (i < 0) throw new ActionableError({ goal, problem: `There is no part ${id}.`, location: 'lib/debate/draftTest/parts.ts', nextSteps: ['Use an id from draft_test.parts.'] });
  return i;
}

const nextId = (parts: readonly DraftPart[]): string => `P${Math.max(0, ...parts.map(p => Number(p.id.slice(1)) || 0)) + 1}`;

/** The author groups a part with the one after it, before either is debated. The first keeps its id. */
export function mergeWithNext(parts: readonly DraftPart[], id: string): DraftPart[] {
  const i = indexOfPart(parts, id, 'Group two parts');
  const [a, b] = [parts[i], parts[i + 1]];
  if (!b || a.state !== 'not_started' || b.state !== 'not_started') {
    throw new ActionableError({ goal: 'Group two parts', problem: `${id} has no next part, or one of the two has been debated.`, location: 'lib/debate/draftTest/parts.ts', nextSteps: ['Group only neighbouring parts that have not been debated.'] });
  }
  const merged = makePart(a.id, a.text + a.after + b.text + b.after);
  if (a.fixed || b.fixed) merged.fixed = true;
  return [...parts.slice(0, i), merged, ...parts.slice(i + 2)];
}

/** The author splits a part that has not been debated, at a character offset in its text. The second half gets a new id. */
export function splitPartAt(parts: readonly DraftPart[], id: string, offset: number): DraftPart[] {
  const i = indexOfPart(parts, id, 'Split a part');
  const part = parts[i];
  const first = part.text.slice(0, offset);
  const second = part.text.slice(offset) + part.after;
  if (part.state !== 'not_started' || first.trim() === '' || second.trim() === '') {
    throw new ActionableError({ goal: 'Split a part', problem: `${id} has been debated, or the split would leave an empty part.`, location: 'lib/debate/draftTest/parts.ts', nextSteps: ['Split inside the text of a part that has not been debated.'] });
  }
  const halves = [makePart(part.id, first), makePart(nextId(parts), second)];
  if (part.fixed) for (const half of halves) half.fixed = true;
  return [...parts.slice(0, i), ...halves, ...parts.slice(i + 1)];
}
