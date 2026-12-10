// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1823 (docs/ux/debate-term-marks-everywhere.md §6, TL amendment t/1822#4): the delegated toggle. A row whose prose carries term
// marks keeps click-anywhere for mouse users, but a click on a mark (it opens the term card), on another control, or one that ends a
// text selection must not toggle the row. Keyboard users toggle with the row's own caret button.

/** What a click lands on that is a control of its own: a term mark (aria-haspopup=dialog), a button, link, form field or label. */
const OWN_CONTROL = '[aria-haspopup="dialog"], button, a[href], input, select, textarea, label, [role="button"], [role="link"]';

/** True when a click on `row` should toggle it: not on a control inside the row, and not the end of a non-empty selection in it. */
export function rowClickToggles(target: EventTarget | null, row: Element, selection: Selection | null = typeof window !== 'undefined' ? window.getSelection() : null): boolean {
  // A term card is drawn in a portal on document.body (t/1827), but React bubbles its events to the row's handler: a click anywhere
  // in the card (its x, a turn link, Edit, its text) is not a click on the row (TL p/407#65).
  if (target instanceof Node && !row.contains(target)) return false;
  if (target instanceof Element) {
    const control = target.closest(OWN_CONTROL);
    if (control && control !== row && row.contains(control)) return false;
  }
  return !endsSelectionIn(row, selection);
}

/** A non-empty (not whitespace-only) text selection with either end inside the row: the click ended a drag to select, not a toggle. */
function endsSelectionIn(row: Element, selection: Selection | null): boolean {
  if (!selection || selection.isCollapsed || selection.toString().trim() === '') return false;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  return !!((anchor && row.contains(anchor)) || (focus && row.contains(focus)));
}
