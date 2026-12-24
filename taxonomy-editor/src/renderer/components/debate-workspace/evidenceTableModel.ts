// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169 (Design t/3168#2/#3, TL t/3169#4): the Evidence page's wording, sort order and filters, pure so each rule is tested without a screen.
// A present-but-unknown quality value shows as stored; a missing one reads "Not rated" / "No stance recorded" (TL t/3169#2).

import type { EvidenceItem } from './evidenceOfDebate';

const FACT_WORDS: Record<string, string> = { precise: 'Precise', qualified: 'Qualified', vague: 'Vague' };
const FACT_RANK: Record<string, number> = { precise: 0, qualified: 1, vague: 2 };
const STANCE_RANK: Record<string, number> = { strongly_aligned: 0, aligned: 1, neutral: 2, opposed: 3, strongly_opposed: 4 };
const STANCE_PHRASE: Record<string, string> = {
  strongly_aligned: 'Strongly aligned with', aligned: 'Aligned with', neutral: 'Neutral on', opposed: 'Opposed to', strongly_opposed: 'Strongly opposed to',
};
const POSITION_WORDS: Record<string, string> = { supports: 'Supports', disputes: 'Disputes', qualifies: 'Qualifies' };

const NOT_RATED = 'Not rated';
const NO_STANCE = 'No stance recorded';

const key = (v: string | null): string => (v ?? '').trim().toLowerCase();
const isNone = (v: string | null): boolean => key(v) === '' || key(v) === 'not_applicable';

/** The chip text of an item. `campLabel` is the topic's label for the key point's camp. */
export function qualityWording(item: Pick<EvidenceItem, 'kind' | 'quality' | 'pov'>, campLabel: (pov: string) => string): string {
  if (item.kind === 'fact') return isNone(item.quality) ? NOT_RATED : (FACT_WORDS[key(item.quality)] ?? item.quality!.trim());
  if (isNone(item.quality)) return NO_STANCE;
  const phrase = STANCE_PHRASE[key(item.quality)];
  if (!phrase) return item.quality!.trim();
  return `${phrase} ${item.pov ? campLabel(item.pov) : 'the'} view`;
}

/** Strength, strongest first: facts (Precise … Vague, an unknown stored value, Not rated), then key points (Strongly aligned … Strongly opposed, an unknown value, No stance recorded). */
export function qualityRank(item: Pick<EvidenceItem, 'kind' | 'quality'>): number {
  const base = item.kind === 'fact' ? 0 : 10;
  const ranks = item.kind === 'fact' ? FACT_RANK : STANCE_RANK;
  if (isNone(item.quality)) return base + 6;
  return base + (ranks[key(item.quality)] ?? 5);
}

/** `Supports` / `Disputes` / `Qualifies` for a fact's `doc_position`; nothing for neutral or absent. */
export function positionWording(docPosition: string | null): string | null {
  return POSITION_WORDS[key(docPosition)] ?? null;
}

export const TYPE_WORDS = { fact: 'Source fact', keyPoint: 'Key point' } as const;

export type SortKey = 'statement' | 'type' | 'quality' | 'evidence' | 'source';
export type SortDir = 'asc' | 'desc';
export interface SortState { key: SortKey; dir: SortDir }

/** Ascending, then descending, then back to debate order (null). */
export function nextSort(current: SortState | null, k: SortKey): SortState | null {
  if (!current || current.key !== k) return { key: k, dir: 'asc' };
  return current.dir === 'asc' ? { key: k, dir: 'desc' } : null;
}

export interface EvidenceRow { item: EvidenceItem; position: number; index: number }

const text = (s: string | null | undefined): string => (s ?? '').toLowerCase();
export const sourceTitleOf = (item: EvidenceItem): string => item.doc?.title ?? item.doc?.docId ?? '';

function compare(k: SortKey, a: EvidenceRow, b: EvidenceRow): number {
  if (k === 'statement') return a.position - b.position;
  if (k === 'quality') return qualityRank(a.item) - qualityRank(b.item);
  if (k === 'type') return TYPE_WORDS[a.item.kind].localeCompare(TYPE_WORDS[b.item.kind]);
  if (k === 'evidence') return text(a.item.text).localeCompare(text(b.item.text));
  // Rows with no source go last in either direction.
  return text(sourceTitleOf(a.item)).localeCompare(text(sourceTitleOf(b.item)));
}

