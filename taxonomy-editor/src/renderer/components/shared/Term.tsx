// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: a glossary term in running text. It shows the one-line definition on hover (after a short delay), on keyboard
// focus and on tap/click (hover alone fails on touch). It stays open while the pointer is over the term or the card, or while
// the term has focus (WCAG 1.4.13), closes on Escape, on leaving, and on a tap outside, and names the tooltip with
// aria-describedby. A term the glossary does not define renders as plain text (and a WARN says so).

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { findGlossaryEntry } from './glossary';
import './Term.css';

interface TermProps {
  /** The glossary term, e.g. 'Steelman'. */
  term: string;
  /** What to show in the text; defaults to the term itself (use it for a plural or a different case). */
  children?: ReactNode;
}

/** Hover opens the card after this delay, so a pointer passing over text does not flash it. */
export const HOVER_DELAY_MS = 300;

export function Term({ term, children }: TermProps) {
  const entry = findGlossaryEntry(term);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();

  useEffect(() => {
    if (!entry) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'term', level: 'warn',
        message: `Term "${term}" is not in the glossary; rendering it as plain text (WARN: fallback)`,
        error: { name: 'UnknownGlossaryTerm', message: term },
      });
    }
  }, [entry, term]);

  const clearHover = () => { if (hoverTimer.current !== null) { clearTimeout(hoverTimer.current); hoverTimer.current = null; } };
  useEffect(() => clearHover, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  if (!entry) return <>{children ?? term}</>;

  return (
    <span className="glossary-term" ref={wrapRef} onMouseEnter={() => { clearHover(); hoverTimer.current = setTimeout(() => setOpen(true), HOVER_DELAY_MS); }}
      onMouseLeave={() => { clearHover(); setOpen(false); }}>
      <button
        type="button"
        className="glossary-term-trigger"
        aria-describedby={open ? tipId : undefined}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}
      >
        {children ?? term}
      </button>
      {open && (
        <span role="tooltip" id={tipId} className="glossary-term-tooltip">
          <span className="glossary-term-card">{entry.tooltip}</span>
        </span>
      )}
    </span>
  );
}
