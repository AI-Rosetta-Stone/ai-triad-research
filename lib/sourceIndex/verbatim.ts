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

/** formatVerbatim cut at `maxChars`, with '…' appended when it was cut. Replaces every `.slice()` on a verbatim,
 *  which would cut an array's JSON or a span in the middle of the join. */
export function previewVerbatim(v: Verbatim | undefined | null, maxChars: number): string {
  const text = formatVerbatim(v);
  return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars))}…` : text;
}

/** Comparison text only, never displayed or stored: the non-blank spans joined with ONE space, in order. The same
 *  rule as the evidence-union twins (t/1112 a): a span is kept as written, and only a blank one is dropped. */
export function comparisonText(v: Verbatim | undefined | null): string {
  return rawSpans(v).filter((s) => s.trim() !== '').join(' ');
}
