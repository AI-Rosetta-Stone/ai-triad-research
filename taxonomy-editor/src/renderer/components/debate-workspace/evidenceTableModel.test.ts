// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import type { EvidenceItem } from './evidenceOfDebate';
import {
  NO_FILTERS, filterOptions, filterRows, nextSort, positionWording, qualityWording, sortRows, type EvidenceRow, type SortState,
} from './evidenceTableModel';

const camp = (p: string): string => (p === 'safetyist' ? 'Safetyist' : p);
const doc = (id: string, title: string): EvidenceItem['doc'] => ({ docId: id, title, titleSource: 'doc_meta', idLike: false, url: null, year: null });
const mk = (over: Partial<EvidenceItem>): EvidenceItem => ({ entryId: 'e', speaker: 'safetyist', kind: 'fact', text: 't', quality: null, pov: null, docPosition: null, doc: null, ...over });
const rows = (items: EvidenceItem[], positions?: number[]): EvidenceRow[] => items.map((item, index) => ({ item, index, position: positions?.[index] ?? index + 1 }));
const texts = (r: EvidenceRow[]): string[] => r.map(x => x.item.text);

describe('qualityWording', () => {
  it.each([['precise', 'Precise'], ['qualified', 'Qualified'], ['vague', 'Vague'], [null, 'Not rated'], ['  ', 'Not rated']])('fact %s reads %s', (q, w) => {
    expect(qualityWording(mk({ quality: q }), camp)).toBe(w);
  });
  it('shows an unknown stored fact value as stored', () => {
    expect(qualityWording(mk({ quality: 'abstract' }), camp)).toBe('abstract');
  });
  it.each([
    ['strongly_aligned', 'Strongly aligned with Safetyist view'], ['aligned', 'Aligned with Safetyist view'], ['neutral', 'Neutral on Safetyist view'],
    ['opposed', 'Opposed to Safetyist view'], ['strongly_opposed', 'Strongly opposed to Safetyist view'], ['not_applicable', 'No stance recorded'], [null, 'No stance recorded'],
  ])('key point %s reads %s', (q, w) => {
    expect(qualityWording(mk({ kind: 'keyPoint', quality: q, pov: 'safetyist' }), camp)).toBe(w);
  });
  it('shows an unknown stored stance as stored', () => {
    expect(qualityWording(mk({ kind: 'keyPoint', quality: 'mixed', pov: 'safetyist' }), camp)).toBe('mixed');
  });
});

describe('positionWording', () => {
  it('words supports, disputes and qualifies; neutral or absent shows nothing', () => {
    expect(positionWording('disputes')).toBe('Disputes');
    expect(positionWording('neutral')).toBeNull();
    expect(positionWording(null)).toBeNull();
  });
});

describe('sortRows', () => {
  const all = rows([
    mk({ text: 'b', quality: 'vague', doc: doc('d2', 'Zed') }),
    mk({ text: 'a', quality: 'precise', doc: doc('d1', 'Alpha') }),
    mk({ text: 'c', quality: null }),
    mk({ text: 'd', quality: 'precise', doc: doc('d3', 'alpha two') }),
    mk({ text: 'k', kind: 'keyPoint', quality: 'opposed', pov: 'safetyist' }),
    mk({ text: 'j', kind: 'keyPoint', quality: 'strongly_aligned', pov: 'safetyist' }),
  ]);
  it('no sort is debate order', () => expect(texts(sortRows(all, null))).toEqual(['b', 'a', 'c', 'd', 'k', 'j']));
  it('quality ascending is strength, ties and missing in debate order', () => {
    expect(texts(sortRows(all, { key: 'quality', dir: 'asc' }))).toEqual(['a', 'd', 'b', 'c', 'j', 'k']);
  });
  it('quality descending reverses strength but keeps ties in debate order', () => {
    expect(texts(sortRows(all, { key: 'quality', dir: 'desc' }))).toEqual(['k', 'j', 'c', 'b', 'a', 'd']);
  });
  it('source puts a row with no source last in both directions', () => {
    expect(texts(sortRows(all, { key: 'source', dir: 'asc' })).slice(0, 3)).toEqual(['a', 'd', 'b']);
    expect(texts(sortRows(all, { key: 'source', dir: 'desc' })).slice(0, 3)).toEqual(['b', 'd', 'a']);
  });
  it('statement sorts by position, so S2 comes before S10', () => {
    const r = rows([mk({ text: 'ten' }), mk({ text: 'two' })], [10, 2]);
    expect(texts(sortRows(r, { key: 'statement', dir: 'asc' }))).toEqual(['two', 'ten']);
    expect(texts(sortRows(r, { key: 'statement', dir: 'desc' }))).toEqual(['ten', 'two']);
  });
  it('type sorts key points before facts ascending by wording', () => {
    expect(texts(sortRows(all, { key: 'type', dir: 'asc' })).slice(0, 2)).toEqual(['k', 'j']);
  });
});

describe('nextSort', () => {
  it('cycles ascending, descending, then debate order; a new column starts ascending', () => {
    let s: SortState | null = nextSort(null, 'quality');
    expect(s).toEqual({ key: 'quality', dir: 'asc' });
    s = nextSort(s, 'quality');
    expect(s).toEqual({ key: 'quality', dir: 'desc' });
    expect(nextSort(s, 'quality')).toBeNull();
    expect(nextSort(s, 'source')).toEqual({ key: 'source', dir: 'asc' });
  });
});

describe('filters', () => {
  const q = (i: EvidenceItem): string => qualityWording(i, camp);
  const all = rows([
    mk({ text: 'Grid load doubles', speaker: 'safetyist', quality: 'precise', doc: doc('d1', 'Energy Report') }),
    mk({ text: 'Models improve', speaker: 'accelerationist', quality: 'vague', doc: doc('d2', 'Trends') }),
    mk({ text: 'Energy is cheap', speaker: 'safetyist', kind: 'keyPoint', quality: 'aligned', pov: 'safetyist', doc: doc('d1', 'Energy Report') }),
  ]);
  it('combines two filters and a search', () => {
    const r = filterRows(all, { ...NO_FILTERS, speaker: 'safetyist', type: 'fact', search: 'GRID' }, q);
    expect(texts(r)).toEqual(['Grid load doubles']);
  });
  it('search also matches the source title', () => {
    expect(texts(filterRows(all, { ...NO_FILTERS, search: 'trends' }, q))).toEqual(['Models improve']);
  });
  it('no match gives an empty list', () => {
    expect(filterRows(all, { ...NO_FILTERS, quality: 'Vague', speaker: 'safetyist' }, q)).toEqual([]);
  });
  it('options list only values present, qualities by strength, sources once', () => {
    const o = filterOptions(all, q);
    expect(o.speakers).toEqual(['safetyist', 'accelerationist']);
    expect(o.qualityGroups.facts).toEqual(['Precise', 'Vague']);
    expect(o.qualityGroups.keyPoints).toEqual(['Aligned with Safetyist view']);
    expect(o.sources.map(s => [s.id, s.title])).toEqual([['d1', 'Energy Report'], ['d2', 'Trends']]);
    expect(o.sources.every(s => s.count > 0)).toBe(true);
  });
});
