// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §1): under an expanded statement's claim, one muted line `Sources: 5 offered, 2 cited` that opens a per-document list.
// A row's title opens that document's card (title, and Open document or Search for it). No line when the entry has no evidence stage.

import { useId, useMemo, useState } from 'react';
import { api } from '@bridge';
import { searchUrlFor, type FactSourceView } from '../analysis/factSourceCardModel';
import { useDebateStore } from '../../hooks/useDebateStore';
import type { TranscriptEntry } from '@lib/debate/types';
import { citedDocIds, countsOf, offeredDocsOf, sourcesLineText, type DocMetaLike, type OfferedDoc } from './sourcesOfferedCited';
import { SourceCardFacts } from './SourceCardDetails';
import './StatementSourcesLine.css';
import { WithOpenWindowIcon } from '../shared/OpenWindowIcon';

type StageList = Parameters<typeof offeredDocsOf>[0];

/** The offered docs and cited ids of one entry, from the active debate's saved diagnostics and doc_meta. */
export function useEntrySources(entry: TranscriptEntry): { offered: OfferedDoc[]; cited: string[] } {
  const stages = useDebateStore(s => s.activeDebate?.diagnostics?.entries?.[entry.id]?.stage_diagnostics) as StageList;
  const docMeta = useDebateStore(s => (s.activeDebate as { doc_meta?: Record<string, DocMetaLike | string> } | null)?.doc_meta);
  return useMemo(() => {
    const offered = offeredDocsOf(stages, docMeta);
    return { offered, cited: citedDocIds(offered, entry.content ?? '', stages) };
  }, [stages, docMeta, entry.content]);
}

const view = (doc: OfferedDoc): FactSourceView => ({
  title: doc.title, titleIsSlug: doc.idLike, authors: [], date: '', type: '', summary: null, url: doc.url, urlRejected: false,
});

/** The card a row opens: the title, the authors, date and one-liner from the public source card (t/2384), then one primary action chosen by the data (Open document when a URL is stored, else Search). */
export function SourceDocCard({ doc, id, showOneLiner = true }: { doc: OfferedDoc; id: string; showOneLiner?: boolean }) {
  const v = view(doc);
  return (
    <span className="sources-doc-card" id={id}>
      <span className="sources-doc-card-title">{doc.title}</span>
      <SourceCardFacts docId={doc.docId} showOneLiner={showOneLiner} />
      {doc.url
        ? <button type="button" className="sources-doc-btn" onClick={() => { void api.openExternal(doc.url!); }}><WithOpenWindowIcon text="Open document" /></button>
        : <button type="button" className="sources-doc-btn" onClick={() => { void api.openExternal(searchUrlFor(v)); }}><WithOpenWindowIcon text="Search for it" /></button>}
      {!doc.url && <span className="sources-doc-note">No link is stored for this document. The search opens in your browser.</span>}
    </span>
  );
}

function SourceRow({ doc, cited }: { doc: OfferedDoc; cited: boolean }) {
  const [open, setOpen] = useState(false);
  const cardId = useId();
  return (
    <li className="sources-row">
      <button type="button" className="sources-row-title" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={() => setOpen(o => !o)}>{doc.title}</button>
      {cited && <span className="sources-cited-chip">Cited</span>}
      {doc.idLike && <span className="sources-row-note">title not recorded</span>}
      {open && <SourceDocCard doc={doc} id={cardId} />}
    </li>
  );
}

/** general_public (doc §3): one `Source: title (year)` button per CITED document, up to two, then `+N more` opening the list. No offered count. An id-like title is left out
 *  rather than showing an id to a general reader. */
function PublicSourceButton({ doc }: { doc: OfferedDoc }) {
  const [open, setOpen] = useState(false);
  const cardId = useId();
  return (
    <>
      <button type="button" className="sources-text-title sources-public-btn" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={() => setOpen(o => !o)}>
        {`Source: ${doc.title}${doc.year ? ` (${doc.year})` : ''}`}
      </button>
      {open && <SourceDocCard doc={doc} id={cardId} />}
    </>
  );
}

function PublicSourcesLine({ docs }: { docs: OfferedDoc[] }) {
  const [more, setMore] = useState(false);
  const shown = docs.slice(0, 2);
  const rest = docs.slice(2);
  if (docs.length === 0) return null;
  return (
    <div className="sources-line sources-line--public">
      {shown.map(d => <PublicSourceButton key={d.docId} doc={d} />)}
      {rest.length > 0 && <button type="button" className="sources-line-btn" aria-expanded={more} onClick={() => setMore(m => !m)}>{`+${rest.length} more`}</button>}
      {more && <ul className="sources-list">{rest.map(d => <SourceRow key={d.docId} doc={d} cited />)}</ul>}
    </div>
  );
}

export function StatementSourcesLine({ entry }: { entry: TranscriptEntry }) {
  const publicAudience = useDebateStore(s => (s.activeDebate as { audience?: string } | null)?.audience === 'general_public');
  const { offered, cited } = useEntrySources(entry);
  const citedSet = useMemo(() => new Set(cited), [cited]);
  if (publicAudience) return <PublicSourcesLine docs={offered.filter(d => citedSet.has(d.docId) && !d.idLike)} />;
  return <ResearchSourcesLine offered={offered} cited={cited} />;
}

function ResearchSourcesLine({ offered, cited }: { offered: OfferedDoc[]; cited: string[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const text = sourcesLineText(countsOf(offered, cited));
  if (!text) return null;
  const citedSet = new Set(cited);
  const rows = [...offered.filter(d => citedSet.has(d.docId)), ...offered.filter(d => !citedSet.has(d.docId))];
  return (
    <div className="sources-line" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" className="sources-line-btn" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(o => !o)}>{text}</button>
      {open && <ul className="sources-list" id={listId}>{rows.map(d => <SourceRow key={d.docId} doc={d} cited={citedSet.has(d.docId)} />)}</ul>}
    </div>
  );
}
