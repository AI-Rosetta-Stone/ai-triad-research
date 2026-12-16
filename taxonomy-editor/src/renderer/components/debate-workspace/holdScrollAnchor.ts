// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design t/2157#4): switching the View adds or removes a line on every collapsed card, so the cards move. Keep the card nearest the top of the
// viewport at the same screen position across the change: note its offset in the transcript scroller, run the change, and put the scroller back so
// that card sits where it did. Sets scrollTop of the one scroller only (never scrollIntoView or focus).

const SCROLLER = '.debate-scroll-content';
const CARD = '.debate-statement[data-entry-id]';

/** The first card whose bottom edge is below the scroller's top edge: the one the reader is looking at. */
function anchorCard(scroller: HTMLElement): { id: string; top: number } | null {
  const edge = scroller.getBoundingClientRect().top;
  for (const el of scroller.querySelectorAll<HTMLElement>(CARD)) {
    const r = el.getBoundingClientRect();
    if (r.bottom > edge + 1) return { id: el.getAttribute('data-entry-id') ?? '', top: r.top - edge };
  }
  return null;
}

/**
 * Note the card the reader is looking at now; the returned function puts the scroller back so that card sits where it did (t/2336: headings that
 * arrive in a render this component did not start). Call it before the DOM changes, and the returned function after the layout.
 */
export function captureScrollAnchor(root: ParentNode = document): () => void {
  const scroller = root.querySelector<HTMLElement>(SCROLLER);
  const before = scroller ? anchorCard(scroller) : null;
  return () => {
    if (!scroller || !before) return;
    const el = [...scroller.querySelectorAll<HTMLElement>(CARD)].find(c => c.getAttribute('data-entry-id') === before.id);
    if (!el) return;
    const drift = (el.getBoundingClientRect().top - scroller.getBoundingClientRect().top) - before.top;
    if (Math.abs(drift) >= 1) scroller.scrollTop += drift;
  };
}

/** Run `change`, then restore the anchor card's position after the next layout. */
export function holdScrollAnchor(change: () => void, root: ParentNode = document): void {
  const restore = captureScrollAnchor(root);
  change();
  requestAnimationFrame(restore);
}
