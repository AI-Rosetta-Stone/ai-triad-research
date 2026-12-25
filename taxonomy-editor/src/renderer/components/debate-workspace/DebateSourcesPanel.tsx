// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2): "Sources cited in this debate". A modal dialog under 768 px (focus trapped, Esc closes); from 768 px a
// non-modal labelled region beside the content (no trap; Esc closes when focus is inside). Focus returns to the opener on close.

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTopic } from '../../topic/TopicProvider';
import { useMinWidth } from './useMinWidth';
import { SourceDocCard } from './StatementSourcesLine';
import { SourceOneLiner, useSeen, useSourceCard, yearOf } from './SourceCardDetails';
import { pillTextOf } from './factCheckView';
import { useState } from 'react';
import type { DebateSource, DebateSources } from './debateSources';
import { RESIZABLE_FROM } from './useDrawerWidth';
import './DebateSourcesPanel.css';

export const NO_SOURCES_REASON = 'No sources are cited in this debate';

/** The header control: `Sources (n)`. With none cited it is aria-disabled (still focusable, does nothing) and the reason is visible beside it. */
export function SourcesButton({ count, expanded, onOpen }: { count: number; expanded: boolean; onOpen: () => void }) {
  const reasonId = useId();
  const none = count === 0;
  return (
    <span className="dsp-opener">
      <button
        type="button" className="btn btn-sm dsp-btn" aria-expanded={expanded} aria-disabled={none || undefined} aria-describedby={none ? reasonId : undefined}
        onClick={() => { if (!none) onOpen(); }}
      >
        Sources ({count})
      </button>
      {none && <span id={reasonId} className="dsp-reason">{NO_SOURCES_REASON}</span>}
    </span>
  );
}

/** Design p/14#640: a bare pill beside a title reads as 'this SOURCE is DISPUTED'. The row says in visible text what it covers: a card checks a claim of a statement that cites the source.
 *  The pill word is the card's own (pillTextOf). */
export function VerdictNote({ verdict, cards, tag }: { verdict: NonNullable<DebateSource['verdict']>; cards: number; tag?: DebateSource['verdictTag'] }) {
  const label = cards === 1 ? 'Fact-check on the statement citing it:' : 'Fact-checks on statements citing it:';
  return (
    <span className="dsp-verdict-note">
      {label} <span className="dsp-verdict" data-verdict={verdict}>{pillTextOf(verdict === 'none' ? undefined : verdict)}</span>{tag && ` · ${tag}`}{cards > 1 && ` (worst of ${cards})`}
    </span>
  );
}

export function SourceRowView({ source, showCamps }: { source: DebateSource; showCamps: boolean }) {
  const topic = useTopic();
  const [open, setOpen] = useState(false);
  const cardId = useId();
  const { doc } = source;
  const rowRef = useRef<HTMLLIElement>(null);
  const { state, retry } = useSourceCard(doc.docId, useSeen(rowRef)); // t/2909: ask for the cards of the rows that have been on screen
  const year = (state.status === 'ready' ? yearOf(state.card?.date_published) : null) ?? doc.year;
  return (
    <li className="dsp-row" ref={rowRef}>
      <button type="button" className="dsp-row-title" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={() => setOpen(o => !o)}>{doc.title}</button>
      {doc.idLike && <span className="dsp-row-note">title not recorded</span>}
      <span className="dsp-row-meta">
        {year && <span className="dsp-year">{year}</span>}
        {source.statements} statement{source.statements === 1 ? '' : 's'}
        {showCamps && source.verdict && <VerdictNote verdict={source.verdict} cards={source.verdictCards} tag={source.verdictTag} />}
        {showCamps && source.camps.map(c => <span key={c} className="dsp-camp">{topic.campByKey(c)?.label ?? c}</span>)}
      </span>
      <SourceOneLiner state={state} retry={retry} />
      {open && <SourceDocCard doc={doc} id={cardId} showOneLiner={false} />}
    </li>
  );
}

export function DebateSourcesPanel({ sources, showCamps, onClose }: { sources: DebateSources; showCamps: boolean; onClose: () => void }) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const modal = !useMinWidth(RESIZABLE_FROM);
  useEffect(() => { ref.current?.querySelector<HTMLElement>('.dsp-close')?.focus({ preventScroll: true }); }, []);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (!modal || e.key !== 'Tab' || !ref.current) return;
    const f = [...ref.current.querySelectorAll<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])')].filter(el => !el.hasAttribute('disabled'));
    if (f.length === 0) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus({ preventScroll: true }); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus({ preventScroll: true }); }
  };
  const { cited, offeredTotal } = sources;
  const body = (
    <>
      <header className="dsp-head">
        <button type="button" className="btn btn-sm dsp-close" onClick={onClose}>Close</button>
        <h3 id={titleId} className="dsp-title">Sources cited in this debate</h3>
      </header>
      <div className="dsp-body">
        <p className="dsp-count">{offeredTotal > 0 ? `${cited.length} cited of ${offeredTotal} offered` : `${cited.length} cited`}</p>
        {offeredTotal === 0 && <p className="dsp-note">Sources named without a link are not listed here.</p>}
        <ul className="dsp-list">{cited.map(s => <SourceRowView key={s.doc.docId} source={s} showCamps={showCamps} />)}</ul>
      </div>
    </>
  );
  if (!modal) {
    return <div ref={ref} role="region" aria-labelledby={titleId} className="dsp-panel dsp-panel--region" onKeyDown={onKeyDown}>{body}</div>;
  }
  return createPortal(
    <div className="dsp-scrim" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} className="dsp-panel dsp-panel--sheet" onClick={e => e.stopPropagation()} onKeyDown={onKeyDown}>{body}</div>
    </div>,
    document.body,
  );
}
