// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2465 (Design t/2465#2): the turn symbols in a statement header are buttons again. Hover and keyboard focus show the app's hint
// card with the analogy; a click, Enter or Space opens a small non-modal popover under the symbol (the symbol large plus the full
// analogy). Esc closes it and returns focus to the symbol; a click outside closes it; opening another symbol closes the first.
// A click never reaches the card's collapse toggle.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useRailHint } from '../shared/useRailHint';
import './TurnSymbols.css';

type TurnSymbol = { symbol: string; tooltip: string };

function TurnSymbolButton({ s, idx, open, onToggle, onClose }: { s: TurnSymbol; idx: number; open: boolean; onToggle: (idx: number) => void; onClose: (idx: number) => void }) {
  const { handlers, card } = useRailHint(s.tooltip, 'below');
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLSpanElement | null>(null);
  const popId = useId();
  const [above, setAbove] = useState(false);
  const [shift, setShift] = useState<{ x: number; maxWidth: number | null }>({ x: 0, maxWidth: null });

  useLayoutEffect(() => {
    if (!open) { setAbove(false); setShift({ x: 0, maxWidth: null }); return; }
    const pop = popRef.current;
    const btn = btnRef.current;
    if (!pop || !btn) return;
    const r = btn.getBoundingClientRect();
    const room = window.innerHeight - r.bottom;
    setAbove(room < pop.offsetHeight + 8 && r.top > pop.offsetHeight + 8);
    // t/2516 (Design shot, 390): the popover is left-anchored to the symbol, so on a phone it ran past the pane's right edge and was clipped.
    // Keep it inside the statement card (the viewport when there is none): narrow it to the card and shift it left as far as needed.
    const box = btn.closest('.debate-statement')?.getBoundingClientRect();
    const minX = (box?.left ?? 0) + 8;
    const maxX = (box?.right ?? window.innerWidth) - 8;
    const width = Math.min(pop.offsetWidth, maxX - minX);
    const left = Math.max(minX, Math.min(r.left, maxX - width));
    setShift({ x: left - r.left, maxWidth: pop.offsetWidth > width ? width : null });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) onClose(idx); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose(idx);
      btnRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, onClose, idx]);

  return (
    <span className="debate-turn-symbol-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="debate-turn-symbol"
        aria-label={s.tooltip}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onClick={(e) => { e.stopPropagation(); handlers.onMouseLeave(); onToggle(idx); }}
        onMouseEnter={handlers.onMouseEnter}
        onMouseLeave={handlers.onMouseLeave}
        onFocus={handlers.onFocus}
        onBlur={handlers.onBlur}
        onKeyDown={handlers.onKeyDown}
      >
        {s.symbol}
      </button>
      {!open && card}
      {open && (
        <span
          id={popId}
          ref={popRef}
          className={`debate-turn-symbol-pop${above ? ' debate-turn-symbol-pop--above' : ''}`}
          style={shift.x || shift.maxWidth ? { left: shift.x, ...(shift.maxWidth ? { maxWidth: shift.maxWidth } : {}) } : undefined}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="debate-turn-symbol-pop-glyph" aria-hidden="true">{s.symbol}</span>
          <span className="debate-turn-symbol-pop-text">{s.tooltip}</span>
        </span>
      )}
    </span>
  );
}

export function TurnSymbols({ turnSymbols }: { turnSymbols: TurnSymbol[] }) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  // Stable callbacks (t/2516): the document listeners of an open popover are not torn down and re-added on every render.
  const toggle = useCallback((i: number) => setOpenIdx(cur => (cur === i ? null : i)), []);
  const close = useCallback((i: number) => setOpenIdx(cur => (cur === i ? null : cur)), []);
  return (
    <span className="debate-turn-symbols">
      {turnSymbols.map((s, i) => (
        <TurnSymbolButton key={i} s={s} idx={i} open={openIdx === i} onToggle={toggle} onClose={close} />
      ))}
    </span>
  );
}
