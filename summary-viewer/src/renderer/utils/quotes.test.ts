// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3435: the shared verbatim-quote rules (utils/quotes.ts) — the stored shape is one quote
// (old summaries) or a list (t/3395 format), and the PDF find seeds with the first quote that
// is actually in the page text.

import { describe, expect, it } from 'vitest';
import { asQuoteList, selectSeedQuote } from './quotes';

describe('asQuoteList', () => {
  it('passes a single quote through as one entry', () => {
    expect(asQuoteList('one quote')).toEqual(['one quote']);
  });

  it('keeps a list in stored order', () => {
    expect(asQuoteList(['first', 'second'])).toEqual(['first', 'second']);
  });

  it('drops empty and whitespace-only strings (Design, p/426#29)', () => {
    expect(asQuoteList(['', '  ', 'real', ''])).toEqual(['real']);
  });

  it('treats null, undefined and an empty list as no quote', () => {
    expect(asQuoteList(null)).toEqual([]);
    expect(asQuoteList(undefined)).toEqual([]);
    expect(asQuoteList([])).toEqual([]);
  });

  it('drops non-string entries defensively', () => {
    expect(asQuoteList(['real', 42 as unknown as string, null as unknown as string])).toEqual(['real']);
  });
});

describe('selectSeedQuote', () => {
  it('returns null when there is no quote', () => {
    expect(selectSeedQuote(null, ['page'])).toBeNull();
    expect(selectSeedQuote(undefined, ['page'])).toBeNull();
    expect(selectSeedQuote([], ['page'])).toBeNull();
    expect(selectSeedQuote(['', '  '], ['page'])).toBeNull();
  });

  it('seeds with the single quote', () => {
    expect(selectSeedQuote('the quote', ['page text'])).toBe('the quote');
  });

  it('seeds with the first quote that occurs in the page text', () => {
    expect(selectSeedQuote(['absent', 'present'], ['xx present yy'])).toBe('present');
  });

  it('falls back to the first quote when none occurs (TL, p/163#118)', () => {
    expect(selectSeedQuote(['absent one', 'absent two'], ['page text'])).toBe('absent one');
  });

  it('falls back to the first quote when the page text is not extracted yet', () => {
    expect(selectSeedQuote(['first', 'second'], [])).toBe('first');
  });

  it('searches every page', () => {
    expect(selectSeedQuote(['on page two'], ['page one', 'page two here'])).toBe('on page two');
  });
});