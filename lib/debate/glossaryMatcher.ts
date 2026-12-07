// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The pure glossary matcher (t/1524, t/1527; HLD §3.3 and Second Opinion condition 3).
 *
 * `findGlossaryMatches(text, entries)` finds every occurrence of an entry's term or alias in `text`:
 * case-insensitive, at word boundaries, longest match first, no overlaps. It is built from literal
 * `indexOf` scans and a one-character word test. User text (a term or alias, which an admin can type) is
 * never compiled into a regular expression, so there is no backtracking to attack and no metacharacter to
 * escape; the cost is bounded by (forms x text length) native scans.
 *
 * Ties, when two entries claim the same surface form: an admin entry beats a generated one, then the
 * longer term, then the first id. Suppressed entries never match. Pure, no I/O, runs in the renderer.
 */

import type { DebateGlossaryEntry } from './debateGlossary.js';

export interface GlossaryMatch {
  start: number;
  /** Exclusive end offset. */
  end: number;
  entryId: string;
}

const WORD_CHAR = /^[\p{L}\p{N}_]$/u;

/**
 * Lower-case without changing the string length, so offsets in the lowered copy are offsets in the original.
 * A character whose lower case has a different length (for example U+0130) is kept as it is.
 */
function lowerSameLength(s: string): string {
  let out = '';
  for (const ch of s) {
    const lower = ch.toLowerCase();
    out += lower.length === ch.length ? lower : ch;
  }
  return out;
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && ch !== '' && WORD_CHAR.test(ch);
}

/** The code point that ends just before `index`, or undefined at the start. */
function charBefore(s: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const lo = s.charCodeAt(index - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && index >= 2) {
    const hi = s.charCodeAt(index - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(index - 2, index);
  }
  return s[index - 1];
}

/** The code point that starts at `index`, or undefined at the end. */
function charAt(s: string, index: number): string | undefined {
  if (index >= s.length) return undefined;
  const cp = s.codePointAt(index);
  return cp === undefined ? undefined : String.fromCodePoint(cp);
}

interface Form {
  /** Lower-cased surface form. */
  text: string;
  entry: DebateGlossaryEntry;
}

/** Does `candidate` beat `current` for the same surface form? admin, then longer term, then first id. */
function beats(candidate: DebateGlossaryEntry, current: DebateGlossaryEntry): boolean {
  const ca = candidate.origin === 'admin';
  const cu = current.origin === 'admin';
  if (ca !== cu) return ca;
  if (candidate.term.length !== current.term.length) return candidate.term.length > current.term.length;
  return candidate.id < current.id;
}

function collectForms(entries: readonly DebateGlossaryEntry[]): Form[] {
  const byText = new Map<string, DebateGlossaryEntry>();
  for (const entry of entries) {
    if (entry.suppressed) continue;
    for (const raw of [entry.term, ...(entry.aliases ?? [])]) {
      if (typeof raw !== 'string') continue;
      const text = lowerSameLength(raw.trim().replace(/\s+/g, ' '));
      if (text === '') continue;
      const current = byText.get(text);
      if (current === undefined || beats(entry, current)) byText.set(text, entry);
    }
  }
  // Longest first; equal length in a stable order (the form text) so output never depends on input order.
  return [...byText.entries()]
    .map(([text, entry]) => ({ text, entry }))
    .sort((a, b) => b.text.length - a.text.length || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

/** Claim every free, word-bounded occurrence of `form` in `lowered` (ascending), marking `taken`. */
function claimOccurrences(lowered: string, form: string, entryId: string, taken: Uint8Array, out: GlossaryMatch[]): void {
  const needLeft = isWordChar(charAt(form, 0));
  const needRight = isWordChar(charBefore(form, form.length));
  let from = 0;
  for (;;) {
    const start = lowered.indexOf(form, from);
    if (start === -1) return;
    from = start + 1;
    const end = start + form.length;
    if (needLeft && isWordChar(charBefore(lowered, start))) continue;
    if (needRight && isWordChar(charAt(lowered, end))) continue;
    if (taken.subarray(start, end).some(Boolean)) continue;
    taken.fill(1, start, end);
    out.push({ start, end, entryId });
    from = end;
  }
}

/**
 * Every glossary match in `text`, sorted by start offset. Longest match first: a longer form claims its
 * characters before a shorter one is considered, so "the merged design" wins over "design".
 * Whitespace inside `text` is matched literally (a line break inside a term does not match a term typed
 * with a space). A non-string `text` or an empty entry list gives [].
 */
export function findGlossaryMatches(text: string, entries: readonly DebateGlossaryEntry[]): GlossaryMatch[] {
  if (typeof text !== 'string' || text === '' || !Array.isArray(entries) || entries.length === 0) return [];
  const forms = collectForms(entries);
  if (forms.length === 0) return [];

  const lowered = lowerSameLength(text);
  const taken = new Uint8Array(text.length);
  const matches: GlossaryMatch[] = [];

  for (const { text: form, entry } of forms) claimOccurrences(lowered, form, entry.id, taken, matches);
  return matches.sort((a, b) => a.start - b.start);
}
