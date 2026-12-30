// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1746: the source line and in-place details card under a fact (docs/ux/fact-source-card.md).

import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { buildFactSourceView, searchUrlFor, authorsLabel, type NodeSourcesData, type FactSourceView } from './factSourceCardModel';
import { getClientConfig } from '../../lib/clientConfig';
import './FactSourceCard.css';
import { WithOpenWindowIcon } from '../shared/OpenWindowIcon';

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

/** The node's source index, fetched on first open (one shared fetch per node). */
function useNodeSources(nodeId: string, open: boolean): { data: NodeSourcesData | null; failed: boolean } {
  const [data, setData] = useState<NodeSourcesData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || data) return;
    let cancelled = false;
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
      });
    return () => { cancelled = true; };
  }, [open, data, nodeId]);
  return { data, failed };
}

/** Each fallback taken is a WARN with its reason (TL, t/1746#4). Never the URL itself: only the reason and the doc id. */
function useFallbackWarnings(docId: string, view: FactSourceView, resolved: boolean): void {
  const slug = resolved && view.titleIsSlug;
  const badUrl = resolved && view.urlRejected;
  useEffect(() => {
    const warn = (reason: string, message: string) => getGlobalRecorder()?.record({
      type: 'system.error', component: 'fact-source-card', level: 'warn', message, data: { docId, reason },
    });
    if (slug) warn('slug-title', 'No source metadata resolved; showing the slug as the title and offering Search');
    if (badUrl) warn('url-rejected', 'Stored source URL is not http(s); dropped, offering Search');
  }, [slug, badUrl, docId]);
}

// The bridge resolves whether or not the browser opened the tab (pop-up blockers, noopener), so there is no failure to show (TL, t/1746#4).
const go = (url: string) => { void api.openExternal(url); };

/** t/2775 (docs/ux/pilot-topic-reading-only.md section 3b): under a topic that is not the default one a field its source index does not carry is null by design, and the card SAYS so instead of leaving a blank.
 *  Only there (the default topic's cards are unchanged), and never after a failed load (that has its own message). */
const saysWhatIsNotRecorded = (failed: boolean): boolean => !failed && getClientConfig().topic?.isDefault === false;

interface MetaPart { text: string; muted: boolean }

/** The card's meta line as parts: the authors (or, where the topic says what it lacks, that they are not recorded), the date and the type. */
function metaPartsOf(view: FactSourceView, notes: boolean): MetaPart[] {
  const authors: MetaPart | null = view.authors.length ? { text: authorsLabel(view.authors), muted: false } : notes ? { text: 'Authors not recorded', muted: true } : null;
  return [authors, view.date ? { text: view.date, muted: false } : null, view.type ? { text: view.type, muted: false } : null].filter((p): p is MetaPart => p !== null);
}

function CardTitle({ view, notes }: { view: FactSourceView; notes: boolean }) {
  const idOnly = notes && view.titleIsSlug;
  return (
    <>
      <div className={idOnly ? 'fsc-title fsc-title-id' : 'fsc-title'}>{view.title}</div>
      {idOnly && <div className="fsc-note">Title not recorded</div>}
    </>
  );
}

function CardMeta({ view, parts }: { view: FactSourceView; parts: MetaPart[] }) {
  if (parts.length === 0) return null;
  return (
    <div className="fsc-meta" title={view.authors.join(', ') || undefined}>
      {parts.map((part, i) => (
        <Fragment key={part.text}>{i > 0 && ' · '}{part.muted ? <span className="fsc-muted">{part.text}</span> : part.text}</Fragment>
      ))}
    </div>
  );
}

/** The action under the card and the note that goes with it. With no title and no link the id is not a search term: no button, one sentence. */
export function CardActions({ view, noTitleNoLink }: { view: Pick<FactSourceView, 'url' | 'title' | 'titleIsSlug' | 'authors'>; noTitleNoLink: boolean }) {
  const note = noTitleNoLink ? 'No title or link is recorded for this document in this topic.' : 'No link is stored for this document. The search opens in your browser.';
  return (
    <>
      {!noTitleNoLink && (
        <div className="fsc-actions">
          {view.url
            ? <button type="button" className="fsc-btn" onClick={() => go(view.url!)}><WithOpenWindowIcon text="Open document" /></button>
            : <button type="button" className="fsc-btn" onClick={() => go(searchUrlFor(view))}><WithOpenWindowIcon text="Search for it" /></button>}
        </div>
      )}
      {!view.url && <div className="fsc-note">{note}</div>}
    </>
  );
}

function SourceCardBody({ view, failed }: { view: FactSourceView; failed: boolean }) {
  const notes = saysWhatIsNotRecorded(failed);
  return (
    <>
      <CardTitle view={view} notes={notes} />
      {failed && <div className="fsc-error" role="status">Details could not be loaded.</div>}
      <CardMeta view={view} parts={metaPartsOf(view, notes)} />
      {view.summary && <div className="fsc-summary">{view.summary}</div>}
      <CardActions view={view} noTitleNoLink={notes && !view.url && view.titleIsSlug} />
    </>
  );
}

export function FactSourceCard({ nodeId, docId, period }: { nodeId: string; docId: string; period: string | null }) {
  const [open, setOpen] = useState(false);
  const { data, failed } = useNodeSources(nodeId, open);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const cardId = useId();

  // Derived, not a state: a cached promise that is already settled re-renders before a .finally could clear a flag (stuck skeleton).
  const loading = open && !data && !failed;
  const view = buildFactSourceView(docId, data);
  useFallbackWarnings(docId, view, !!data && !loading);
  const label = loading || !data ? docId : view.title;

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
          {loading ? <div className="fsc-skeleton" data-testid="fsc-skeleton" /> : <SourceCardBody view={view} failed={failed} />}
        </div>
      )}
    </div>
  );
}
