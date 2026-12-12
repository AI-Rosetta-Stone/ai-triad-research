// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1885 (Design p/14#564): when a save is refused while the form is on 'Link to an existing item', move focus to the link choice (the checked row,
// else the first), not the alert, so the admin can pick another target.
import { useEffect } from 'react';
import { scrollWithin } from '../../../utils/scrollWithin';
import type { SaveFailure } from './editorLogic';

export function useFocusLinkOnRefusal(failure: SaveFailure | null, choice: 'link' | 'text'): void {
  useEffect(() => {
    if (failure?.kind !== 'refused' || choice !== 'link') return;
    const rows = document.querySelectorAll<HTMLInputElement>('.glossary-candidates input[type="radio"]');
    const target = [...rows].find(r => r.checked) ?? rows[0];
    if (!target) return;
    // focus() would scroll every scrollable ancestor (local/no-scroll-ancestors); scroll only the dialog's own scroller, so the row is in view even below the fold.
    target.focus({ preventScroll: true });
    scrollWithin(target, { block: 'nearest' });
  }, [failure, choice]);
}
