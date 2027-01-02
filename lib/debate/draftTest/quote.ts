// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Finding an AI's quote in a text (t/3985). A bill's lines are wrapped and indented, and marks and dashes come in several
// styles, so a quote is matched on its words and their order, and what is kept is the text's own words. Browser-safe.

/** One compared character, and where it stands in the original text. */
interface Mark { c: string; from: number; to: number }

// The foot of a printed bill's page, which text taken from its PDF carries in the middle of a sentence or a word
// (t/4011): from "VerDate" to the file's path and bill number, with the bill's short name above and the press line below.
const PAGE_FOOT = String.raw`(?:•[^\n]*\n\s*)?VerDate [\s\S]{0,600}?E:\\BILLS\\[^\n]*\n\s*[A-Z]+\d+[^\S\n]*(?:\n\s*[^\n]*\bwith BILLS[^\S\n]*)?`;

// A run of quotation marks or apostrophes, a dash (two hyphens, en or em), a run of space or page feet, or any one other character.
const TOKEN = new RegExp(String.raw`(["'\x60“”‘’„‚]+)|(--+|[–—])|((?:\s*${PAGE_FOOT})+\s*|\s+)|([\s\S])`, 'gu');
// The same, with a single hyphen inside a word, and a line break, page foot and indent after it, found first, to be passed over.
const JOINING = new RegExp(String.raw`((?<=\p{L})-(?:[^\S\n]*\n(?:\s*${PAGE_FOOT})*\s*)?(?=\p{L}))|${TOKEN.source}`, 'gu');
const QUOTE = '"';
const DASH = '—';

/** The text as compared: one style of mark and dash, one space between words and none beside a dash. */
function fold(text: string, join: boolean): Mark[] {
  const out: Mark[] = [];
  let space: Mark | undefined;
  for (const m of text.matchAll(join ? JOINING : TOKEN)) {
    const [marks, dash, blank, other] = m.slice(join ? 2 : 1);
    if (join && m[1]) continue;
    const at = { from: m.index, to: m.index + m[0].length };
    if (blank) { space = { c: ' ', ...at }; continue; }
    const c = marks ? QUOTE : dash ? DASH : other;
    if (space && out.length > 0 && c !== DASH && out[out.length - 1].c !== DASH) out.push(space);
    space = undefined;
    // One entry for each UTF-16 unit, so a position in the joined string is a position in `out`.
    for (let i = 0; i < c.length; i++) out.push({ c: c[i], ...at });
  }
  return out;
}

function find(text: string, quote: string, join: boolean): string | undefined {
  const held = fold(text, join);
  const sought = fold(quote, join).map(m => m.c).join('');
  if (!sought) return undefined;
  const at = held.map(m => m.c).join('').indexOf(sought);
  return at < 0 ? undefined : text.slice(held[at].from, held[at + sought.length - 1].to);
}

/**
 * The words of `text` that `quote` quotes, exactly as `text` has them, or nothing when it does not hold them. A word
 * split by a hyphen at a line end is looked for last, without its hyphen.
 */
export function wordsIn(text: string, quote: string): string | undefined {
  if (!quote.trim()) return undefined;
  if (text.includes(quote)) return quote;
  return find(text, quote, false) ?? find(text, quote, true);
}
