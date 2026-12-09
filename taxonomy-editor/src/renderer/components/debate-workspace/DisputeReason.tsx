// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1679 (docs/ux/debate-dispute-row-layout.md §3-§4): the winning position's pill reads `Safetyist · Stronger ▾` and opens the reason as a non-modal
// popover (a bottom sheet under 640px). Click outside, Esc or Tab away closes it; focus returns to the pill after Esc. With no reason text the pill still
// says Stronger but is plain text. A find match inside the reason opens it.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CampText } from './campText';
import { reasonHeading } from './disputeReasonText';
import './DisputeReason.css';

const NARROW = '(max-width: 639px)';

function useNarrow(): boolean {
  const query = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW).matches;
  const [narrow, setNarrow] = useState(query);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(NARROW);
    const on = (): void => setNarrow(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return narrow;
}

export function StrongerPill({ camp, campClass, hasReason, findHit, children }: {
  camp: string; campClass: string; hasReason: boolean;
  /** The find bar has a match in the reason text: open it so the match has an element. */
  findHit: boolean;
  /** The reason text (a highlighted string, so find counts it). */
  children: ReactNode;
}) {
  const [picked, setPicked] = useState(false);
  const open = picked || findHit;
  const narrow = useNarrow();
  const id = useId();
  const headingId = `${id}-h`;
  const wrapRef = useRef<HTMLSpanElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean): void => { setPicked(false); if (refocus) buttonRef.current?.focus(); };

  useEffect(() => {
    if (!open || narrow) return;
    const outside = (e: MouseEvent): void => { if (!wrapRef.current?.contains(e.target as Node)) setPicked(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open, narrow]);

  if (!hasReason) return <span className={`syn-camp-chip syn-stronger-pill ${campClass}`}>{camp} · Stronger</span>;
  const card = (
    <div ref={narrow ? sheetRef : undefined} id={id} role="dialog" aria-labelledby={headingId} tabIndex={-1} className={`syn-reason${narrow ? ' syn-reason-sheet' : ''}`}>
      <p id={headingId} className="syn-reason-heading"><CampText text={reasonHeading(camp)} /></p>
      <p className="syn-reason-body">{children}</p>
      {narrow && <button type="button" className="btn btn-ghost syn-reason-close" onClick={() => close(true)}>Close</button>}
    </div>
  );
  return (
    <span className="syn-stronger-wrap" ref={wrapRef}
      onKeyDown={e => { if (e.key === 'Escape' && picked) { e.stopPropagation(); close(true); } }}
      onBlur={e => { const to = e.relatedTarget as Node | null; if (!wrapRef.current?.contains(to) && !sheetRef.current?.contains(to)) setPicked(false); }}>
      <button ref={buttonRef} type="button" className={`syn-camp-chip syn-stronger-pill syn-stronger-btn ${campClass}`}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => setPicked(o => !o)}>
        {camp} · Stronger ▾
      </button>
      {/* The sheet is portalled to <body>: the synthesis panel is a size container, which makes `position: fixed` relative to the pane (the nav rail then covers the sheet's left edge). React events still bubble through the portal. */}
      {open && (narrow ? createPortal(<><div className="syn-sheet-backdrop" onClick={() => close(true)} />{card}</>, document.body) : card)}
    </span>
  );
}
