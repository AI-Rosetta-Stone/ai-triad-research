// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The DISPLAY end of an evidence span (t/1778, TL ruling t/1598#4): a stored span can end mid-sentence (an unpunctuated list or table
 * line, a glued 'word.Word' join), so the reader would show half a sentence. At READ time the display end is extended to the next
 * sentence terminal in the canonical text, never past the next paragraph break. The stored offsets are not touched: the display end
 * is a separate number, and the claim store is never written. Pure, $0, no model.
 *
 * Offsets are UTF-16 code units, like the stored ones.
 *
 * Rules, in order:
 *   1. A span whose text already ends at a sentence terminal (. ! ? or … with closing quotes/brackets and a footnote number after
 *      it) is unchanged.
 *   2. A paragraph break is a blank line (a newline, optional spaces or tabs, a newline). The display end never passes the start
 *      of the next break at or after the stored end. A span that already ends at or past a break is unchanged.
 *   3. Otherwise the end moves to just after the first sentence terminal before that break (with its closing quotes or brackets
 *      and a footnote number), or to the break itself (trailing spaces trimmed) when there is no terminal before it.
 *
 * A '.' is a terminal when what follows it is the end of the text, whitespace, or (the glued join 'word.Word') a capital letter; it is not
 * a terminal inside a decimal number ('3.5': a digit follows, so no rule above applies), after a single capital letter ('J. Smith'), after a listed abbreviation ('e.g.', 'Dr.',
 * 'U.S.'), or when the next word starts with a lowercase letter ('e.g. foo', 'vs. bar'). '!' and '?' are terminals when followed by the
 * end, whitespace or closers.
 */

const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'cf', 'vs', 'etc', 'al', 'dr', 'mr', 'mrs', 'ms', 'prof', 'st', 'inc', 'ltd', 'corp', 'co', 'no', 'nos', 'fig', 'figs', 'eq', 'eqs', 'sec', 'u.s', 'u.k', 'u.n', 'e.u', 'approx', 'dept', 'est', 'jr', 'sr',
]);

const CLOSERS = new Set(['"', "'", ')', ']', '”', '’', '»']);
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/u.test(c);
const isUpper = (c: string | undefined): boolean => c !== undefined && /\p{Lu}/u.test(c);
const isLower = (c: string | undefined): boolean => c !== undefined && /\p{Ll}/u.test(c);
const isDigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';

/** The first blank-line break at or after `from`: its start index, or -1 when there is none. */
function nextBreak(text: string, from: number): number {
  const re = /\n[ \t]*\n/g;
  re.lastIndex = from;
  const m = re.exec(text);
  return m ? m.index : -1;
}

/** After a terminal at `i`: skip closing quotes/brackets, then a footnote number (1 to 3 digits) that stands alone. Returns the index just past them. */
function afterTerminal(text: string, i: number): number {
  let j = i + 1;
  while (j < text.length && (CLOSERS.has(text[j]) || text[j] === '*')) j++;
  let k = j;
  while (k < text.length && isDigit(text[k]) && k - j < 3) k++;
  return k > j && (k >= text.length || isSpace(text[k]) || CLOSERS.has(text[k])) ? k : j;
}

/** How far back `wordBefore` looks: the longest listed abbreviation is 6 characters, so a longer run cannot be one and is not walked (Security p/232#58: a hostile 'a.a.a...' text would otherwise cost O(n^2)). */
const WORD_LOOKBACK = 12;

/** The word (letters, dots) ending just before the '.' at `i`, lowercased; at most WORD_LOOKBACK characters (the last ones of a longer run). */
function wordBefore(text: string, i: number): string {
  let s = i;
  while (s > 0 && i - s < WORD_LOOKBACK && /[\p{L}.]/u.test(text[s - 1])) s--;
  return text.slice(s, i).toLowerCase();
}

const isStopChar = (c: string | undefined): boolean => c === '.' || c === '!' || c === '?' || c === '…';

