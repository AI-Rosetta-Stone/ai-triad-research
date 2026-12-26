// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3305 (docs/ux/new-topic-flow.md 8.3, mock 09): the page listing the camp nodes without summary evidence. For editors: desktop only.

import { useState } from 'react';
import { useTopic } from '../../topic/TopicProvider';
import { topicSeats } from '../../topic/seats';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { campFile } from '../../hooks/useTaxonomyStore/campFiles';
import type { TabId } from '../../types/taxonomy';
import { useSourceMarks, type SourceMarks } from './useSourceMarks';
import { CampGlyph } from '../shared/CampGlyph';
import { CITED_LABEL, NO_SOURCE_LABEL } from './SourceMark';
import { kindName, unsourcedCsv, unsourcedRows, type Level, type UnsourcedRow } from './unsourcedRows';
import './UnsourcedNodesPage.css';

type Tab = 'all' | Level;

const TAB_LINES: Record<Tab, string> = {
  all: 'No summary links these nodes to a passage in a document. Readers of the hosted site are not shown the cited level.',
  cited: 'These nodes cite a document, but no summary links them to a passage in it.',
  none: 'These nodes cite no document, and no summary links them to one.',
};

const share = (part: number, whole: number): string => (whole === 0 ? '0%' : `${((100 * part) / whole).toFixed(1)}%`);

function download(rows: readonly UnsourcedRow[]): void {
  const url = URL.createObjectURL(new Blob(['\uFEFF', unsourcedCsv(rows)], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'nodes-without-summary-evidence.csv';
  a.click();
  URL.revokeObjectURL(url);
}

const counted = (n: number, unit: string): string => `${n} ${n === 1 ? unit : `${unit}s`}`;

/** The column that fits the tab: documents cited, or debates that used the node. */
function lastColumn(tab: Tab): { head: string; value: (r: UnsourcedRow) => string | number } {
  if (tab === 'cited') return { head: 'Documents cited', value: (r) => counted(r.documents, 'document') };
  if (tab === 'none') return { head: 'Debates that used it', value: (r) => counted(r.debates, 'debate') };
  return { head: 'State', value: (r) => (r.level === 'cited' ? CITED_LABEL : NO_SOURCE_LABEL) };
}

function RowTable({ rows, tab }: { rows: readonly UnsourcedRow[]; tab: Tab }) {
  const open = useTaxonomyStore((s) => s.navigateToNode);
  const column = lastColumn(tab);
  if (rows.length === 0) return <p className="unsourced-note">No nodes here.</p>;
  return (
    <table className="unsourced-table">
      <thead><tr><th>Node</th><th>Perspective</th><th>Kind</th><th>{column.head}</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td><button type="button" className="unsourced-node" onClick={() => open(r.campKey as TabId, r.id)}>{r.label}</button></td>
            <td><span className="unsourced-camp" data-camp={r.campPrefix}><CampGlyph camp={r.campKey} size={14} /> {r.camp}</span></td>
            <td>{kindName(r.kind)}</td>
            <td>{column.value(r)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Listing({ marks }: { marks: SourceMarks & { kind: 'marks' } }) {
  const topic = useTopic();
  const state = useTaxonomyStore();
  const [tab, setTab] = useState<Tab>('all');
  const camps = topicSeats(topic).map((seat) => ({ key: seat.key, prefix: seat.prefix, label: seat.label, nodes: campFile(state, seat.key)?.nodes ?? [] }));
  const rows = unsourcedRows(marks, camps);
  const total = camps.reduce((n, c) => n + c.nodes.length, 0);
  const tabs: [Tab, string][] = [['all', 'All'], ['cited', CITED_LABEL], ['none', NO_SOURCE_LABEL]];
  const inTab = (t: Tab) => (t === 'all' ? rows : rows.filter((r) => r.level === t));
  return (
    <>
      <p className="unsourced-share">{rows.length} of {total} camp nodes ({share(rows.length, total)})</p>
      {marks.notIndexed > 0 && (
        <p className="unsourced-note">{marks.notIndexed === 1 ? '1 node is not in the source index yet, so it is not counted here.' : `${marks.notIndexed} nodes are not in the source index yet, so they are not counted here.`}</p>
      )}
      <div className="unsourced-bar">
        <div className="unsourced-tabs" role="group" aria-label="State">
          {tabs.map(([key, label]) => (
            <button key={key} type="button" className="unsourced-tab" aria-pressed={tab === key} onClick={() => setTab(key)}>{label} {inTab(key).length}</button>
          ))}
        </div>
        <button type="button" className="btn btn-sm" onClick={() => download(inTab(tab))}>Export as a table</button>
      </div>
      <p className="unsourced-note">{TAB_LINES[tab]}</p>
      <div className="unsourced-scroll"><RowTable rows={inTab(tab)} tab={tab} /></div>
    </>
  );
}

export function UnsourcedNodesPage() {
  const marks = useSourceMarks();
  const topic = useTopic();
  if (import.meta.env.VITE_TARGET === 'web') return null;
  return (
    <div className="unsourced-page">
      <h1>Nodes without summary evidence</h1>
      <p className="unsourced-note">{topic.manifest.topic.name}</p>
      {marks.kind === 'marks' && <Listing marks={marks} />}
      {marks.kind === 'unchecked' && <p className="unsourced-note">We could not check which nodes have a source.</p>}
      {marks.kind === 'none' && <p className="unsourced-note">Source marks are off for this topic.</p>}
    </div>
  );
}
