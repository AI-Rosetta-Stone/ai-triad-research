// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2448 + t/2449 (Design t/2449#2): a taxonomy-node anchor that shows the node's TITLE as its text and opens the node's information inline,
// directly below it, as a disclosure. One row is open per tab (keyed by the clicked ROW, not the node id, so a node cited twice does not open twice),
// and the clicked anchor keeps its screen position when the previously open block above it collapses.

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { scrollerOf } from '../../../../utils/scrollWithin';
import { TaxonomyRefDetail, type TaxRefNode, type TaxRefEdge } from '../../../taxonomy/TaxonomyRefDetail';

const POV_OF_PREFIX: Record<string, string> = { 'acc-': 'accelerationist', 'saf-': 'safetyist', 'skp-': 'skeptic', 'sit-': 'situations' };

/** The taxonomy file a node id belongs to ('' for an unrecognised prefix). */
export function povOfNodeId(id: string): string {
  return POV_OF_PREFIX[id.slice(0, 4)] ?? '';
}

/** The node's title, or null when the taxonomy has no label for this id. */
export function nodeLabel(taxNodeMap: Map<string, Record<string, unknown>>, id: string): string | null {
  const lbl = (taxNodeMap.get(id) as TaxRefNode | undefined)?.label;
  return typeof lbl === 'string' && lbl.trim() !== '' ? lbl : null;
}

/** One open row per tab. `toggle(key, button)` opens that row (closing any other) or closes it, then restores the clicked button's screen position. */
export function useOneOpenRow() {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const held = useRef<{ el: HTMLElement; top: number } | null>(null);
  const toggle = useCallback((key: string, el: HTMLElement) => {
    held.current = { el, top: el.getBoundingClientRect().top };
    setOpenKey(k => (k === key ? null : key));
  }, []);
  // After the layout that opens one block and closes another, put the scroller back so the clicked anchor sits where it did.
  useLayoutEffect(() => {
    const h = held.current;
    held.current = null;
    if (!h || !h.el.isConnected) return;
    const scroller = scrollerOf(h.el);
    const drift = h.el.getBoundingClientRect().top - h.top;
    if (scroller && Math.abs(drift) >= 1) scroller.scrollTop += drift;
  }, [openKey]);
  return { openKey, toggle };
}

export interface NodeAnchorRowProps {
  rowKey: string;
  nodeId: string;
  taxNodeMap: Map<string, Record<string, unknown>>;
  allEdges: TaxRefEdge[];
  open: boolean;
  onToggle: (rowKey: string, button: HTMLElement) => void;
}

export function NodeAnchorRow({ rowKey, nodeId, taxNodeMap, allEdges, open, onToggle }: NodeAnchorRowProps) {
  const label = nodeLabel(taxNodeMap, nodeId);
  // An empty taxonomy map means it is still loading, so only a miss against a loaded taxonomy is "unknown" (and WARNed, once per id).
  const unknown = label === null && taxNodeMap.size > 0;
  useEffect(() => {
    if (!unknown) return;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'plan-tab', level: 'warn', message: `Anchor ${nodeId} has no taxonomy label; showing the id`, error: { name: 'UnknownTaxonomyNode', message: nodeId } });
  }, [unknown, nodeId]);
  const regionId = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const close = () => { if (btn.current) onToggle(rowKey, btn.current); };
  return (
    <>
      <button
        ref={btn}
        type="button"
        onClick={e => onToggle(rowKey, e.currentTarget)}
        className={label ? 'plan-anchor-btn' : 'plan-anchor-btn plan-anchor-btn--id'}
        title={nodeId}
        aria-expanded={open}
        aria-controls={open ? regionId : undefined}
        aria-label={`Open node: ${label ?? nodeId} (${nodeId})`}
      >{label ?? nodeId}</button>
      {unknown && <span className="plan-muted-2xs"> — unknown node</span>}
      {open && (
        <div
          id={regionId}
          role="region"
          aria-label={`Node ${nodeId}`}
          className="plan-anchor-block"
          onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); btn.current?.focus(); } }}
        >
          <div className="plan-anchor-block-id">Node ID: {nodeId}</div>
          <TaxonomyRefDetail
            nodeId={nodeId}
            node={taxNodeMap.get(nodeId) as TaxRefNode | undefined}
            pov={povOfNodeId(nodeId)}
            onClose={() => { close(); btn.current?.focus(); }}
            edges={allEdges.filter(e => e.source === nodeId || e.target === nodeId)}
          />
        </div>
      )}
    </>
  );
}
