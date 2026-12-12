// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1889 (docs/ux/debate-statement-readability.md §4.2): a long statement stored as one block is shown as paragraphs, at render time only (never
// written back). Pure and conservative: when a guard is unsure it does not split, because a long paragraph is acceptable and a broken sentence is not.

const MIN_WORDS_TO_SPLIT = 90;
const PARA_MIN_SENTENCES = 3;
const PARA_MIN_WORDS = 60;
const MAX_PARAGRAPHS = 6;
const LAST_MIN_SENTENCES = 2;

/** A sentence that starts with one of these refers back to the one before it, so a paragraph never breaks before it. */
const BACK_REFERENCE = new Set(['that', 'this', 'these', 'those', 'it', 'its', 'they', 'such', 'so', 'then', 'but', 'and', 'because', 'which', 'yes', 'no', 'fine']);
const ABBREVIATIONS = new Set(['e.g.', 'i.e.', 'vs.', 'etc.', 'mr.', 'mrs.', 'ms.', 'dr.', 'st.', 'no.', 'inc.', 'corp.', 'ltd.', 'u.s.', 'u.k.', 'e.u.']);
const CLOSERS = new Set(['"', '”', "'", '’', ')', ']']);

/** A heading, quote, bullet or numbered line: structure this splitter does not understand, so it never splits such text. */
const HAS_STRUCTURE = /^\s*([#>*+-]|\d+[.)])\s/m;

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

/** The whitespace-delimited token that ends at index `end` (inclusive). */
function tokenEndingAt(text: string, end: number): string {
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  return text.slice(start, end + 1);
}

/** A number token such as "53." after a short capital label ("SB 53.", "Section 5.") is a name, not the end of a sentence. */
function isNumberedLabel(text: string, end: number): boolean {
  const tok = tokenEndingAt(text, end);
  if (!/^\d+\.$/.test(tok)) return false;
  const before = text.slice(0, end - tok.length + 1).trimEnd();
  const prev = before.slice(before.lastIndexOf(' ') + 1);
  return /^[A-Z]{1,4}$/.test(prev) || /^(Section|Article|Art|Sec|No|Rule)$/.test(prev);
}

/** Whether the punctuation at `i` (with its trailing closing quotes consumed to `j`) ends a sentence: followed by whitespace then not a lowercase letter, and outside a quoted span. */
function endsSentence(text: string, i: number, j: number, quoted: boolean): boolean {
  if (quoted) return false;
  if (j + 1 >= text.length || !/\s/.test(text[j + 1])) return false;
  const next = /\S/.exec(text.slice(j + 1))?.[0] ?? '';
  if (!next || /\p{Ll}/u.test(next)) return false;
  if (text[i] === '.' && (ABBREVIATIONS.has(tokenEndingAt(text, i).toLowerCase()) || isNumberedLabel(text, i))) return false;
  return true;
}

/** The quote state after the character at `i`: a straight quote toggles, a curly opener opens, a curly closer closes. */
function quoteStateAfter(ch: string, quoted: boolean): boolean {
  if (ch === '“') return true;
  if (ch === '”') return false;
  return ch === '"' ? !quoted : quoted;
}

/** From the punctuation at `i`: the index of its last trailing closing quote or bracket, and whether a closing quote ended the quoted span. */
function trailingClosers(text: string, i: number, quoted: boolean): { j: number; q: boolean } {
  let j = i;
  let q = quoted;
  while (j + 1 < text.length && CLOSERS.has(text[j + 1])) { j++; if (text[j] === '”' || text[j] === '"') q = false; }
  return { j, q };
}

const isTerminal = (ch: string): boolean => ch === '.' || ch === '?' || ch === '!';

/** Split into sentences, or null when the text has structure this splitter does not understand. */
export function splitSentences(text: string): string[] | null {
  if (HAS_STRUCTURE.test(text)) return null;
  const out: string[] = [];
  let quoted = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (!isTerminal(text[i])) { quoted = quoteStateAfter(text[i], quoted); continue; }
    const { j, q } = trailingClosers(text, i, quoted);
    if (endsSentence(text, i, j, q)) { out.push(text.slice(from, j + 1).trim()); from = j + 1; }
    quoted = q;
    i = j;
  }
  const tail = text.slice(from).trim();
  if (tail) out.push(tail);
  return out;
}

const startsWithBackReference = (s: string): boolean => BACK_REFERENCE.has((/^[\p{L}']+/u.exec(s)?.[0] ?? '').toLowerCase());

function groupSentences(sentences: string[]): string[][] {
  const groups: string[][] = [];
  let cur: string[] = [];
  let words = 0;
  sentences.forEach((s, k) => {
    cur.push(s);
    words += wordCount(s);
    const next = sentences[k + 1];
    if (next !== undefined && cur.length >= PARA_MIN_SENTENCES && words >= PARA_MIN_WORDS && !startsWithBackReference(next)) {
      groups.push(cur); cur = []; words = 0;
    }
  });
  if (cur.length) groups.push(cur);
  return groups;
}

/** A tail with fewer than 2 sentences joins the paragraph before it; more than 6 paragraphs fold the extras into the last. */
function tidy(groups: string[][]): string[][] {
  const g = groups.map(x => [...x]);
  if (g.length > 1 && g[g.length - 1].length < LAST_MIN_SENTENCES) g[g.length - 2].push(...(g.pop() as string[]));
  while (g.length > MAX_PARAGRAPHS) g[g.length - 2].push(...(g.pop() as string[]));
  return g;
}

/** The text a statement shows: unchanged when short, when it already has a blank line, or when a guard is unsure; otherwise split into paragraphs with a blank line between them. */
export function paragraphsForDisplay(text: string): string {
  if (wordCount(text) <= MIN_WORDS_TO_SPLIT || /\n[ \t]*\n/.test(text)) return text;
  if (HAS_STRUCTURE.test(text)) return text;
  const sentences = splitSentences(text.replace(/\s*\n\s*/g, ' '));
  if (!sentences || sentences.length < PARA_MIN_SENTENCES) return text;
  const groups = tidy(groupSentences(sentences));
  return groups.length < 2 ? text : groups.map(g => g.join(' ')).join('\n\n');
}
