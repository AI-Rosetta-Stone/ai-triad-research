// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1201 (t/1196, spec t/1203#2/#4): the "What this argument drew on" drawer (sheet under 900 px). It lists the
// taxonomy nodes the statement listed, each expanding to the taxonomy's own SourcesPanel (one Sources route). At most
// MAX_SOURCE_NODES (5) node fetches on open; "Show N more" fetches the rest. A failed fetch is per row, with a retry and a
// WARN; it is never shown as "no source".

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '@bridge';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TaxonomyRef } from '@lib/debate/types';
import { SourcesPanel } from '../policy/SourcesPanel';
import type { StatementRefs } from './synthesisSourceRefs';
import * as T from './synthesisSourcesText';
import './SynthesisSourcesDrawer.css';

type NodeState = { status: 'loading' } | { status: 'ok'; docs: number } | { status: 'failed' };

const campClassOf = (id: string): string =>
  id === 'accelerationist' ? 'syn-camp-acc' : id === 'safetyist' ? 'syn-camp-saf' : id === 'skeptic' ? 'syn-camp-skp' : 'syn-camp-other';
/** The camp a node id belongs to by its prefix (acc-, saf-, skp-); none for situations and cross-cutting nodes. */
export const campOfNode = (id: string): string | null => ({ acc: 'accelerationist', saf: 'safetyist', skp: 'skeptic' } as Record<string, string>)[id.split('-')[0]] ?? null;
const campName = (id: string): string => (id ? id.charAt(0).toUpperCase() + id.slice(1) : 'Unknown');

/** Distinct documents the node has: the index lists one reference per key point, grouped by canonical document. */
function documentCount(sources: { canonicalDocId: string }[]): number {
  return new Set(sources.map(s => s.canonicalDocId)).size;
}

/** Per-node document counts: fetches each id once (retry refetches), records a WARN when a fetch fails. */
function useNodeDocs(nodeIds: string[]) {
  const [states, setStates] = useState<Record<string, NodeState>>({});
  const requested = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback((id: string) => {
    requested.current.add(id);
    setStates(s => ({ ...s, [id]: { status: 'loading' } }));
    api.getNodeSources(id).then(
      res => { if (mounted.current) setStates(s => ({ ...s, [id]: { status: 'ok', docs: documentCount(res.sources ?? []) } })); },
      (err: unknown) => {
        const e = err instanceof Error ? err : new Error(String(err));
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'synthesis-sources-drawer', level: 'warn',
          message: `Could not load the documents for node ${id}`, error: { name: e.name, message: e.message, stack: e.stack },
        });
        if (mounted.current) setStates(s => ({ ...s, [id]: { status: 'failed' } }));
      },
    );
  }, []);

  const key = nodeIds.join('|');
  useEffect(() => {
    for (const id of key ? key.split('|') : []) if (!requested.current.has(id)) load(id);
  }, [key, load]);

  return { states, retry: load };
}

function NodeRow({ r, state, open, onToggle, onRetry }: {
  r: TaxonomyRef; state: NodeState; open: boolean; onToggle: () => void; onRetry: () => void;
}) {
  const panelId = useId();
  const getLabelForId = useTaxonomyStore(s => s.getLabelForId);
  // The label the taxonomy knows (Design t/1201: a bare id is no use to a reader); the id alone only when nothing resolves.
  const label = r.label || getLabelForId(r.node_id) || '';
  const showId = !!label && label !== r.node_id;
  const camp = campOfNode(r.node_id);
  return (
    <li className="syn-drew-row" data-node-id={r.node_id}>
      <div className="syn-drew-node">
        {camp && <span className={`syn-camp-dot syn-drew-dot ${campClassOf(camp)}`} aria-hidden="true" />}
        <span>{label || r.node_id}</span>
        {showId && <span className="syn-drew-id">{r.node_id}</span>}
      </div>
      {r.relevance && <p className="syn-drew-rel">{T.relevanceLine(r.relevance)}</p>}
      {state.status === 'loading' && <p className="syn-drew-status">{T.DREW_ON_LOADING}</p>}
      {state.status === 'failed' && (
        <p className="syn-drew-status">
          {T.DREW_ON_ROW_FAILED}{' '}
          <button type="button" className="syn-drew-btn" onClick={onRetry}>{T.DREW_ON_RETRY}</button>
        </p>
      )}
      {state.status === 'ok' && state.docs > 0 && (
        <>
          <button type="button" className="syn-drew-btn syn-drew-docs" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
            {T.documentsToggle(state.docs)}
          </button>
          <div id={panelId} hidden={!open}>{open && <SourcesPanel nodeId={r.node_id} />}</div>
        </>
      )}
    </li>
  );
}

