// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (t/2509; Design t/2514#2 and #3, docs/ux/aligned-tab.md): the "Aligned" tab, first and default in WHAT. A table of the other items this BDI item agrees with:
// ID | Label | Alignment (a number, two decimals), plus a How cell. The Label opens the item's BDI card inline under its row (the NodeAnchorRow pattern; never navigates);
// How opens the stored rationale above it. Same-camp rows sit in a collapsed group at the bottom. Below 640px the rows stack, keeping explicit table roles.

import { useId, useRef, useState, type ReactNode } from 'react';
import { POV_META } from '@lib/electron-shared/povMeta';
import { ALIGNED_DEFAULTS } from '../../../../../lib/taxonomy/aligned';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { allNodesById } from '../../hooks/useTaxonomyStore/superseded';
import { NodeAnchorBlock, useNodeAnchor } from '../debate-diagnostics/window/entry-tabs/NodeAnchorRow';
import type { TaxRefEdge } from './TaxonomyRefDetail';
import type { AlignedRow } from '../../bridge/types';
import type { AlignedItems } from './useAlignedItems';
import './AlignedTab.css';

const FLOOR = ALIGNED_DEFAULTS.minScore.toFixed(2);
const campLabel = (pov: string): string => (POV_META as Record<string, { label: string } | undefined>)[pov]?.label ?? pov;

/** The reserved phase-2 seam (a synthesised shared statement, Design t/2514#2 section 7): renders nothing and takes no space until a statement exists. */
export function AlignedSharedStatement(_props: { nodeId: string }): null {
  return null;
}

/** How the stored link relates to this item, in words. */
function linkNote(row: AlignedRow): string {
  const direction = row.mutual || row.direction === 'both' ? 'Linked in both directions' : row.direction === 'out' ? 'Link from this item' : 'Link to this item';
  return `${direction}. Approved link, score ${row.score.toFixed(2)}`;
}

/** The edge behind a row, in the shape the BDI card reads, so the card's Knowledge Graph tab has something to show. */
function edgeOf(nodeId: string, row: AlignedRow): TaxRefEdge {
  const inbound = row.direction === 'in';
  return { source: inbound ? row.id : nodeId, target: inbound ? nodeId : row.id, type: 'SUPPORTS', bidirectional: row.mutual, confidence: row.score, rationale: row.rationale ?? '', status: 'approved' };
}

interface RowProps { nodeId: string; row: AlignedRow; taxNodeMap: Map<string, Record<string, unknown>> }

/** One data row plus its two optional disclosure rows (How above, the node card below). */
function AlignedRowView({ nodeId, row, taxNodeMap }: RowProps) {
  const [cardOpen, setCardOpen] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const a = useNodeAnchor({ rowKey: row.id, nodeId: row.id, taxNodeMap, open: cardOpen, onToggle: () => setCardOpen(o => !o) });
  const howId = useId();
  const howBtn = useRef<HTMLButtonElement>(null);
  const hasHow = !!row.rationale && row.rationale.trim() !== '';
  const closeHow = () => { setHowOpen(false); howBtn.current?.focus({ preventScroll: true }); };
  return (
    <>
      <tr role="row" className="aligned-row">
        <td role="cell" className="aligned-cell aligned-cell-id" onClick={() => { if (!a.unknown) a.toggle(); }}>{row.id}</td>
        <td role="cell" className="aligned-cell aligned-cell-label">
          {a.unknown ? (
            <span className="aligned-unknown">{row.id} (unknown node)</span>
          ) : (
            <button
              ref={a.btn}
              type="button"
              className="aligned-label-btn"
              aria-expanded={cardOpen}
              aria-controls={cardOpen ? a.regionId : undefined}
              aria-label={`Open node: ${row.label} (${row.id})`}
              onClick={a.toggle}
              onKeyDown={e => { if (e.key === 'Escape' && cardOpen) { e.stopPropagation(); setCardOpen(false); } }} /* Esc closes the card from the Label too (focus stays on it) */
            >{row.label}</button>
          )}
          <span className="aligned-sub">{campLabel(row.pov)} · {row.category}</span>
        </td>
        <td role="cell" className="aligned-cell aligned-cell-score">{row.score.toFixed(2)}</td>
        <td role="cell" className="aligned-cell aligned-cell-how">
          {hasHow && (
            <button
              ref={howBtn}
              type="button"
              className="aligned-how-btn"
              aria-expanded={howOpen}
              aria-controls={howOpen ? howId : undefined}
              onClick={() => setHowOpen(o => !o)}
              onKeyDown={e => { if (e.key === 'Escape' && howOpen) { e.stopPropagation(); setHowOpen(false); } }}
            >How<span className="aligned-chevron" aria-hidden="true">{howOpen ? '▴' : '▾'}</span></button>
          )}
        </td>
      </tr>
      {howOpen && hasHow && (
        <tr role="row" className="aligned-panel-row">
          <td role="cell" colSpan={4} className="aligned-panel-cell">
            <div id={howId} role="region" aria-label={`How ${row.id} is linked`} className="aligned-how" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); closeHow(); } }}>
              <blockquote className="aligned-quote">{row.rationale}</blockquote>
              <p className="aligned-link-note">{linkNote(row)}</p>
            </div>
          </td>
        </tr>
      )}
      {cardOpen && (
        <tr role="row" className="aligned-panel-row">
          <td role="cell" colSpan={4} className="aligned-panel-cell">
            <NodeAnchorBlock a={a} taxNodeMap={taxNodeMap} allEdges={[edgeOf(nodeId, row)]} />
          </td>
        </tr>
      )}
    </>
  );
}

