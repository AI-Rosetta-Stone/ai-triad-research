// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: one marked glossary term in running text. The popup itself is the shared `Term` extended with an `entry` prop
// (Rosetta Stone, t/1531#2: entry, isAdmin, onEdit, onOpenEntity, onTurnClick). TEMPORARY: until that lands this renders a
// minimal text-only stand-in with the same trigger markup (a dotted-underline button) so marks, matching and the editor can
// be built and tested; the swap is the body of `GlossaryTermView` only. Definitions are plain text (SO condition 6).

import { useId, useState, type ReactNode } from 'react';
import { useGlossary, useGlossaryEntry } from './GlossaryContext';
import '../../shared/Term.css';

export function GlossaryTermView({ entryId, children }: { entryId: string; children: ReactNode }) {
  const entry = useGlossaryEntry(entryId);
  const glossary = useGlossary();
  const [open, setOpen] = useState(false);
  const tipId = useId();
  // An entry that no longer resolves shows the term with no popup (SO condition 4).
  if (!entry || (entry.kind === 'text' && !entry.definition)) return <>{children}</>;
  const body = entry.kind === 'text' ? entry.definition : entry.term;
  return (
    <span className="glossary-term" data-glossary-term={entry.id}
      onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)}>
      <button type="button" className="glossary-term-trigger" aria-expanded={open} aria-describedby={open ? tipId : undefined}
        onClick={() => setOpen(o => !o)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
        {children}
      </button>
      {open && (
        <span role="tooltip" id={tipId} className="glossary-term-tooltip" data-glossary-admin={glossary ? 'y' : undefined}>
          <span className="glossary-term-card">{body}</span>
        </span>
      )}
    </span>
  );
}
