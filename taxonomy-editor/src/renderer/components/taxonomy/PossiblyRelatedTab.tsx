// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513, t/2579, t/2581 (PI; Design t/2558, t/2581#3): the "Possibly Aligned" tab: items in other camps the matcher links to this BDI item. The caption above the rows is the ONE unverified
// notice. A table: ID | Label | chevron; rows are in score order and carry no strength, camp or provenance line. The ID and the Label open the item's pop-out BDI card (WhyNodePopover, anchored
// to the clicked element). A row with a rationale expands to show it, under the row: the chevron button is the one keyboard toggle (aria-expanded), and a click anywhere else on the row
// (except the ID and Label) toggles it for mouse and touch. ONE "Expand all / Collapse all" control sits on the caption's line, shown with two or more rationales. Same-camp rows sit in a
// collapsed group at the bottom. Below 640px the rows stack, keeping explicit table roles.

import { useId, useState, type ReactNode } from 'react';
import { usePovMeta } from '../edge-browser/usePovMeta';
import { ALIGNED_DEFAULTS } from '../../../../../lib/taxonomy/aligned';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { allNodesById } from '../../hooks/useTaxonomyStore/superseded';
import { WhyNodePopover } from '../debate-workspace/WhyNodePopover'; // t/2579: the pop-out node card a taxonomy reference opens in a debate; reused, not rebuilt
import type { AlignedRow } from '../../bridge/types';
import type { PossiblyRelated } from './usePossiblyRelated';
import './PossiblyRelatedTab.css';

const FLOOR = ALIGNED_DEFAULTS.minScore.toFixed(2);

/** The one label above the rows (Design t/2558#2; the wording is t/2580#2: it says what did the matching): visible, not a tooltip, not dismissible. */
export const POSSIBLY_RELATED_CAPTION = 'An AI model judged one item to support the other. Not checked by a person; some of these are not real matches.';

/** The reserved phase-2 seam (a synthesised shared statement, Design t/2514#2 section 7): renders nothing and takes no space until a statement exists. */
export function PossiblyRelatedSharedStatement(_props: { nodeId: string }): null {
  return null;
}

const hasRationale = (row: AlignedRow): boolean => !!row.rationale && row.rationale.trim() !== '';

interface RowProps { row: AlignedRow; taxNodeMap: Map<string, Record<string, unknown>>; open: boolean; onToggle: () => void }

/** One data row plus its rationale row. The ID and the Label open the item's pop-out node card (t/2579); the chevron is the one keyboard toggle for the rationale (t/2581). */
function PossiblyRelatedRowView({ row, taxNodeMap, open, onToggle }: RowProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null); // the element that opened the card (the card is anchored to it and returns focus to it)
  const unknown = !taxNodeMap.has(row.id); // an id the taxonomy no longer has stays plain text
  const toggleCard = (el: HTMLElement) => setAnchor(cur => (cur === el ? null : el));
  const panelId = useId();
  const expandable = hasRationale(row);
  // Whole-row click (mouse and touch only): everything except the ID and Label buttons and the chevron, which act for themselves. The card is portaled but React events bubble through
  // it, so a click inside the card is not a click on the row: only a target that is really inside this row counts.
  const onRowClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
    const t = e.target as HTMLElement;
    if (!e.currentTarget.contains(t) || t.closest('.prel-id-btn, .prel-label-btn, .prel-chevron-btn')) return;
    onToggle();
  };
  return (
    <>
      <tr role="row" className={`prel-row${expandable ? ' prel-row-toggle' : ''}`} onClick={expandable ? onRowClick : undefined}>
        <td role="cell" className="prel-cell prel-cell-id">
          {unknown ? row.id : (
            <button type="button" className="prel-id-btn" aria-haspopup="dialog" aria-expanded={anchor?.classList.contains('prel-id-btn') ?? false} aria-label={`Open node: ${row.label} (${row.id})`} onClick={e => toggleCard(e.currentTarget)}>{row.id}</button>
          )}
        </td>
        <td role="cell" className="prel-cell prel-cell-label">
          {unknown ? (
            <span className="prel-unknown">{row.id} (unknown node)</span>
          ) : (
            <button type="button" className="prel-label-btn" aria-haspopup="dialog" aria-expanded={anchor?.classList.contains('prel-label-btn') ?? false} aria-label={`Open node: ${row.label} (${row.id})`} onClick={e => toggleCard(e.currentTarget)}>{row.label}</button>
          )}
          {anchor && <WhyNodePopover nodeId={row.id} anchor={anchor} onClose={() => setAnchor(null)} />}
        </td>
        <td role="cell" className="prel-cell prel-cell-chevron">
          {expandable && (
            <button
              type="button"
              className="prel-chevron-btn"
              aria-expanded={open}
              aria-controls={open ? panelId : undefined}
              aria-label={`${open ? 'Hide' : 'Show'} rationale for ${row.label}`}
              onClick={onToggle}
            ><svg className="prel-chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
          )}
        </td>
      </tr>
      {open && expandable && (
        <tr role="row" className="prel-panel-row" id={panelId}>
          <td role="cell" className="prel-panel-pad" aria-hidden="true" />
          <td role="cell" colSpan={2} className="prel-panel-cell">
            <blockquote className="prel-quote">{row.rationale}</blockquote>
          </td>
        </tr>
      )}
    </>
  );
}

interface TableProps { nodeLabel: string; rows: AlignedRow[]; taxNodeMap: Map<string, Record<string, unknown>>; caption: string; openIds: ReadonlySet<string>; toggle: (id: string) => void }