function Statement({ text, speaker }: { text: string; speaker: string }) {
  const [full, setFull] = useState(false);
  const long = text.length > 220;
  return (
    <div className="syn-drew-statement">
      <span className={`syn-drew-camp ${campClassOf(speaker)}`}>{campName(speaker)}</span>
      <blockquote className={full || !long ? undefined : 'syn-drew-clamp'}>{text}</blockquote>
      {long && <button type="button" className="syn-drew-btn" onClick={() => setFull(f => !f)}>{full ? T.DREW_ON_FEWER_STATEMENT : T.DREW_ON_FULL_STATEMENT}</button>}
    </div>
  );
}

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')].filter(el => !el.closest('[hidden]'));
}

export function SynthesisSourcesDrawer({ refs, onClose }: { refs: StatementRefs; onClose: () => void }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [extra, setExtra] = useState(false);
  const all = useMemo(() => (extra ? refs.shown.concat(refs.rest) : refs.shown), [extra, refs]);
  const { states, retry } = useNodeDocs(all.map(r => r.node_id));
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const autoOpened = useRef(false);
  const touched = useRef(false);

  useEffect(() => { dialogRef.current?.querySelector<HTMLElement>('.syn-drew-close')?.focus(); }, []);

  const stateOf = (id: string): NodeState => states[id] ?? { status: 'loading' };
  const sourced = all.filter(r => { const s = stateOf(r.node_id); return s.status === 'ok' && s.docs > 0; });
  const none = all.filter(r => { const s = stateOf(r.node_id); return s.status === 'ok' && s.docs === 0; });
  const pending = all.filter(r => stateOf(r.node_id).status !== 'ok');
  const firstList = all.filter(r => !none.includes(r));
  const settled = pending.length === 0;
  const allNone = settled && all.length > 0 && sourced.length === 0 && (extra || refs.more === 0);
  const allFailed = all.length > 0 && all.every(r => stateOf(r.node_id).status === 'failed');
  const headings = settled && sourced.length > 0 && none.length > 0;

  // The first sourced row opens by itself, once, unless the reader has already opened or closed something.
  const firstSourced = sourced[0]?.node_id;
  useEffect(() => {
    if (firstSourced && !autoOpened.current && !touched.current) { autoOpened.current = true; setOpened({ [firstSourced]: true }); }
  }, [firstSourced]);

  const row = (r: TaxonomyRef) => (
    <NodeRow key={r.node_id} r={r} state={stateOf(r.node_id)} open={!!opened[r.node_id]}
      onToggle={() => { touched.current = true; setOpened(o => ({ ...o, [r.node_id]: !o[r.node_id] })); }}
      onRetry={() => retry(r.node_id)} />
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const f = focusables(dialogRef.current);
    if (f.length === 0) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  return createPortal(
    <div className="syn-drew-scrim" onClick={onClose} data-testid="syn-drew-scrim">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} className="syn-drew-dialog" onClick={e => e.stopPropagation()} onKeyDown={onKeyDown}>
        <header className="syn-drew-head">
          <button type="button" className="syn-drew-close" onClick={onClose}>{T.DREW_ON_CLOSE}</button>
          <h3 id={titleId} className="syn-drew-title">{T.DREW_ON_TITLE}</h3>
        </header>
        <div className="syn-drew-body">
          <p className="syn-drew-explain">{T.DREW_ON_EXPLANATION}</p>
          <Statement text={refs.statement.content} speaker={refs.statement.speaker} />
          {all.length === 0 && <p className="syn-drew-notice" role="note">{T.DREW_ON_NO_REFS_NOTICE}</p>}
          {allNone && <p className="syn-drew-notice" role="note">{T.DREW_ON_NONE_NOTICE}</p>}
          {allFailed && (
            <p className="syn-drew-status">
              {T.DREW_ON_ALL_FAILED}{' '}
              <button type="button" className="syn-drew-btn" onClick={() => all.forEach(r => retry(r.node_id))}>{T.DREW_ON_RETRY_ALL}</button>
            </p>
          )}
          {headings ? (
            <>
              <h4 className="syn-drew-group">{T.groupWithDocuments(sourced.length)}</h4>
              <ul className="syn-drew-list">{firstList.map(row)}</ul>
              <h4 className="syn-drew-group">{T.groupNoSource(none.length)}</h4>
              <ul className="syn-drew-list">{none.map(row)}</ul>
            </>
          ) : (
            <ul className="syn-drew-list">{firstList.concat(none).map(row)}</ul>
          )}
          {!extra && refs.more > 0 && (
            <button type="button" className="syn-drew-btn" onClick={() => setExtra(true)}>{T.showMoreNodes(refs.more)}</button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