/** Rows in the chosen order. Ties keep debate order; with no sort, debate order. A missing value is last in both directions. */
export function sortRows(rows: readonly EvidenceRow[], sort: SortState | null): EvidenceRow[] {
  if (!sort) return [...rows];
  const sign = sort.dir === 'asc' ? 1 : -1;
  const missing = (r: EvidenceRow): boolean => sort.key === 'source' && !r.item.doc;
  return [...rows].sort((a, b) => {
    const ma = missing(a);
    const mb = missing(b);
    if (ma !== mb) return ma ? 1 : -1;
    if (ma && mb) return a.index - b.index;
    return sign * compare(sort.key, a, b) || a.index - b.index;
  });
}

export interface EvidenceFilters { type: string; speaker: string; quality: string; source: string; search: string }
export const NO_FILTERS: EvidenceFilters = { type: '', speaker: '', quality: '', source: '', search: '' };
export const hasFilters = (f: EvidenceFilters): boolean => Object.values(f).some(v => v.trim() !== '');

/** The wording a Quality filter option is made of, so the list and the match agree. */
export type QualityOf = (item: EvidenceItem) => string;

export function filterRows(rows: readonly EvidenceRow[], f: EvidenceFilters, qualityOf: QualityOf): EvidenceRow[] {
  const needle = f.search.trim().toLowerCase();
  return rows.filter(({ item }) =>
    (!f.type || item.kind === f.type)
    && (!f.speaker || item.speaker === f.speaker)
    && (!f.quality || qualityOf(item) === f.quality)
    && (!f.source || (item.doc?.docId ?? '') === f.source)
    && (!needle || text(item.text).includes(needle) || text(sourceTitleOf(item)).includes(needle)));
}

export interface FilterOptions {
  types: string[]; speakers: string[];
  /** Quality values in strength order, split by the scale they belong to (Design t/3168#4: one flat list mixes two scales). */
  qualityGroups: { facts: string[]; keyPoints: string[] };
  /** Titles A to Z with how many items each has; an id stands in where there is no title. */
  sources: Array<{ id: string; title: string; count: number }>;
}

/** Only values present in this debate: types and speakers in first-seen order, qualities by strength, sources A to Z. */
export function filterOptions(rows: readonly EvidenceRow[], qualityOf: QualityOf): FilterOptions {
  const types = new Set<string>();
  const speakers = new Set<string>();
  const qualities = new Map<string, { rank: number; fact: boolean }>();
  const sources = new Map<string, { title: string; count: number }>();
  for (const { item } of rows) {
    types.add(item.kind);
    speakers.add(item.speaker);
    const q = qualityOf(item);
    if (!qualities.has(q)) qualities.set(q, { rank: qualityRank(item), fact: item.kind === 'fact' });
    if (item.doc) sources.set(item.doc.docId, { title: item.doc.title || item.doc.docId, count: (sources.get(item.doc.docId)?.count ?? 0) + 1 });
  }
  const byStrength = [...qualities.entries()].sort((a, b) => a[1].rank - b[1].rank);
  return {
    types: [...types],
    speakers: [...speakers],
    qualityGroups: { facts: byStrength.filter(([, v]) => v.fact).map(([q]) => q), keyPoints: byStrength.filter(([, v]) => !v.fact).map(([q]) => q) },
    sources: [...sources.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => a.title.localeCompare(b.title)),
  };
}

/** The phone's Sort by options (Design t/3168#4). A sort the table can reach but this list omits (Statement, earliest first) reads as Debate order. */
export const SORT_OPTIONS: ReadonlyArray<{ value: string; label: string; sort: SortState | null }> = [
  { value: '', label: 'Debate order', sort: null },
  { value: 'statement:desc', label: 'Statement: latest first', sort: { key: 'statement', dir: 'desc' } },
  { value: 'type:asc', label: 'Type: A to Z', sort: { key: 'type', dir: 'asc' } },
  { value: 'type:desc', label: 'Type: Z to A', sort: { key: 'type', dir: 'desc' } },
  { value: 'quality:asc', label: 'Quality: strongest first', sort: { key: 'quality', dir: 'asc' } },
  { value: 'quality:desc', label: 'Quality: weakest first', sort: { key: 'quality', dir: 'desc' } },
  { value: 'evidence:asc', label: 'Evidence: A to Z', sort: { key: 'evidence', dir: 'asc' } },
  { value: 'evidence:desc', label: 'Evidence: Z to A', sort: { key: 'evidence', dir: 'desc' } },
  { value: 'source:asc', label: 'Source: A to Z', sort: { key: 'source', dir: 'asc' } },
  { value: 'source:desc', label: 'Source: Z to A', sort: { key: 'source', dir: 'desc' } },
];

export const sortOptionValue = (s: SortState | null): string => (s && !(s.key === 'statement' && s.dir === 'asc') ? `${s.key}:${s.dir}` : '');
