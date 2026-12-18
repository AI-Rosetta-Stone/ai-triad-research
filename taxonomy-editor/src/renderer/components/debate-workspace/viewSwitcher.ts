// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1768 (docs/ux/debate-three-views.md §3): a link that names a statement ('Show in transcript', an S link in the Report, Go to fact checks) must find the
// card on the page. The Report holds no statements, so the link first switches to Transcript, then lands once the card is mounted. The workspace registers its
// view switch here, so the many link sites need no prop drilling.

import type { DebateView } from './debateViews';
import { warnFallback } from './fallbackWarn';
import { afterViewTransition } from './viewTransition';

let switcher: ((view: DebateView) => void) | null = null;

/** The workspace registers (and on unmount clears) the function that switches the view. Returns the unregister function. */
export function registerViewSwitcher(fn: (view: DebateView) => void): () => void {
  switcher = fn;
  return () => { if (switcher === fn) switcher = null; };
}

/** Frames to wait for a card to mount after a switch (a view switch renders the transcript in the next commit or two). */
const MAX_FRAMES = 30;

/** The Report's top (t/1768: a Terms row's Synthesis link): switches to the Report when another view is showing, then scrolls to it. */
export function goToReport(scroll: (el: HTMLElement) => void): void {
  const find = () => document.getElementById('synthesis-v2-top');
  if (!find() && switcher) switcher('report');
  let frames = 0;
  const tick = (): void => {
    const el = find();
    if (el) { afterViewTransition(() => scroll(el)); return; }
    if (++frames < MAX_FRAMES) window.requestAnimationFrame(tick);
    else warnFallback('viewSwitcher', 'ReportTopMissing', `gave up after ${MAX_FRAMES} frames: the Report top never appeared${switcher ? '' : ' (no workspace registered to switch the view)'}`);
  };
  window.requestAnimationFrame(tick);
}

/**
 * Runs `then` with the statement's element once it is on the page. When it is not (the Report is showing), switches to the Transcript first; with no
 * workspace to ask (or no card appearing) it gives up silently after a bounded wait.
 */
export function whenEntryMounted(entryId: string, then: (el: HTMLElement) => void): void {
  const find = () => document.getElementById(`debate-entry-${entryId}`);
  const present = find();
  if (!present && switcher) switcher('transcript');
  let frames = 0;
  const tick = (): void => {
    const el = find();
    if (el) { afterViewTransition(() => then(el)); return; }
    if (++frames < MAX_FRAMES) window.requestAnimationFrame(tick);
    else warnFallback('viewSwitcher', 'EntryCardMissing', `gave up after ${MAX_FRAMES} frames: no card for statement ${entryId}${switcher ? '' : ' (no workspace registered to switch the view)'}`);
  };
  window.requestAnimationFrame(tick);
}
