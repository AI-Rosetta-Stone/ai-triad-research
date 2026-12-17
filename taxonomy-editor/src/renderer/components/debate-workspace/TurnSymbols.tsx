// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2465 (Design t/2465#2): the turn symbols in a statement header are buttons again. Hover and keyboard focus show the app's hint
// card with the analogy; a click, Enter or Space opens a small non-modal popover under the symbol (the symbol large plus the full
// analogy). Esc closes it and returns focus to the symbol; a click outside closes it; opening another symbol closes the first.
// A click never reaches the card's collapse toggle.

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useRailHint } from '../shared/useRailHint';
import './TurnSymbols.css';

type TurnSymbol = { symbol: string; tooltip: string };

function TurnSymbolButton({ s, open, onToggle, onClose }: { s: TurnSymbol; open: boolean; onToggle: () => void; onClose: () => void }) {
  const { handlers, card } = useRailHint(s.tooltip, 'below');
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLSpanElement | null>(null);
  const popId = useId();
  const [above, setAbove] = useState(false);

  useLayoutEffect(() => {
    if (!open) { setAbove(false); return; }
    const pop = popRef.current;
    const btn = btnRef.current;
    if (!pop || !btn) return;
    const room = window.innerHeight - btn.getBoundingClientRect().bottom;
    setAbove(room < pop.offsetHeight + 8 && btn.getBoundingClientRect().top > pop.offsetHeight + 8);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => { if (!wrapRef.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
      btnRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, onClose]);

  return (
    <span className="debate-turn-symbol-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="debate-turn-symbol"
        aria-label={s.tooltip}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onClick={(e) => { e.stopPropagation(); handlers.onMouseLeave(); onToggle(); }}
        onMouseEnter={handlers.onMouseEnter}
        onMouseLeave={handlers.onMouseLeave}
        onFocus={handlers.onFocus}
        onBlur={handlers.onBlur}
        onKeyDown={handlers.onKeyDown}
      >
        {s.symbol}
        {!open && card}
      </button>
      {open && (
        <span
          id={popId}
          ref={popRef}
          className={`debate-turn-symbol-pop${above ? ' debate-turn-symbol-pop--above' : ''}`}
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
  return (
    <span className="debate-turn-symbols">
      {turnSymbols.map((s, i) => (
        <TurnSymbolButton
          key={i}
          s={s}
          open={openIdx === i}
          onToggle={() => setOpenIdx(openIdx === i ? null : i)}
          onClose={() => setOpenIdx((cur) => (cur === i ? null : cur))}
        />
      ))}
    </span>
  );
}
