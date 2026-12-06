// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1327 (Design p/14#307, wording Comp-Linguist p/186#8): the status pill on an anticipated-attack card. 'Unverified' means no
// steelman-fidelity verdict (no check linked, or the check could not run), so that pill explains itself: a focusable button with a
// card on hover, keyboard focus and tap (tap toggles; Esc or a press elsewhere closes). Other statuses stay a plain label.
// One component for the claim map (TaxonomyRefs) and the How claims (StatementHowClaims).

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { anchoredPosition } from './WhyNodePopover';
import './AttackStatusPill.css';

export const UNVERIFIED_EXPLANATION =
  'Unverified: nothing has checked whether this attack fairly describes the position it targets. Read it as the debater’s framing, not a confirmed account of that camp’s view.';

/** A focusable chip with an explanation card (hover, keyboard focus, tap). Shared by the 'Unverified' pill (t/1327) and the planned-move chips (How view). */
export function ExplainedChip({ explanation, className, children }: { explanation: string; className: string; children: ReactNode }) {
  const id = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLSpanElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const shown = !dismissed && (hover || focus || pinned);

  useEffect(() => {
    if (!shown || !btnRef.current || !cardRef.current) { setPos(null); return; }
    const card = cardRef.current;
    setPos(anchoredPosition(btnRef.current.getBoundingClientRect(), { width: card.offsetWidth, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [shown]);

  useEffect(() => {
    if (!shown) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPinned(false); setDismissed(true); } };
    const onDown = (e: MouseEvent) => { if (!btnRef.current?.contains(e.target as Node)) { setPinned(false); } };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('mousedown', onDown, true); };
  }, [shown]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`explained-chip ${className}`}
        aria-describedby={id}
        aria-expanded={shown}
        onMouseEnter={() => { setHover(true); setDismissed(false); }}
        onMouseLeave={() => setHover(false)}
        onFocus={() => { setFocus(true); setDismissed(false); }}
        onBlur={() => setFocus(false)}
        onClick={() => { setDismissed(false); setPinned(p => !p); }}
      >
        {children}
      </button>
      <span id={id} className="attack-status-sr">{explanation}</span>
      {shown && createPortal(
        // eslint-disable-next-line local/no-inline-style -- the card is placed from the pill's screen rectangle
        <span ref={cardRef} aria-hidden="true" className="attack-status-card" style={pos ? { top: pos.top, left: pos.left } : { top: 0, left: 0, opacity: 0 }}>
          {explanation}
        </span>,
        document.body,
      )}
    </>
  );
}

export function AttackStatusPill({ status }: { status: string }) {
  if (status !== 'Unverified') return <span className="claim-map-attack-status">{status}</span>;
  return <ExplainedChip explanation={UNVERIFIED_EXPLANATION} className="claim-map-attack-status claim-map-attack-status-btn">Unverified</ExplainedChip>;
}
