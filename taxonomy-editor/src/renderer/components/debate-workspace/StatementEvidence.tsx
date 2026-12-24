// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3169 (Design t/3168#2): a statement's `Evidence (n)` link, before Explain, and the list it opens under the footer, like Caveats.
// No link when the statement has no evidence (an opening, an intervention, a debate with no evidence stage, a shared copy).

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useStatementEvidence } from './EvidenceContext';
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
  const items = useStatementEvidence(entryId);
  if (!items || items.length === 0) return null;
  return (
    <button type="button" className="debate-reasoning-toggle" data-evidence-link={entryId} aria-expanded={open} aria-controls={open ? evidenceListId(entryId) : undefined} onClick={onToggle} title="The evidence collected for this statement">
      {`Evidence (${items.length})`}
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
  const [openCard, setOpenCard] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  if (!items || items.length === 0) return null;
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
