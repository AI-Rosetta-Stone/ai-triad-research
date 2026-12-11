// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1885 (Design p/14#564): when a save is refused while the form is on 'Link to an existing item', move focus to the link choice (the checked row,
// else the first), not the alert, so the admin can pick another target.
import { useEffect } from 'react';
import type { SaveFailure } from './editorLogic';

export function useFocusLinkOnRefusal(failure: SaveFailure | null, choice: 'link' | 'text'): void {
  useEffect(() => {
    if (failure?.kind !== 'refused' || choice !== 'link') return;
    const rows = document.querySelectorAll<HTMLInputElement>('.glossary-candidates input[type="radio"]');
    const target = [...rows].find(r => r.checked) ?? rows[0];
    target?.focus({ preventScroll: true }); // the rows are already in view; focus() would scroll every ancestor (local/no-scroll-ancestors)
  }, [failure, choice]);
}
