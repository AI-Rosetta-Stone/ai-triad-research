// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2513 (t/2509; Design t/2558#2, #5 (v2.1) and TL ruling t/2558#6): the "Possibly related" tab: items in other camps the matcher links to this BDI item, labelled as machine-matched and
// unverified. First in WHAT, the default only when the item has cross-camp rows (NodeDetail decides). A caption sits above the rows. A table: ID | Label, plus a How cell; rows are in score
// order and there is NO strength column or number in the row (the score is only in the How row). The ID and the Label open the item's pop-out BDI card (t/2579; WhyNodePopover, anchored to the clicked element).
// How opens the stored rationale above it. Same-camp rows sit in a collapsed group at the bottom. Below 640px the rows stack, keeping explicit table roles.

import { useId, useRef, useState, type ReactNode } from 'react';
import { POV_META } from '@lib/electron-shared/povMeta';
import { ALIGNED_DEFAULTS } from '../../../../../lib/taxonomy/aligned';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { allNodesById } from '../../hooks/useTaxonomyStore/superseded';
import { WhyNodePopover } from '../debate-workspace/WhyNodePopover'; // t/2579: the pop-out node card a taxonomy reference opens in a debate; reused, not rebuilt
import type { AlignedRow } from '../../bridge/types';
import type { PossiblyRelated } from './usePossiblyRelated';
import './PossiblyRelatedTab.css';

const FLOOR = ALIGNED_DEFAULTS.minScore.toFixed(2);

/** The one label above the rows (Design t/2558#2): visible, not a tooltip, not dismissible. */
export const POSSIBLY_RELATED_CAPTION = 'Matched automatically by similarity. Not checked by a person; some of these are not real matches.';
const campLabel = (pov: string): string => (POV_META as Record<string, { label: string } | undefined>)[pov]?.label ?? pov;

/** The reserved phase-2 seam (a synthesised shared statement, Design t/2514#2 section 7): renders nothing and takes no space until a statement exists. */
export function PossiblyRelatedSharedStatement(_props: { nodeId: string }): null {
  return null;
}

/** How the stored link relates to this item, in words. */
function linkNote(row: AlignedRow): string {
  const direction = row.mutual || row.direction === 'both' ? 'Linked in both directions' : row.direction === 'out' ? 'Link from this item' : 'Link to this item';
  return `${direction}. Matched automatically, score ${row.score.toFixed(2)}`; // Design p/25#1298: not 'Approved link': that claims a check the caption denies
}

interface RowProps { row: AlignedRow; taxNodeMap: Map<string, Record<string, unknown>> }

/** One data row plus its optional How row. The ID and the Label open the item's pop-out node card (t/2579, PI): the same card a taxonomy reference opens in a debate. */
function PossiblyRelatedRowView({ row, taxNodeMap }: RowProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null); // the element that opened the card (the card is anchored to it and returns focus to it)
  const [howOpen, setHowOpen] = useState(false);
  const unknown = !taxNodeMap.has(row.id); // an id the taxonomy no longer has stays plain text
  const toggleCard = (el: HTMLElement) => setAnchor(cur => (cur === el ? null : el));
  const howId = useId();
  const howBtn = useRef<HTMLButtonElement>(null);
  const hasHow = !!row.rationale && row.rationale.trim() !== '';
  const closeHow = () => { setHowOpen(false); howBtn.current?.focus({ preventScroll: true }); };
  return (
    <>
      <tr role="row" className="prel-row">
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
          <span className="prel-sub">{campLabel(row.pov)} · {row.category}</span>
        </td>
        <td role="cell" className="prel-cell prel-cell-how">
          {hasHow && (
            <button
              ref={howBtn}
              type="button"
              className="prel-how-btn"
              aria-expanded={howOpen}
              aria-controls={howOpen ? howId : undefined}
              onClick={() => setHowOpen(o => !o)}
              onKeyDown={e => { if (e.key === 'Escape' && howOpen) { e.stopPropagation(); setHowOpen(false); } }}
            >How<span className="prel-chevron" aria-hidden="true">{howOpen ? '▴' : '▾'}</span></button>
          )}
        </td>
      </tr>
      {howOpen && hasHow && (
        <tr role="row" className="prel-panel-row">
          <td role="cell" colSpan={3} className="prel-panel-cell">
            <div id={howId} role="region" aria-label={`How ${row.id} is linked`} className="prel-how" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); closeHow(); } }}>
              <p className="prel-quote-label">Written by the matcher</p>
              <blockquote className="prel-quote">{row.rationale}</blockquote>
              <p className="prel-link-note">{linkNote(row)}</p>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function PossiblyRelatedTable({ nodeId, nodeLabel, rows, taxNodeMap, caption }: { nodeId: string; nodeLabel: string; rows: AlignedRow[]; taxNodeMap: Map<string, Record<string, unknown>>; caption: string }) {
  return (
    <table role="table" className="prel-table">
      <caption className="prel-sr-only">{caption} {nodeLabel}</caption>
      <thead role="rowgroup" className="prel-head">
        <tr role="row">
          <th role="columnheader" scope="col" className="prel-th">ID</th>
          <th role="columnheader" scope="col" className="prel-th">Label</th>
          <th role="columnheader" scope="col" className="prel-th prel-sr-only">How</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(row => <PossiblyRelatedRowView key={row.id} row={row} taxNodeMap={taxNodeMap} />)}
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

function SameCampGroup({ nodeId, nodeLabel, rows, taxNodeMap, camp }: { nodeId: string; nodeLabel: string; rows: AlignedRow[]; taxNodeMap: Map<string, Record<string, unknown>>; camp: string }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  return (
    <section className="prel-same">
      <button type="button" className="prel-same-btn" aria-expanded={open} aria-controls={regionId} onClick={() => setOpen(o => !o)}>
        Same camp ({rows.length})<span className="prel-chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div id={regionId} className="prel-same-body">
          <p className="prel-same-note">Matched within {camp}, not across camps.</p>
          <PossiblyRelatedTable nodeId={nodeId} nodeLabel={nodeLabel} rows={rows} taxNodeMap={taxNodeMap} caption="Items in the same camp that the matcher links to" />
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

export function PossiblyRelatedTab({ nodeId, nodeLabel, pov, aligned, onOpenKnowledgeGraph }: PossiblyRelatedTabProps): ReactNode {
  const taxNodeMap = useTaxonomyStore(s => allNodesById(s)) as unknown as Map<string, Record<string, unknown>>;
  const { status, rows } = aligned;
  const cross = rows.filter(r => !r.sameCamp);
  const same = rows.filter(r => r.sameCamp);
  return (
    <div className="prel-tab" aria-busy={status === 'loading'}>
      <PossiblyRelatedSharedStatement nodeId={nodeId} />
      {status === 'loading' && <Skeleton />}
      {status === 'error' && (
        <div className="prel-state" role="alert">
          <p className="prel-state-main">Could not load the possibly related items.</p>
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
      {status === 'ready' && cross.length > 0 && <p className="prel-caption">{POSSIBLY_RELATED_CAPTION}</p>}
      {status === 'ready' && cross.length > 0 && (
        <PossiblyRelatedTable nodeId={nodeId} nodeLabel={nodeLabel} rows={cross} taxNodeMap={taxNodeMap} caption="Items in other camps that the matcher links to" />
      )}
      {status === 'ready' && same.length > 0 && <SameCampGroup nodeId={nodeId} nodeLabel={nodeLabel} rows={same} taxNodeMap={taxNodeMap} camp={campLabel(pov)} />}
    </div>
  );
}
