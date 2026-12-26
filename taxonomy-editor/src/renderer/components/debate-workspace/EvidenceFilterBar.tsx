// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169 (Design t/3168#4): the Evidence page's search and filter bar. From 640 px: one wrapping row (search first, then four selects, then Clear filters).
// Below it: search on its own row, then a Filters button (with how many are set) and Sort by; the selects open under the button, closed by default.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { EvidenceItem } from './evidenceOfDebate';
import {
  SORT_OPTIONS, TYPE_WORDS, filterOptions, hasFilters, sortOptionValue,
  type EvidenceFilters, type EvidenceRow, type SortState,
} from './evidenceTableModel';
import { useQualityOf } from './EvidenceParts';

const SEARCH_DELAY_MS = 200;

interface SelectProps { label: string; value: string; onChange: (v: string) => void; children: React.ReactNode }

function Select({ label, value, onChange, children }: SelectProps) {
  return (
    <label>
      {label}
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="">All</option>
        {children}
      </select>
    </label>
  );
}

const opts = (list: ReadonlyArray<{ value: string; text: string }>): React.ReactNode => list.map(o => <option key={o.value} value={o.value}>{o.text}</option>);

/** The search box applies 200 ms after typing stops; Esc clears it. */
function SearchBox({ value, onApply }: { value: string; onApply: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const latest = useRef(onApply);
  latest.current = onApply;
  // t/3535: the box takes only a value it didn't send itself. Its own search comes back after the reader may have typed on, so writing it would lose those keys.
  // Taken while rendering: a late effect would write over text typed after the redraw.
  const sent = useRef(value);
  const [applied, setApplied] = useState(value);
  if (value !== applied) { setApplied(value); if (value !== sent.current) setDraft(value); }
  useEffect(() => {
    if (draft === value) return undefined;
    const t = setTimeout(() => { sent.current = draft; latest.current(draft); }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [draft, value]);
  return (
    <label className="evidence-search">
      Search evidence
      <input
        type="search" value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape' && draft !== '') { e.stopPropagation(); setDraft(''); sent.current = ''; latest.current(''); } }}
      />
    </label>
  );
}

interface SelectsProps { rows: readonly EvidenceRow[]; filters: EvidenceFilters; set: (patch: Partial<EvidenceFilters>) => void; speakerLabel: (s: string) => string }

function FilterSelects({ rows, filters, set, speakerLabel }: SelectsProps) {
  const qualityOf = useQualityOf();
  const o = useMemo(() => filterOptions(rows, qualityOf), [rows, qualityOf]);
  const same = (q: string): { value: string; text: string } => ({ value: q, text: q });
  return (
    <>
      <Select label="Type" value={filters.type} onChange={v => set({ type: v })}>{opts(o.types.map(t => ({ value: t, text: TYPE_WORDS[t as EvidenceItem['kind']] })))}</Select>
      <Select label="Speaker" value={filters.speaker} onChange={v => set({ speaker: v })}>{opts(o.speakers.map(s => ({ value: s, text: speakerLabel(s) })))}</Select>
      <Select label="Quality" value={filters.quality} onChange={v => set({ quality: v })}>
        {o.qualityGroups.facts.length > 0 && <optgroup label="Source facts">{opts(o.qualityGroups.facts.map(same))}</optgroup>}
        {o.qualityGroups.keyPoints.length > 0 && <optgroup label="Key points">{opts(o.qualityGroups.keyPoints.map(same))}</optgroup>}
      </Select>
      <Select label="Source" value={filters.source} onChange={v => set({ source: v })}>{opts(o.sources.map(s => ({ value: s.id, text: `${s.title} (${s.count})` })))}</Select>
    </>
  );
}

export interface FilterBarProps extends Omit<SelectsProps, 'set'> {
  onChange: (f: EvidenceFilters) => void; clear: () => void;
  sort: SortState | null; onSortBy: (s: SortState | null) => void;
  wide: boolean; filtersOpen: boolean; setFiltersOpen: (open: boolean) => void;
}

const setCount = (f: EvidenceFilters): number => [f.type, f.speaker, f.quality, f.source].filter(Boolean).length;

function SortBy({ sort, onSortBy }: { sort: SortState | null; onSortBy: (s: SortState | null) => void }) {
  return (
    <label className="evidence-sortby">
      Sort by
      <select value={sortOptionValue(sort)} onChange={e => onSortBy(SORT_OPTIONS.find(o => o.value === e.target.value)?.sort ?? null)}>
        {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

export function FilterBar({ rows, filters, onChange, clear, speakerLabel, sort, onSortBy, wide, filtersOpen, setFiltersOpen }: FilterBarProps) {
  const set = (patch: Partial<EvidenceFilters>): void => onChange({ ...filters, ...patch });
  const clearBtn = hasFilters(filters) ? <button type="button" className="evidence-link" onClick={clear}>Clear filters</button> : null;
  const selects = <FilterSelects rows={rows} filters={filters} set={set} speakerLabel={speakerLabel} />;
  const search = <SearchBox value={filters.search} onApply={v => set({ search: v })} />;
  if (wide) return <div className="evidence-filters" role="group" aria-label="Filter evidence">{search}{selects}{clearBtn}</div>;
  const n = setCount(filters);
  return (
    <div className="evidence-filters evidence-filters-phone" role="group" aria-label="Filter evidence">
      {search}
      <div className="evidence-phone-row">
        <button type="button" className="evidence-filters-btn" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>{n > 0 ? `Filters (${n})` : 'Filters'}</button>
        <SortBy sort={sort} onSortBy={onSortBy} />
      </div>
      {filtersOpen && <div className="evidence-phone-selects">{selects}{clearBtn}</div>}
    </div>
  );
}
