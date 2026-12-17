// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2448 + t/2449 (Design t/2449#2): a taxonomy-node anchor that shows the node's TITLE as its text and opens the node's information inline,
// directly below it, as a disclosure. One row is open per tab (keyed by the clicked ROW, not the node id, so a node cited twice does not open twice),
// and the clicked anchor keeps its screen position when the previously open block above it collapses.

import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { scrollerOf } from '../../../../utils/scrollWithin';
import './NodeAnchorRow.css';
import { TaxonomyRefDetail, type TaxRefNode, type TaxRefEdge } from '../../../taxonomy/TaxonomyRefDetail';

// Prefix -> taxonomy file. Cross-cutting 'cc-' nodes live in the situations file with the 'sit-' ones (as in useChatStore and dolceCompliance).
const POV_FILE_OF_PREFIX: readonly (readonly [string, string])[] = [
  ['acc-', 'accelerationist'], ['saf-', 'safetyist'], ['skp-', 'skeptic'], ['sit-', 'situations'], ['cc-', 'situations'],
];

/** The taxonomy file a node id belongs to ('' for an unrecognised prefix). */
export function povOfNodeId(id: string): string {
  return POV_FILE_OF_PREFIX.find(([prefix]) => id.startsWith(prefix))?.[1] ?? '';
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

export interface NodeAnchorProps {
  rowKey: string;
  nodeId: string;
  taxNodeMap: Map<string, Record<string, unknown>>;
  open: boolean;
  onToggle: (rowKey: string, button: HTMLElement) => void;
}

/** The state one anchor's button and its block share (the block id, the button ref, the title, the unknown mark). Split from the JSX so a table can put the block in a different cell. */
export function useNodeAnchor({ rowKey, nodeId, taxNodeMap, open, onToggle }: NodeAnchorProps) {
  const label = nodeLabel(taxNodeMap, nodeId);
  // An empty taxonomy map means it is still loading, so only a miss against a loaded taxonomy is "unknown" (and WARNed, once per id).
  const unknown = label === null && taxNodeMap.size > 0;
  useEffect(() => {
    if (!unknown) return;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'node-anchor', level: 'warn', message: `Anchor ${nodeId} has no taxonomy label; showing the id`, error: { name: 'UnknownTaxonomyNode', message: nodeId } });
  }, [unknown, nodeId]);
  const regionId = useId();
  const btn = useRef<HTMLButtonElement>(null);
  const toggle = () => { if (btn.current) onToggle(rowKey, btn.current); };
  return { nodeId, label, unknown, open, regionId, btn, onToggle, rowKey, toggle };
}
export type NodeAnchorState = ReturnType<typeof useNodeAnchor>;

/** The title-first anchor button (plus the visible 'unknown node' mark). */
export function NodeAnchorButton({ a }: { a: NodeAnchorState }) {
  return (
    <>
      <button
        ref={a.btn}
        type="button"
        onClick={e => a.onToggle(a.rowKey, e.currentTarget)}
        className={a.label ? 'node-anchor-btn' : 'node-anchor-btn node-anchor-btn--id'}
        title={a.nodeId}
        aria-expanded={a.open}
        aria-controls={a.open ? a.regionId : undefined}
        aria-label={`Open node: ${a.label ?? a.nodeId} (${a.nodeId})`}
      >{a.label ?? a.nodeId}</button>
      {a.unknown && <span className="node-anchor-muted"> — unknown node</span>}
    </>
  );
}

/** The inline block (nothing while closed). Esc, or its close button, closes it and returns focus to the anchor. */
export function NodeAnchorBlock({ a, taxNodeMap, allEdges }: { a: NodeAnchorState; taxNodeMap: Map<string, Record<string, unknown>>; allEdges: TaxRefEdge[] }) {
  if (!a.open) return null;
  const close = () => { a.toggle(); a.btn.current?.focus({ preventScroll: true }); };
  return (
    <div
      id={a.regionId}
      role="region"
      aria-label={`Node: ${a.label ?? a.nodeId}`}
      className="node-anchor-block"
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}
    >
      <TaxonomyRefDetail
        nodeId={a.nodeId}
        node={taxNodeMap.get(a.nodeId) as TaxRefNode | undefined}
        pov={povOfNodeId(a.nodeId)}
        onClose={close}
        edges={allEdges.filter(e => e.source === a.nodeId || e.target === a.nodeId)}
      />
    </div>
  );
}

/** Button, optional trailing inline content (scores), then the block, in one run. */
export function NodeAnchorRow(props: NodeAnchorProps & { allEdges: TaxRefEdge[]; children?: React.ReactNode }) {
  const a = useNodeAnchor(props);
  return (
    <>
      <NodeAnchorButton a={a} />
      {props.children}
      <NodeAnchorBlock a={a} taxNodeMap={props.taxNodeMap} allEdges={props.allEdges} />
    </>
  );
}
