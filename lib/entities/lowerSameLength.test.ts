// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { lowerSameLength } from './lowerSameLength.js';
import { buildAliasMatchers, scanAliases } from './aliasScan.js';
// The vocabulary locator lives in lib/translation, whose tests are not in the CI vitest include list (they need the data
// repo's dictionaries); its offset regression (t/1763) is pinned here so it runs in CI.
import { locateOccurrences } from '../translation/locator.js';

const ent = (id: string, name: string, aliases: string[] = []) => ({ id, name, aliases, status: 'approved' });

describe('lowerSameLength (t/1763)', () => {
  it('is toLowerCase for text whose lowercase keeps its length', () => {
    for (const s of ['', 'ChatGPT', 'ÀÉÎÕÜ straße STRASSE', 'DŽ ǅ', 'Ａｂｃ', '人工智能 AI', 'ẞ']) expect(lowerSameLength(s), s).toBe(s.toLowerCase());
  });

  it('lowers per code point, so a Greek capital sigma is always σ (toLowerCase makes a word-final one ς, as .NET ToLowerInvariant never does)', () => {
    expect(lowerSameLength('ΣΑΣ')).toBe('σασ');
    expect('ΣΑΣ'.toLowerCase()).toBe('σας');
  });

  it("keeps the length when toLowerCase would grow it: 'İ' becomes 'i', not 'i' plus a combining dot", () => {
    expect('İ'.toLowerCase()).toHaveLength(2); // the premise
    expect(lowerSameLength('İ')).toBe('i');
    expect(lowerSameLength('İstanbul İZMİR')).toBe('istanbul izmir');
    for (const s of ['İ', 'aİb', 'İİİ', 'xİ😀İ', 'ǅİ']) expect(lowerSameLength(s), s).toHaveLength(s.length);
  });

  it('handles astral characters per code point and never splits a surrogate pair', () => {
    expect(lowerSameLength('😀A𐐀')).toBe('😀a𐐨'); // 𐐀 (Deseret capital) lowers to 𐐨, both two units
    expect(lowerSameLength('😀A𐐀')).toHaveLength('😀A𐐀'.length);
  });
});

describe('the alias scanner keeps offsets and written-case quotes after a length-changing character (t/1763)', () => {
  const text = 'İstanbul hosts the PENTAGON liaison. Later ChatGPT and CHATGPT appear.';
  const matchers = buildAliasMatchers([ent('e-pent', 'Pentagon'), ent('e-gpt', 'ChatGPT')]);

  it('quotes are the text as written and offsets index the NFC text', () => {
    const hits = scanAliases(text, matchers);
    expect(hits.map((h) => h.quote)).toEqual(['PENTAGON', 'ChatGPT', 'CHATGPT']);
    for (const h of hits) expect(text.slice(h.offset, h.offset + h.length)).toBe(h.quote);
  });

  it('an alias that itself contains a length-changing letter matches the written text', () => {
    const m = buildAliasMatchers([ent('e-ist', 'İstanbul')]);
    const hits = scanAliases('Visit İstanbul and ISTANBUL and istanbul.', m);
    expect(hits.map((h) => h.quote)).toEqual(['İstanbul', 'ISTANBUL', 'istanbul']);
    for (const h of hits) expect('Visit İstanbul and ISTANBUL and istanbul.'.slice(h.offset, h.offset + h.length)).toBe(h.quote);
  });

  it('many length-changing characters before the mention do not shift it', () => {
    const t = `${'İ'.repeat(50)} then ChatGPT`;
    const [h] = scanAliases(t, matchers);
    expect(h.quote).toBe('ChatGPT');
    expect(h.offset).toBe(t.indexOf('ChatGPT'));
  });
});

describe('the vocabulary locator keeps offsets after a length-changing character (t/1763)', () => {
  const term = (colloquial_term: string) => ({ colloquial_term, status: 'do_not_use_bare' }) as never;

  it('offset and length index the original text', () => {
    const text = 'İstanbul İ İ and then the Gospel was read; later a GOSPEL appears.';
    const occ = locateOccurrences(text, [term('gospel')]);
    expect(occ).toHaveLength(2);
    for (const o of occ) {
      expect(text.slice(o.offset, o.offset + o.length).toLowerCase()).toBe('gospel');
      expect(o.context_before + text.slice(o.offset, o.offset + o.length) + o.context_after).toBe(text);
    }
    expect(occ.map((o) => o.offset)).toEqual([text.indexOf('Gospel'), text.indexOf('GOSPEL')]);
  });

  it('a term with a length-changing letter is located by its written length', () => {
    const text = 'Der İstanbul, Bericht zitiert İSTANBUL zweimal.';
    const occ = locateOccurrences(text, [term('İstanbul')]);
    expect(occ.map((o) => text.slice(o.offset, o.offset + o.length))).toEqual(['İstanbul', 'İSTANBUL']);
  });
});
