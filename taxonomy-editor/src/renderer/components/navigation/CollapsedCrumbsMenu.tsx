// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1851: a folded crumb with an href also goes up (onUp). t/1767 (docs/ux/debate-three-views.md §7 step 3): the `…` button that stands for the view and group crumbs when the bar is too narrow. It opens a
// small menu listing them; choosing one runs its onSelect and closes the menu, focus returns to `…`. Same keyboard model as the Recent menu.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Crumb } from '../../navigation/types';

export function CollapsedCrumbsMenu({ crumbs, onUp }: { crumbs: Crumb[]; onUp?: (href: string) => void }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) close(false);
    };
    window.addEventListener('mousedown', handler);
    return () => window.removeEventListener('mousedown', handler);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (n: number) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus({ preventScroll: true }); };
    switch (e.key) {
      case 'ArrowDown': focus(at + 1); break;
      case 'ArrowUp': focus(at - 1); break;
      case 'Home': focus(0); break;
      case 'End': focus(items.length - 1); break;
      case 'Escape': e.preventDefault(); close(true); break;
      case 'Tab': close(false); break;
    }
  };

  return (
    <li className="nav-locbar-crumb nav-locbar-collapsed" data-crumb="…">
      <span className="nav-locbar-collapse-wrap">
        <button
          ref={buttonRef}
          type="button"
          className="nav-locbar-link nav-locbar-subcrumb nav-locbar-more"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="More of the breadcrumb"
          title={crumbs.map(c => c.text).join(' › ')}
          onClick={() => setOpen(o => !o)}
        >
          …
        </button>
        {open && (
          <div ref={menuRef} className="nav-locbar-menu" role="menu" aria-label="Breadcrumb" onKeyDown={onKeyDown}>
            {crumbs.map((crumb, i) => {
              const act = crumb.onSelect ?? (crumb.href && onUp ? () => onUp(crumb.href!) : undefined);
              return (
                <button
                  key={crumb.key ?? i}
                  type="button"
                  role="menuitem"
                  className={`nav-locbar-menu-item${act ? '' : ' nav-locbar-menu-plain'}`}
                  aria-disabled={act ? undefined : true}
                  onClick={() => { if (!act) return; close(true); act(); }}
                >
                  <span className="nav-locbar-menu-label">{crumb.text}</span>
                </button>
              );
            })}
          </div>
        )}
      </span>
      <ChevronRight className="nav-locbar-separator" aria-hidden="true" />
    </li>
  );
}
