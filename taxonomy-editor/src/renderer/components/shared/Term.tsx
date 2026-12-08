// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: a glossary term in running text. It shows the one-line definition on hover (after a short delay), on keyboard
// focus and on tap/click (hover alone fails on touch). It stays open while the pointer is over the term or the card, or while
// the term has focus (WCAG 1.4.13), closes on Escape, on leaving, and on a tap outside, and names the tooltip with
// aria-describedby. A real click is pointerdown, focus, click: opening on focus and toggling on click would close it again,
// so a click on a card that hover or focus opened keeps it open (and a second click closes it). A touch tap makes the browser emit a late
// emulated mouseenter; only a real mouse pointer (not touch) starts the hover timer, so a tapped card is never marked hover-opened.
// The card is clamped to the viewport and flips below the term when there is no room above. A term the glossary does not define renders as plain text (and a WARN says so).

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { findGlossaryEntry } from './glossary';
import { HOVER_DELAY_MS } from './termConstants';
import { DebateTerm, type DebateTermProps } from './DebateTerm';
import './Term.css';

interface AppTermProps {
  /** The glossary term, e.g. 'Steelman'. */
  term: string;
  /** What to show in the text; defaults to the term itself (use it for a plural or a different case). */
  children?: ReactNode;
  entry?: undefined;
}

/** t/1531: `<Term entry={…}>` is a term a debate coined (a text definition or an entity card; DebateTerm.tsx); `<Term term="Steelman">` is the app glossary. */
export type TermProps = AppTermProps | (DebateTermProps & { term?: undefined });

export { HOVER_DELAY_MS };

export function Term(props: TermProps) {
  return props.entry ? <DebateTerm {...props} /> : <AppTerm term={props.term} children={props.children} />;
}

function AppTerm({ term, children }: { term: string; children?: ReactNode }) {
  const entry = findGlossaryEntry(term);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ dx: number; below: boolean }>({ dx: 0, below: false });
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openedBy = useRef<'hover' | 'focus' | 'click' | null>(null);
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

  const show = (by: 'hover' | 'focus' | 'click') => { openedBy.current = by; setOpen(true); };
  const hide = () => { openedBy.current = null; setOpen(false); };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) hide();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [open]);

  // Clamp the card into the viewport (8 px margin) and flip it below the term when it would run off the top.
  useLayoutEffect(() => {
    if (!open) { setPlace({ dx: 0, below: false }); return; }
    const tip = tipRef.current;
    if (!tip) return;
    const r = tip.getBoundingClientRect();
    const margin = 8;
    let dx = 0;
    if (r.right > window.innerWidth - margin) dx = window.innerWidth - margin - r.right;
    if (r.left + dx < margin) dx = margin - r.left;
    setPlace({ dx, below: r.top < margin });
  }, [open]);

  if (!entry) return <>{children ?? term}</>;

  return (
    <span className="glossary-term" ref={wrapRef}
      onPointerEnter={(e) => { if (e.pointerType === 'touch') return; clearHover(); hoverTimer.current = setTimeout(() => show('hover'), HOVER_DELAY_MS); }}
      onPointerLeave={(e) => { if (e.pointerType === 'touch') return; clearHover(); hide(); }}>
      <button
        type="button"
        className="glossary-term-trigger"
        aria-describedby={open ? tipId : undefined}
        aria-expanded={open}
        onClick={() => { if (open && openedBy.current === 'click') hide(); else show('click'); }}
        onFocus={() => show('focus')}
        onBlur={hide}
        onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); hide(); } }}
      >
        {children ?? term}
      </button>
      {open && (
        // eslint-disable-next-line local/no-inline-style -- the horizontal shift is computed from the viewport
        <span ref={tipRef} role="tooltip" id={tipId} className={`glossary-term-tooltip${place.below ? ' glossary-term-tooltip--below' : ''}`}
          style={{ transform: `translateX(${place.dx}px)` }}>
          <span className="glossary-term-card">{entry.tooltip}</span>
        </span>
      )}
    </span>
  );
}