function PossiblyRelatedTable({ nodeLabel, rows, taxNodeMap, caption, openIds, toggle }: TableProps) {
  return (
    <table role="table" className="prel-table">
      <caption className="prel-sr-only">{caption} {nodeLabel}</caption>
      <thead role="rowgroup" className="prel-head">
        <tr role="row">
          <th role="columnheader" scope="col" className="prel-th">ID</th>
          <th role="columnheader" scope="col" className="prel-th">Label</th>
          <th role="columnheader" scope="col" className="prel-th prel-th-chevron"><span className="prel-sr-only">Rationale</span></th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(row => <PossiblyRelatedRowView key={row.id} row={row} taxNodeMap={taxNodeMap} open={openIds.has(row.id)} onToggle={() => toggle(row.id)} />)}
      </tbody>
    </table>
  );
}

function Skeleton() {
  return (
    <div className="prel-skeleton" aria-hidden="true">
      {[0, 1, 2].map(i => <div key={i} className="prel-skeleton-row" />)}
    </div>
  );
}

interface SameProps extends Omit<TableProps, 'caption'> { camp: string; open: boolean; onOpenChange: (open: boolean) => void }

function SameCampGroup({ nodeLabel, rows, taxNodeMap, camp, open, onOpenChange, openIds, toggle }: SameProps) {
  const regionId = useId();
  return (
    <section className="prel-same">
      <button type="button" className="prel-same-btn" aria-expanded={open} aria-controls={regionId} onClick={() => onOpenChange(!open)}>
        Same camp ({rows.length})<span className="prel-group-chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div id={regionId} className="prel-same-body">
          <p className="prel-same-note">Matched within {camp}, not across camps.</p>
          <PossiblyRelatedTable nodeLabel={nodeLabel} rows={rows} taxNodeMap={taxNodeMap} caption="Items in the same camp that the matcher links to" openIds={openIds} toggle={toggle} />
        </div>
      )}
    </section>
  );
}

export interface PossiblyRelatedTabProps {
  nodeId: string;
  nodeLabel: string;
  /** The item's camp key (for the same-camp note). */
  pov: string;
  aligned: PossiblyRelated;
  /** Switches NodeDetail to its Knowledge Graph tab (the empty state's only action). */
  onOpenKnowledgeGraph: () => void;
}

/** The open topic's label for a camp key; the key itself when the topic has no such camp. */
function useCampName(pov: string): string {
  return usePovMeta().get(pov)?.label ?? pov;
}

export function PossiblyRelatedTab({ nodeId, nodeLabel, pov, aligned, onOpenKnowledgeGraph }: PossiblyRelatedTabProps): ReactNode {
  const campName = useCampName(pov);
  const taxNodeMap = useTaxonomyStore(s => allNodesById(s)) as unknown as Map<string, Record<string, unknown>>;
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set()); // the rows whose rationale is shown (lifted so Expand all can act on them)
  const [sameOpen, setSameOpen] = useState(false);
  const [announce, setAnnounce] = useState('');
  const { status, rows } = aligned;
  const cross = rows.filter(r => !r.sameCamp);
  const same = rows.filter(r => r.sameCamp);
  const toggle = (id: string) => setOpenIds(cur => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  // Expand all / Collapse all acts on the rows CURRENTLY SHOWN: the cross-camp rows, and the same-camp rows only while that group is open (a closed group is untouched).
  const shown = (sameOpen ? [...cross, ...same] : cross).filter(hasRationale);
  const allOpen = shown.length > 0 && shown.every(r => openIds.has(r.id));
  const onExpandAll = () => {
    setOpenIds(cur => { const next = new Set(cur); for (const r of shown) { if (allOpen) next.delete(r.id); else next.add(r.id); } return next; });
    setAnnounce(allOpen ? 'All rationales hidden.' : 'All rationales shown.');
  };
  return (
    <div className="prel-tab" aria-busy={status === 'loading'}>
      <PossiblyRelatedSharedStatement nodeId={nodeId} />
      {status === 'loading' && <Skeleton />}
      {status === 'error' && (
        <div className="prel-state" role="alert">
          <p className="prel-state-main">Could not load the possibly aligned items.</p>
          <button type="button" className="prel-text-btn" onClick={aligned.reload}>Retry</button>
        </div>
      )}
      {status === 'ready' && cross.length === 0 && (
        <div className="prel-state">
          <p className="prel-state-main">No possible match with another camp is recorded for this item.</p>
          <p className="prel-state-sub">
            Only links the matcher scored {FLOOR} or higher are listed. Other connections are under{' '}
            <button type="button" className="prel-text-btn" onClick={onOpenKnowledgeGraph}>Knowledge Graph</button>.
          </p>
        </div>
      )}
      {status === 'ready' && cross.length > 0 && (
        <div className="prel-caption-row">
          <p className="prel-caption">{POSSIBLY_RELATED_CAPTION}</p>
          {shown.length >= 2 && <button type="button" className="prel-expand-all" onClick={onExpandAll}>{allOpen ? 'Collapse all' : 'Expand all'}</button>}
          <span className="prel-sr-only" role="status" aria-live="polite">{announce}</span>
        </div>
      )}
      {status === 'ready' && cross.length > 0 && (
        <PossiblyRelatedTable nodeLabel={nodeLabel} rows={cross} taxNodeMap={taxNodeMap} caption="Items in other camps that the matcher links to" openIds={openIds} toggle={toggle} />
      )}
      {status === 'ready' && same.length > 0 && (
        <SameCampGroup nodeLabel={nodeLabel} rows={same} taxNodeMap={taxNodeMap} camp={campName} open={sameOpen} onOpenChange={setSameOpen} openIds={openIds} toggle={toggle} />
      )}
    </div>
  );
}