function ScoreInfo() {
  const tipId = useId();
  return (
    <span className="aligned-info">
      <button type="button" className="aligned-info-btn" aria-label="About the alignment score" aria-describedby={tipId}>i</button>
      <span id={tipId} role="tooltip" className="aligned-tip">Confidence of the approved link between the two items, from {FLOOR} to 1. It is not the probability that people agree.</span>
    </span>
  );
}

function AlignedTable({ nodeId, nodeLabel, rows, taxNodeMap, caption }: { nodeId: string; nodeLabel: string; rows: AlignedRow[]; taxNodeMap: Map<string, Record<string, unknown>>; caption: string }) {
  return (
    <table role="table" className="aligned-table">
      <caption className="aligned-sr-only">{caption} {nodeLabel}</caption>
      <thead role="rowgroup" className="aligned-head">
        <tr role="row">
          <th role="columnheader" scope="col" className="aligned-th">ID</th>
          <th role="columnheader" scope="col" className="aligned-th">Label</th>
          <th role="columnheader" scope="col" className="aligned-th aligned-th-score">Alignment<ScoreInfo /></th>
          <th role="columnheader" scope="col" className="aligned-th aligned-sr-only">How</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(row => <AlignedRowView key={row.id} nodeId={nodeId} row={row} taxNodeMap={taxNodeMap} />)}
      </tbody>
    </table>
  );
}

function Skeleton() {
  return (
    <div className="aligned-skeleton" aria-hidden="true">
      {[0, 1, 2].map(i => <div key={i} className="aligned-skeleton-row" />)}
    </div>
  );
}

function SameCampGroup({ nodeId, nodeLabel, rows, taxNodeMap, camp }: { nodeId: string; nodeLabel: string; rows: AlignedRow[]; taxNodeMap: Map<string, Record<string, unknown>>; camp: string }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return (
    <section className="aligned-same">
      <button type="button" className="aligned-same-btn" aria-expanded={open} aria-controls={regionId} onClick={() => setOpen(o => !o)}>
        Same camp ({rows.length})<span className="aligned-chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div id={regionId} className="aligned-same-body">
          <p className="aligned-same-note">Agreement within {camp}, not across the divide.</p>
          <AlignedTable nodeId={nodeId} nodeLabel={nodeLabel} rows={rows} taxNodeMap={taxNodeMap} caption="Items in the same camp that agree with" />
        </div>
      )}
    </section>
  );
}

export interface AlignedTabProps {
  nodeId: string;
  nodeLabel: string;
  /** The item's camp key (for the same-camp note). */
  pov: string;
  aligned: AlignedItems;
  /** Switches NodeDetail to its Knowledge Graph tab (the empty state's only action). */
  onOpenKnowledgeGraph: () => void;
}

export function AlignedTab({ nodeId, nodeLabel, pov, aligned, onOpenKnowledgeGraph }: AlignedTabProps): ReactNode {
  const taxNodeMap = useTaxonomyStore(s => allNodesById(s)) as unknown as Map<string, Record<string, unknown>>;
  const { status, rows } = aligned;
  const cross = rows.filter(r => !r.sameCamp);
  const same = rows.filter(r => r.sameCamp);
  return (
    <div className="aligned-tab" aria-busy={status === 'loading'}>
      <AlignedSharedStatement nodeId={nodeId} />
      {status === 'loading' && <Skeleton />}
      {status === 'error' && (
        <div className="aligned-state" role="alert">
          <p className="aligned-state-main">Could not load the aligned items.</p>
          <button type="button" className="aligned-text-btn" onClick={aligned.reload}>Retry</button>
        </div>
      )}
      {status === 'ready' && cross.length === 0 && (
        <div className="aligned-state">
          <p className="aligned-state-main">No close agreement with another camp is recorded for this item.</p>
          <p className="aligned-state-sub">
            Only approved links scoring {FLOOR} or higher count as agreement. Other connections are under{' '}
            <button type="button" className="aligned-text-btn" onClick={onOpenKnowledgeGraph}>Knowledge Graph</button>.
          </p>
        </div>
      )}
      {status === 'ready' && cross.length > 0 && (
        <AlignedTable nodeId={nodeId} nodeLabel={nodeLabel} rows={cross} taxNodeMap={taxNodeMap} caption="Items in other camps that agree with" />
      )}
      {status === 'ready' && same.length > 0 && <SameCampGroup nodeId={nodeId} nodeLabel={nodeLabel} rows={same} taxNodeMap={taxNodeMap} camp={campLabel(pov)} />}
    </div>
  );
}
