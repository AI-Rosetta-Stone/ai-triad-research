// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1684 (Design rulings t/1684#1-#2): a small info button after each Terms group heading that explains the group in one sentence. A native button
// (24px icon in a 44px touch target) toggles a popover on click, Enter or Space; click outside or Esc closes it and focus returns to the button. The text is also
// on the button through aria-describedby, so a screen reader reads it there. Under 640px the popover is the width of the section, not a sheet.

import { useEffect, useId, useRef, useState } from 'react';
import './GroupHelp.css';

export function GroupHelp({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrapRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent): void => { if (!wrapRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);
  return (
    <span className="terms-help" ref={wrapRef}
      onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); buttonRef.current?.focus(); } }}>
      <button ref={buttonRef} type="button" className="terms-help-btn" aria-label={`About ${label}`} aria-expanded={open} aria-describedby={`${id}-d`} onClick={() => setOpen(o => !o)}>
        <span className="terms-help-icon" aria-hidden="true">i</span>
      </button>
      <span id={`${id}-d`} className="terms-help-sr">{text}</span>
      {open && <span className="terms-help-pop" aria-hidden="true">{text}</span>}
    </span>
  );
}
