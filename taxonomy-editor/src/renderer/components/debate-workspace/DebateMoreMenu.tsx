// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1195 (Design spec t/1195#2): the debate header's "More" overflow menu. Opens on click, Enter or Space; arrow keys,
// Home and End move; Escape closes and returns focus to the button; an outside click closes. Items are real
// menuitems (32 px rows, 44 px on a phone). Renders nothing when it has no items.

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import './DebateMoreMenu.css';

export interface MoreMenuItem {
  key: string;
  label: string;
  title?: string;
  /** True when what the item controls is on (the comments sidebar, diagnostics mode). Read as aria-checked. */
  active?: boolean;
  onSelect: () => void;
  /** t/1316: a separator line above this item. */
  separatorBefore?: boolean;
  /** t/1316: a group label above this item (and the items that follow it with the same group), e.g. 'Export'. */
  group?: string;
  /** Accessible name when the visible label alone is ambiguous (the Export formats read 'PDF', named 'Export as PDF'). */
  ariaLabel?: string;
  disabled?: boolean;
  /** t/2333: looks and reads disabled (aria-disabled) but stays focusable, so its reason in `title` is reachable; selecting it does nothing. */
  ariaDisabled?: boolean;
  /** t/2333: visible muted text under the item saying why it does nothing; the item is aria-describedby it. Keyboard and touch cannot read a title. */
  reason?: string;
}

/** t/2503: the popover (640px and up) never leaves the viewport: shifted left when it would run past the right edge, flipped above More when it would run past the bottom. */
const SHEET_MAX_PX = 639;
const EDGE_PX = 8;

export function DebateMoreMenu({ items }: { items: MoreMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!open || !el || window.innerWidth <= SHEET_MAX_PX) return;
    el.style.transform = '';
    el.style.top = '';
    el.style.bottom = '';
    const r = el.getBoundingClientRect();
    const shift = Math.min(0, window.innerWidth - EDGE_PX - r.right);
    if (shift < 0) el.style.transform = `translateX(${Math.max(shift, EDGE_PX - r.left)}px)`;
    if (r.bottom > window.innerHeight - EDGE_PX && buttonRef.current && buttonRef.current.getBoundingClientRect().top > r.height + EDGE_PX) {
      el.style.top = 'auto';
      el.style.bottom = 'calc(100% + 4px)';
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus();
    const onDown = (e: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  if (items.length === 0) return null;

  const move = (to: number) => itemRefs.current[(to + items.length) % items.length]?.focus();
  const onMenuKey = (e: React.KeyboardEvent) => {
    const at = itemRefs.current.findIndex(el => el === document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(at + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(at - 1); }
    else if (e.key === 'Home') { e.preventDefault(); move(0); }
    else if (e.key === 'End') { e.preventDefault(); move(items.length - 1); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div ref={wrapRef} className="debate-more-wrap">
      <button
        ref={buttonRef} type="button" className="btn btn-sm debate-more-btn"
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(o => !o)}
      >
        More &#9662;
      </button>
      {open && <div className="debate-more-backdrop" aria-hidden="true" onMouseDown={() => close(true)} />}
      {open && (
        <div ref={menuRef} id={menuId} role="menu" aria-label="More" className="debate-more-menu" onKeyDown={onMenuKey}>
          {items.map((it, i) => (
            <Fragment key={it.key}>
              {it.separatorBefore && <div role="separator" className="debate-more-separator" />}
              {it.group && it.group !== items[i - 1]?.group && <div className="debate-more-group-label" aria-hidden="true">{it.group}</div>}
              <button
                ref={el => { itemRefs.current[i] = el; }} type="button" role="menuitem" tabIndex={-1}
                className={`debate-more-item${it.active ? ' debate-more-item-active' : ''}${it.group ? ' debate-more-item-grouped' : ''}`}
                title={it.title} aria-current={it.active || undefined} aria-label={it.ariaLabel} disabled={it.disabled} aria-disabled={it.ariaDisabled || undefined} aria-describedby={it.reason ? `${menuId}-${it.key}-reason` : undefined}
                onClick={() => { close(false); if (!it.ariaDisabled) it.onSelect(); }}
              >
                {it.label}
              </button>
              {it.reason && <div id={`${menuId}-${it.key}-reason`} className="debate-more-reason">{it.reason}</div>}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
