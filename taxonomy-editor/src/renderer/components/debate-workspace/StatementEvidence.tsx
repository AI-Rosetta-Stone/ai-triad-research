// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169 (Design t/3168#2): a statement's `Evidence (n)` link, before Explain, and the list it opens under the footer, like Caveats.
// No link when the statement has no evidence (an opening, an intervention, a debate with no evidence stage, a shared copy).

import { useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { EvidenceContext, useStatementEvidence, useStatementEvidenceCount } from './EvidenceContext';
import { QualityCell, SourceButton, typeWord } from './EvidenceParts';
import './EvidenceParts.css';

export const evidenceListId = (entryId: string): string => `statement-evidence-${entryId}`;

interface Disclosure { open: boolean; toggle: () => void; close: () => void }

/** The open state of a statement's evidence list; closing hands focus back to its link. */
export function useEvidenceDisclosure(entry: { id: string } | undefined): Disclosure {
  const entryId = entry?.id;
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen(o => !o), []);
  const close = useCallback(() => {
    setOpen(false);
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-evidence-link="${entryId}"]`)?.focus({ preventScroll: true }));
  }, [entryId]);
  return { open, toggle, close };
}

export function EvidenceLink({ entryId, open, onToggle }: { entryId: string; open: boolean; onToggle: () => void }) {
  const count = useStatementEvidenceCount(entryId);
  if (count === 0) return null;
  return (
    <button type="button" className="debate-reasoning-toggle" data-evidence-link={entryId} aria-expanded={open} aria-controls={open ? evidenceListId(entryId) : undefined} onClick={onToggle} title="The evidence collected for this statement">
      {`Evidence (${count})`}
    </button>
  );
}

/** The open list under a statement's footer; nothing while closed. */
export function EvidenceSlot({ entry, disclosure }: { entry: { id: string } | undefined; disclosure: Disclosure }) {
  if (!disclosure.open || !entry) return null;
  return <StatementEvidenceList entryId={entry.id} onClose={disclosure.close} />;
}

export function StatementEvidenceList({ entryId, onClose }: { entryId: string; onClose: () => void }) {
  const items = useStatementEvidence(entryId);
  const { published, requested, fetch, request, retry } = useContext(EvidenceContext);
  const [openCard, setOpenCard] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const waiting = !items && published && !(requested && fetch === 'idle'); // t/3306: the count came with the debate; the items are fetched now, on opening
  useEffect(() => { if (waiting) request(); }, [waiting, request]);
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  if (waiting) {
    const failed = requested && fetch === 'error';
    return (
      <div ref={root} className="statement-evidence" id={evidenceListId(entryId)} role="region" aria-labelledby={titleId} tabIndex={-1} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
        <h4 id={titleId}>Collected for this statement</h4>
        <p role={failed ? 'alert' : 'status'}>{failed ? 'Couldn\u2019t load this debate\u2019s evidence.' : 'Loading evidence. This can take a moment for a long debate.'}</p>
        {failed && <button type="button" className="evidence-link" onClick={retry}>Retry</button>}
        <button type="button" className="statement-evidence-close" onClick={onClose}>Close</button>
      </div>
    );
  }
  if (!items || items.length === 0) {
    if (!published || !requested) return null;
    // Loaded, but nothing for a statement the server counted: the file is gone or lacks it.
    return (
      <div ref={root} className="statement-evidence" id={evidenceListId(entryId)} role="region" aria-labelledby={titleId} tabIndex={-1} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
        <h4 id={titleId}>Collected for this statement</h4>
        <p role="status">This debate&apos;s evidence is no longer available.</p>
        <button type="button" className="statement-evidence-close" onClick={onClose}>Close</button>
      </div>
    );
  }
  return (
    <div
      ref={root} className="statement-evidence" id={evidenceListId(entryId)} role="region" aria-labelledby={titleId} tabIndex={-1}
      onKeyDown={e => { if (e.key === 'Escape' && openCard === null) { e.stopPropagation(); onClose(); } }}
    >
      <h4 id={titleId}>Collected for this statement</h4>
      <ul className="evidence-list">
        {items.map((it, i) => (
          <li key={i} className="evidence-block">
            <span>{typeWord(it)}</span>
            <span><QualityCell item={it} /></span>
            <span className="evidence-text">{it.text}</span>
            <SourceButton item={it} open={openCard === i} onToggle={o => setOpenCard(o ? i : null)} />
          </li>
        ))}
      </ul>
      <button type="button" className="statement-evidence-close" onClick={onClose}>Close</button>
    </div>
  );
}
