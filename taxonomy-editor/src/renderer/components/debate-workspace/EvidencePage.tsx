// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169 (Design t/3168#2/#3, TL t/3169#4): the Evidence view. Every item collected for the debate's statements, in a table (640 px and up) or a list below it,
// sortable by each column and filterable by type, speaker, quality, source and a text search. Sort and filters are kept per debate, so going to a statement
// and pressing Back finds the page as it was.

import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useTopicSeats } from '../../topic/seats';
import { EvidenceContext } from './EvidenceContext';
import type { EvidenceItem } from './evidenceOfDebate';
import {
  NO_FILTERS, TYPE_WORDS, filterOptions, filterRows, hasFilters, nextSort, sortRows,
  type EvidenceFilters, type EvidenceRow, type SortKey, type SortState,
} from './evidenceTableModel';
import { QualityCell, SourceButton, typeWord, useQualityOf, useWide } from './EvidenceParts';
import { revealInTranscript } from './revealInTranscript';
import { turnLabel } from './glossary/editorLogic';
import './EvidenceParts.css';

interface Kept { sort: SortState | null; filters: EvidenceFilters }
const kept = new Map<string, Kept>();

const COLUMNS: ReadonlyArray<{ key: SortKey; label: string }> = [
  { key: 'statement', label: 'Statement' }, { key: 'type', label: 'Type' }, { key: 'quality', label: 'Quality' }, { key: 'evidence', label: 'Evidence' }, { key: 'source', label: 'Source' },
];

function useKeptState(debateId: string): { sort: SortState | null; setSort: (s: SortState | null) => void; filters: EvidenceFilters; setFilters: (f: EvidenceFilters) => void } {
  const start = kept.get(debateId);
  const [sort, setSort] = useState<SortState | null>(start?.sort ?? null);
  const [filters, setFilters] = useState<EvidenceFilters>(start?.filters ?? NO_FILTERS);
  useEffect(() => { kept.set(debateId, { sort, filters }); }, [debateId, sort, filters]);
  return { sort, setSort, filters, setFilters };
}

/** The statement's speaker as the topic names it. */
function useSpeakerLabel(): (speaker: string) => string {
  const seats = useTopicSeats();
  return useCallback((speaker: string) => seats.find(s => s.key === speaker)?.label ?? speaker, [seats]);
}

function StatementLink({ row, debateId, speakerLabel }: { row: EvidenceRow; debateId: string; speakerLabel: (s: string) => string }) {
  const label = turnLabel(row.position - 1);
  return (
    <button type="button" className="evidence-link" aria-label={`Go to statement ${label}`} onClick={() => revealInTranscript({ entryId: row.item.entryId, debateId })}>
      {`${label} \u00B7 ${speakerLabel(row.item.speaker)}`}
    </button>
  );
}

interface FilterBarProps {
  rows: readonly EvidenceRow[]; filters: EvidenceFilters; onChange: (f: EvidenceFilters) => void;
  sort: SortState | null; onSortBy: (s: SortState | null) => void; showSortBy: boolean; speakerLabel: (s: string) => string;
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: ReadonlyArray<{ value: string; text: string }> }) {
  return (
    <label>
      {label}
      <select value={value} onChange={e => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.text}</option>)}
      </select>
    </label>
  );
}

function FilterBar({ rows, filters, onChange, sort, onSortBy, showSortBy, speakerLabel }: FilterBarProps) {
  const qualityOf = useQualityOf();
  const o = useMemo(() => filterOptions(rows, qualityOf), [rows, qualityOf]);
  const set = (patch: Partial<EvidenceFilters>): void => onChange({ ...filters, ...patch });
  return (
    <div className="evidence-filters" role="group" aria-label="Filter evidence">
      <Select label="Type" value={filters.type} onChange={v => set({ type: v })} options={o.types.map(t => ({ value: t, text: TYPE_WORDS[t as EvidenceItem['kind']] }))} />
      <Select label="Speaker" value={filters.speaker} onChange={v => set({ speaker: v })} options={o.speakers.map(s => ({ value: s, text: speakerLabel(s) }))} />
      <Select label="Quality" value={filters.quality} onChange={v => set({ quality: v })} options={o.qualities.map(q => ({ value: q, text: q }))} />
      <Select label="Source" value={filters.source} onChange={v => set({ source: v })} options={o.sources.map(s => ({ value: s.id, text: s.title }))} />
      <label>
        Search
        <input type="search" value={filters.search} placeholder="Evidence or source" onChange={e => set({ search: e.target.value })} />
      </label>
      {showSortBy && (
        <label>
          Sort by
          <select value={sort ? `${sort.key}:${sort.dir}` : ''} onChange={e => onSortBy(parseSortValue(e.target.value))}>
            <option value="">Debate order</option>
            {COLUMNS.flatMap(c => [
              <option key={`${c.key}:asc`} value={`${c.key}:asc`}>{`${c.label} (ascending)`}</option>,
              <option key={`${c.key}:desc`} value={`${c.key}:desc`}>{`${c.label} (descending)`}</option>,
            ])}
          </select>
        </label>
      )}
    </div>
  );
}

/** The phone's Sort by select carries key:dir; empty is debate order. */
function parseSortValue(v: string): SortState | null {
  const [key, dir] = v.split(':');
  return key ? { key: key as SortKey, dir: dir === 'desc' ? 'desc' : 'asc' } : null;
}

const ariaSort = (sort: SortState | null, k: SortKey): 'ascending' | 'descending' | 'none' => (sort?.key !== k ? 'none' : sort.dir === 'asc' ? 'ascending' : 'descending');

