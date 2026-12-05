// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The ONE shared helper for a `Verbatim` quote (t/1112 b, t/1222): a string, or an array of spans.
 *
 * Contract (CL t/1112#7, TL t/1112#9): a multi-span quote is carried as an array wherever it is stored or shown.
 * Spans are joined with one space ONLY for comparison, never for display or storage. Every reader uses these
 * functions; none re-implements them.
 */

import type { Verbatim } from './types.js';

/** The raw string spans of a value, in order: a string is one span, an array is its string elements, anything else
 *  is none. Not yet filtered for blanks. */
function rawSpans(v: Verbatim | undefined | null): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.filter((s): s is string => typeof s === 'string');
  return [];
}

/** The non-empty spans, trimmed, in order. A string gives one span; [] or undefined gives []. */
export function verbatimSpans(v: Verbatim | undefined | null): string[] {
  return rawSpans(v).map((s) => s.trim()).filter((s) => s !== '');
}

/** The display form: each span in double quotes, joined by ' ... ', or '' when there are no spans.
 *  A plain string prints as `"text"`. */
export function formatVerbatim(v: Verbatim | undefined | null): string {
  return verbatimSpans(v).map((s) => `"${s}"`).join(' ... ');
}

/** The on-screen form (t/1235): like `formatVerbatim` but each span is in typographic quotes (“…”). The ' ... ' join
 *  stays outside the quotes. Use this for display only; `formatVerbatim` (straight quotes) stays for prompts and
 *  anything machine-read. The helper supplies the marks, so a caller must not add its own around the result. */
export function formatVerbatimDisplay(v: Verbatim | undefined | null): string {
  return verbatimSpans(v).map((s) => `“${s}”`).join(' ... ');
}

const cpLength = (s: string): number => Array.from(s).length;

/** The display form cut to at most `maxChars` code points (so a cut never splits a surrogate pair), with '…' after
 *  the cut. Replaces every `.slice()` on a verbatim, which would cut an array in the middle of the join (CL t/1222#2).
 *  The cut is always inside a span or between spans: a cut span is closed with its quote and the ellipsis stays
 *  OUTSIDE it (`"first span" ... "second sp"…`), and the result never ends on ' ... ' or on a bare quote. */
export function previewVerbatim(v: Verbatim | undefined | null, maxChars: number): string {
  const full = formatVerbatim(v);
  if (cpLength(full) <= maxChars) return full;
  const budget = maxChars - 1; // room for the ellipsis
  if (budget < 1) return maxChars >= 1 ? '…' : '';
  let out = '';
  let used = 0;
  verbatimSpans(v).some((span, i) => {
    const prefix = i > 0 ? ' ... ' : '';
    const piece = `${prefix}"${span}"`;
    if (used + cpLength(piece) <= budget) {
      out += piece;
      used += cpLength(piece);
      return false;
    }
    const room = budget - used - cpLength(prefix) - 2; // code points of the span that still fit between the quotes
    const part = room >= 1 ? Array.from(span).slice(0, room).join('').trimEnd() : '';
    if (part !== '') out += `${prefix}"${part}"`;
    return true;
  });
  return `${out}…`;
}

/** Comparison text only, never displayed or stored: the non-blank spans joined with ONE space, in order. The same
 *  rule as the evidence-union twins (t/1112 a): a span is kept as written, and only a blank one is dropped. */
export function comparisonText(v: Verbatim | undefined | null): string {
  return rawSpans(v).filter((s) => s.trim() !== '').join(' ');
}