/** True when the '.' at `i` is not a sentence end whatever follows it: a lone or inner dot, an initial, a listed abbreviation. */
function dotNeverEnds(text: string, i: number): boolean {
  const prev = text[i - 1];
  if (prev === undefined || isSpace(prev)) return true; // a lone '.', or '...' after a space
  if (prev === '.' || text[i + 1] === '.') return true; // an ellipsis or an inner dot of 'U.S.': the last dot decides
  const word = wordBefore(text, i);
  return (word.length === 1 && isUpper(prev)) || ABBREVIATIONS.has(word); // 'J. Smith', 'Dr. Jones'
}

/** What follows a '.' that could end a sentence (index `j` is just past its closers and footnote number). */
function dotFollowedByBoundary(text: string, i: number, j: number): boolean {
  const next = text[j];
  if (next === undefined) return true;
  if (!isSpace(next)) return isUpper(next); // 'word.Word': a capital glued to the period
  let k = j;
  while (k < text.length && isSpace(text[k])) k++;
  return k >= text.length || !isLower(text[k]); // 'e.g. foo' and 'vs. bar' continue; 'Done. The next' ends
}

/** True when the '.', '!', '?' or '…' at `i` ends a sentence. */
function isTerminal(text: string, i: number): boolean {
  const c = text[i];
  if (c === '!' || c === '?' || c === '…') {
    const next = text[afterTerminal(text, i)];
    return next === undefined || isSpace(next);
  }
  if (c !== '.' || dotNeverEnds(text, i)) return false;
  return dotFollowedByBoundary(text, i, afterTerminal(text, i));
}

/** The index of the last character of `t` that is not part of a trailing footnote number or closing quotes and brackets; -1 when none. */
function lastCoreIndex(t: string): number {
  let j = t.length - 1;
  while (j >= 0 && isDigit(t[j]) && t.length - 1 - j < 3) j--;
  while (j >= 0 && (CLOSERS.has(t[j]) || t[j] === '*')) j--;
  return j;
}

/** True when `text` (a span's text) already ends at a sentence terminal, with closers and a footnote number allowed after it. */
function endsAtTerminal(text: string): boolean {
  const t = text.replace(/\s+$/u, '');
  const j = lastCoreIndex(t);
  if (j < 0) return false;
  const c = t[j];
  if (c === '!' || c === '?' || c === '…') return true;
  if (c !== '.') return false;
  if (j >= 1 && isDigit(t[j - 1]) && j < t.length - 1 && isDigit(t[j + 1])) return false; // a decimal, not a sentence end
  const word = wordBefore(t, j);
  return !(word.length === 1 && isUpper(t[j - 1])) && !ABBREVIATIONS.has(word);
}

/** The end just after the first sentence terminal in [from, cap), or the break position `cap` (trailing spaces trimmed) when there is none. */
function endWithin(canonical: string, from: number, cap: number): number {
  for (let i = from; i < cap; i++) {
    if (isStopChar(canonical[i]) && isTerminal(canonical, i)) return afterTerminal(canonical, i);
  }
  let stop = cap;
  while (stop > from && (canonical[stop - 1] === ' ' || canonical[stop - 1] === '\t')) stop--;
  return stop;
}

const validSpan = (n: number, start: number, end: number): boolean => Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= n && start <= end;

/**
 * The display end for the stored span [start, end) of `canonical`. Always in [end, length of canonical]; `end` itself when the span
 * already ends at a terminal, ends at or past a paragraph break, or the span is malformed (start/end out of range or reversed).
 */
export function displayEndOf(canonical: string, start: number, end: number): number {
  const n = canonical.length;
  if (!validSpan(n, start, end) || endsAtTerminal(canonical.slice(start, end))) return end;
  const brk = nextBreak(canonical, end);
  const cap = brk === -1 ? n : brk;
  return cap <= end ? end : endWithin(canonical, end, cap);
}