interface RowsProps { rows: readonly EvidenceRow[]; debateId: string; speakerLabel: (s: string) => string; open: number | null; setOpen: (index: number | null) => void }

function EvidenceTable({ rows, sort, onSort, debateId, speakerLabel, open, setOpen }: RowsProps & { sort: SortState | null; onSort: (k: SortKey) => void }) {
  return (
    <div className="evidence-scroll">
      <table className="evidence-table">
        <thead>
          <tr>
            {COLUMNS.map(c => (
              <th key={c.key} scope="col" aria-sort={ariaSort(sort, c.key)}>
                <button type="button" className="evidence-sort-btn" onClick={() => onSort(c.key)}>{c.label}{sort?.key === c.key ? (sort.dir === 'asc' ? ' \u25B2' : ' \u25BC') : ''}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.index}>
              <td><StatementLink row={r} debateId={debateId} speakerLabel={speakerLabel} /></td>
              <td>{typeWord(r.item)}</td>
              <td><QualityCell item={r.item} /></td>
              <td className="evidence-text">{r.item.text}</td>
              <td><SourceButton item={r.item} open={open === r.index} onToggle={o => setOpen(o ? r.index : null)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EvidenceBlocks({ rows, debateId, speakerLabel, open, setOpen }: RowsProps) {
  return (
    <ul className="evidence-list">
      {rows.map(r => (
        <li key={r.index} className="evidence-block">
          <StatementLink row={r} debateId={debateId} speakerLabel={speakerLabel} />
          <span>{typeWord(r.item)}</span>
          <span><QualityCell item={r.item} /></span>
          <span className="evidence-text">{r.item.text}</span>
          <SourceButton item={r.item} open={open === r.index} onToggle={o => setOpen(o ? r.index : null)} />
        </li>
      ))}
    </ul>
  );
}

function EvidenceNotice({ children, onRetry }: { children: string; onRetry?: () => void }) {
  return (
    <section className="evidence-page" aria-labelledby="evidence-page-title">
      <h2 id="evidence-page-title">Evidence collected for this debate</h2>
      <p className="evidence-empty" role={onRetry ? 'alert' : 'status'}>
        {children}
        {onRetry && <button type="button" className="evidence-link" onClick={onRetry}>Retry</button>}
      </p>
    </section>
  );
}

/** A published community copy fetches its diagnostics only now, when Evidence is opened (t/3169#6). */
export function EvidencePage(props: { debateId: string; transcript: ReadonlyArray<{ id: string }> }) {
  const { evidence, published, requested, fetch, gone, request, retry } = useContext(EvidenceContext);
  useEffect(() => { if (published) request(); }, [published, request]);
  if (published && evidence.total === 0) {
    if (requested && fetch === 'error') return <EvidenceNotice onRetry={retry}>Couldn&apos;t load this debate&apos;s evidence.</EvidenceNotice>;
    if (!requested || fetch !== 'idle') return <EvidenceNotice>Loading evidence. This can take a moment for a long debate.</EvidenceNotice>;
    if (gone) return <EvidenceNotice>This debate&apos;s evidence is no longer available.</EvidenceNotice>;
    return <EvidenceNotice>No evidence was collected for this debate.</EvidenceNotice>;
  }
  return <EvidenceTablePage {...props} />;
}

function EvidenceTablePage({ debateId, transcript }: { debateId: string; transcript: ReadonlyArray<{ id: string }> }) {
  const { evidence } = useContext(EvidenceContext);
  const wide = useWide();
  const qualityOf = useQualityOf();
  const speakerLabel = useSpeakerLabel();
  const { sort, setSort, filters, setFilters } = useKeptState(debateId);
  const [open, setOpen] = useState<number | null>(null);
  const positions = useMemo(() => new Map(transcript.map((e, i) => [e.id, i + 1])), [transcript]);
  const all = useMemo<EvidenceRow[]>(() => evidence.items.map((item, index) => ({ item, index, position: positions.get(item.entryId) ?? index + 1 })), [evidence.items, positions]);
  const shown = useMemo(() => sortRows(filterRows(all, filters, qualityOf), sort), [all, filters, qualityOf, sort]);
  return (
    <section className="evidence-page" aria-labelledby="evidence-page-title">
      <h2 id="evidence-page-title">Evidence collected for this debate</h2>
      <p className="evidence-intro">{`${evidence.total} items collected from our sources. Being listed does not mean a statement used it.`}</p>
      <p className="evidence-legend">Precise: names a specific figure or event. Qualified: true under stated conditions. Aligned or opposed: how a key point sits with a camp&apos;s view.</p>
      <FilterBar rows={all} filters={filters} onChange={setFilters} sort={sort} onSortBy={setSort} showSortBy={!wide} speakerLabel={speakerLabel} />
      <p className="evidence-count" role="status">{`Showing ${shown.length} of ${all.length}`}</p>
      {shown.length === 0 ? (
        <p className="evidence-empty">
          No items match.
          {hasFilters(filters) && <button type="button" className="evidence-link" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>}
        </p>
      ) : wide
        ? <EvidenceTable rows={shown} sort={sort} onSort={k => setSort(nextSort(sort, k))} debateId={debateId} speakerLabel={speakerLabel} open={open} setOpen={setOpen} />
        : <EvidenceBlocks rows={shown} debateId={debateId} speakerLabel={speakerLabel} open={open} setOpen={setOpen} />}
    </section>
  );
}
