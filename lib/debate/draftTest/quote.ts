// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Finding an AI's quote in a text (t/3985). A bill's lines are wrapped and indented, and marks and dashes come in several
// styles, so a quote is matched on its words and their order, and what is kept is the text's own words. Browser-safe.

/** One compared character, and where it stands in the original text. */
interface Mark { c: string; from: number; to: number }

// A run of quotation marks or apostrophes, a dash (two hyphens, en or em), a run of space, or any one other character.
const TOKEN = /(["'`“”‘’„‚]+)|(--+|[–—])|(\s+)|([\s\S])/g;
const QUOTE = '"';
const DASH = '—';

/** The text as compared: one style of mark and dash, one space between words and none beside a dash. */
function fold(text: string): Mark[] {
  const out: Mark[] = [];
  let space: Mark | undefined;
  for (const m of text.matchAll(TOKEN)) {
    const at = { from: m.index, to: m.index + m[0].length };
    if (m[3]) { space = { c: ' ', ...at }; continue; }
    const c = m[1] ? QUOTE : m[2] ? DASH : m[4];
    if (space && out.length > 0 && c !== DASH && out[out.length - 1].c !== DASH) out.push(space);
    space = undefined;
    // One entry for each UTF-16 unit, so a position in the joined string is a position in `out`.
    for (let i = 0; i < c.length; i++) out.push({ c: c[i], ...at });
  }
  return out;
}

/** The words of `text` that `quote` quotes, exactly as `text` has them, or nothing when it does not hold them. */
export function wordsIn(text: string, quote: string): string | undefined {
  if (!quote.trim()) return undefined;
  if (text.includes(quote)) return quote;
  const held = fold(text);
  const sought = fold(quote).map(m => m.c).join('');
  if (!sought) return undefined;
  const at = held.map(m => m.c).join('').indexOf(sought);
  return at < 0 ? undefined : text.slice(held[at].from, held[at + sought.length - 1].to);
}
