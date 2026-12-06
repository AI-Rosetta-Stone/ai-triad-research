// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1186, extracted from Toolbar.tsx for t/1430: the hint card for a control, drawn through a portal at the control's
// screen position. It shows on hover and on keyboard focus (not on a mouse-click focus), and hides on leave, blur,
// Escape and scroll. The card is a visual aid only: the same text is the control's aria-description, so it is aria-hidden.

import { useEffect, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './useRailHint.css';

export type RailHintPlacement = 'right' | 'below';

export function useRailHint(hint: string | undefined, placement: RailHintPlacement = 'right') {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const show = (e: { currentTarget: HTMLElement }) => { if (hint) setRect(e.currentTarget.getBoundingClientRect()); };
  const hide = () => setRect(null);
  // The card is placed once, from the rect at show time: hide it when anything scrolls (the rail or the page) rather than leave it adrift.
  useEffect(() => {
    if (!rect) return;
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [rect]);
  const handlers = {
    onMouseEnter: show,
    onMouseLeave: hide,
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
      <span className={`toolbar-hint${below ? ' toolbar-hint-below' : ''}`} aria-hidden="true" style={below ? { left: rect.left, top: rect.bottom + 6 } : { left: rect.right + 8, top: rect.top + rect.height / 2 }}>{hint}</span>,
      document.body,
    )
    : null;
  return { handlers, card };
}
