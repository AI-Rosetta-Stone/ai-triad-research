// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1186, extracted from Toolbar.tsx for t/1430: the hint card for a control, drawn through a portal at the control's
// screen position. It shows on hover and on keyboard focus (not on a mouse-click focus), and hides on leave, blur,
// Escape and scroll. The card is a visual aid only: the same text is the control's aria-description, so it is aria-hidden.
// WCAG 1.4.13 (t/1430): the card stays while the pointer is on it (a short grace after leaving the control), Escape dismisses it
// even when it was shown by hover alone, and it never sits closer than EDGE px to the viewport edge.

import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './useRailHint.css';

export type RailHintPlacement = 'right' | 'below';

const EDGE = 8;
const GRACE_MS = 150;
const MIN_BESIDE_ROOM = 120; // px a right-placed card needs beside its control to stay there

export function useRailHint(hint: string | undefined, placement: RailHintPlacement = 'right') {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const cardRef = useRef<HTMLSpanElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelHide = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  const show = (e: { currentTarget: HTMLElement }) => { cancelHide(); if (hint) setRect(e.currentTarget.getBoundingClientRect()); };
  const hide = () => { cancelHide(); setRect(null); };
  const hideSoon = () => { cancelHide(); timer.current = setTimeout(hide, GRACE_MS); };
  useEffect(() => cancelHide, []);
  // Escape dismisses the card wherever focus is: a hover-only card has no focused control to hear the key.
  useEffect(() => {
    if (!rect) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') hide(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [rect]);
  // Keep the card EDGE px inside the viewport: placed at the control's position first, then nudged by its measured size.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!rect || !el) return;
    const w = el.offsetWidth;
    const placed = parseFloat(el.style.left);
    // t/2117: a card beside the rail never slides left over the control it describes (at phone widths it is wider than the room to the
    // right of the rail, and clamping its left edge would cover the focused control, WCAG 2.2 Focus Not Obscured): it stays where it was
    // placed and wraps inside the room that is left. Only when that room is too small to read does the old clamp apply.
    const keepBeside = placement === 'right' && window.innerWidth - EDGE - placed >= MIN_BESIDE_ROOM;
    const left = keepBeside ? placed : Math.max(EDGE, Math.min(placed, window.innerWidth - EDGE - w));
    el.style.left = `${left}px`;
    // The card is placed by `left` alone, so its shrink-to-fit width would run to the viewport edge: cap it by the room that is left.
    el.style.maxWidth = `${Math.max(0, window.innerWidth - EDGE - left)}px`;
    if (el.scrollWidth > el.clientWidth) el.style.whiteSpace = 'normal';
  }, [rect, placement]);
  // The card is placed once, from the rect at show time: hide it when anything scrolls (the rail or the page) rather than leave it adrift.
  useEffect(() => {
    if (!rect) return;
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [rect]);
  const handlers = {
    onMouseEnter: show,
    onMouseLeave: hideSoon,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      let keyboard = true;
      try { keyboard = e.currentTarget.matches(':focus-visible'); } catch (err) {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'toolbar', level: 'warn', message: 'matches(:focus-visible) unsupported; showing the rail hint on any focus (WARN: fallback)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      }
      if (keyboard) show(e);
    },
    onBlur: hide,
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); },
  };
  const below = placement === 'below';
  const card = rect && hint
    ? createPortal(
      // eslint-disable-next-line local/no-inline-style -- the position is the control's measured screen rect
      <span ref={cardRef} className={`toolbar-hint${below ? ' toolbar-hint-below' : ''}`} aria-hidden="true" onMouseEnter={cancelHide} onMouseLeave={hideSoon} style={below ? { left: rect.left, top: rect.bottom + 6 } : { left: rect.right + 8, top: rect.top + rect.height / 2 }}>{hint}</span>,
      document.body,
    )
    : null;
  return { handlers, card };
}
