// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1746: the source line and in-place details card under a fact (docs/ux/fact-source-card.md).

import { useEffect, useId, useRef, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { buildFactSourceView, searchUrlFor, authorsLabel, type NodeSourcesData } from './factSourceCardModel';
import './FactSourceCard.css';

// One fetch per node, shared by every fact's card.
const _byNode = new Map<string, Promise<NodeSourcesData>>();
export function __resetFactSourceCacheForTests(): void { _byNode.clear(); }
function loadNodeSources(nodeId: string): Promise<NodeSourcesData> {
  let p = _byNode.get(nodeId);
  if (!p) {
    p = api.getNodeSources(nodeId);
    _byNode.set(nodeId, p);
    p.catch(() => { _byNode.delete(nodeId); }); // a failed fetch is retried on the next open
  }
  return p;
}

export function FactSourceCard({ nodeId, docId, period }: { nodeId: string; docId: string; period: string | null }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NodeSourcesData | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const cardId = useId();

  useEffect(() => {
    if (!open || data) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    loadNodeSources(nodeId)
      .then(d => { if (!cancelled) setData(d); })
      .catch(err => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'fact-source-card', level: 'error',
          message: 'Failed to load source details',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        if (!cancelled) setFailed(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, data, nodeId]);

  const view = buildFactSourceView(docId, data);
  const label = loading || !data ? docId : view.title;

  const go = (url: string, isSearch: boolean) => {
    setOpenError(null);
    api.openExternal(url).catch(err => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'fact-source-card', level: 'error',
        message: 'Could not open the link',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      setOpenError(isSearch ? 'Could not open the search.' : `Could not open the link. Copy it: ${url}`);
    });
  };

  const meta = [view.authors.length ? authorsLabel(view.authors) : '', view.date, view.type].filter(Boolean);

  return (
    <div className="fsc-root" onClick={e => e.stopPropagation()}>
      <div className="fsc-line">
        <button
          type="button"
          ref={toggleRef}
          className="fsc-toggle"
          aria-expanded={open}
          aria-controls={cardId}
          onClick={() => setOpen(o => !o)}
        >
          <span className="fsc-toggle-text">Source: {label}</span> <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
        {period && <span className="fsc-period" title="Temporal bound"><strong>Period:</strong> {period}</span>}
      </div>
      {open && (
        <div
          id={cardId}
          className="fsc-card"
          role="group"
          aria-label={view.title}
          onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); toggleRef.current?.focus(); } }}
        >
          {loading ? <div className="fsc-skeleton" data-testid="fsc-skeleton" /> : (
            <>
              <div className="fsc-title">{view.title}</div>
              {failed && <div className="fsc-error" role="status">Details could not be loaded.</div>}
              {meta.length > 0 && (
                <div className="fsc-meta" title={view.authors.join(', ') || undefined}>{meta.join(' · ')}</div>
              )}
              {view.summary && <div className="fsc-summary">{view.summary}</div>}
              <div className="fsc-actions">
                {view.url
                  ? <button type="button" className="fsc-btn" onClick={() => go(view.url!, false)}>Open document <span aria-hidden="true">{'↗'}</span></button>
                  : <button type="button" className="fsc-btn" onClick={() => go(searchUrlFor(view), true)}>Search for it <span aria-hidden="true">{'↗'}</span></button>}
              </div>
              {!view.url && <div className="fsc-note">No link is stored for this document. The search opens in your browser.</div>}
              {openError && <div className="fsc-error" role="alert">{openError}</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
