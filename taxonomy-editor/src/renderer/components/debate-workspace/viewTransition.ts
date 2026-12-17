// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2522 (Design t/2522): the debate's main content slides 24px and crossfades when the person switches between the top-level views (Report, Brief,
// Transcript, Terms, How), toward the view's side in DEBATE_VIEWS order. The View Transitions API does the work; where it is missing, or the person asks
// for reduced motion, or a transition is already running, the swap is instant. Only a user-initiated switch goes through here: a first render, a restore
// (Back, Forward, a pasted URL) and an outline or scroll-spy jump inside a view call `setView` directly and never animate.

import { flushSync } from 'react-dom';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { DEBATE_VIEWS, type DebateView } from './debateViews';

interface ViewTransitionLike { finished: Promise<unknown> }
type StartViewTransition = (update: () => void) => ViewTransitionLike;

let running = false;

/** +1 when `to` sits after `from` in the view order (the new content comes in from the right), -1 when before. */
export function viewDirection(from: DebateView, to: DebateView): 1 | -1 {
  return DEBATE_VIEWS.indexOf(to) >= DEBATE_VIEWS.indexOf(from) ? 1 : -1;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Run `apply` (the state change and the scroll to the top) inside a view transition when one can run; otherwise run it now.
 * `apply` is flushed synchronously inside the transition so the browser snapshots the new view right after it.
 */
export function runViewTransition(from: DebateView, to: DebateView, apply: () => void): void {
  const start = typeof document !== 'undefined' ? (document as unknown as { startViewTransition?: StartViewTransition }).startViewTransition : undefined;
  if (from === to || !start || running || prefersReducedMotion()) { apply(); return; }
  const root = document.documentElement;
  root.setAttribute('data-debate-vt', '');
  root.style.setProperty('--debate-vt-dir', String(viewDirection(from, to)));
  running = true;
  const done = () => { running = false; root.removeAttribute('data-debate-vt'); root.style.removeProperty('--debate-vt-dir'); };
  try {
    const t = start.call(document, () => { flushSync(apply); });
    void t.finished.then(done, done);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-view-transition', level: 'error', message: 'View transition failed; switching the view without it', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    done();
    apply();
  }
}
