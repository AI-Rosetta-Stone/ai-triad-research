// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3435: verbatim-quote handling shared by DocumentPane and PdfViewer. A saved key point's
// verbatim is one quote (string) on old summaries and a list of quotes on new ones (t/3395
// makes list-shaped points common); both shapes must render. Kept pure so the rules can be
// tested without a DOM (vitest runs in the node environment).

/** One quote or a list of them, as stored on a key point. */
export type VerbatimQuotes = string | string[] | null | undefined;

/** Normalise to the list of non-empty-after-trim quotes, in stored order. Empty strings are dropped (Design, p/426#29). */
export function asQuoteList(verbatim: VerbatimQuotes): string[] {
  // No null guard: null/undefined fall through to the filter, which drops them (mutation C2, t/3435).
  const list = Array.isArray(verbatim) ? verbatim : [verbatim];
  return list.filter((q): q is string => typeof q === 'string' && q.trim().length > 0);
}

/**
 * Pick the quote to seed the PDF find with: the first one that actually occurs in the
 * extracted page text; when none occurs, the first non-empty one, so an unfindable first
 * quote does not leave the reader with nothing (TL p/163#118, Design p/426#29).
 * Returns null when there is nothing to seed with.
 */
export function selectSeedQuote(verbatim: VerbatimQuotes, pageTexts: string[]): string | null {
  const quotes = asQuoteList(verbatim);
  if (quotes.length === 0) return null;
  // No pageTexts guard: an empty list makes every `some` false, so `find` falls back to quotes[0].
  return quotes.find(q => pageTexts.some(text => text.includes(q))) ?? quotes[0];
}