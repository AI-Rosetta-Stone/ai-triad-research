// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2522 (Design t/2522), t/2582: the debate's main content flips (the statement panel's card-flip-h, 350 ms) when the person switches between the top-level views (Report, Brief,
// Transcript, Terms, How), toward the view's side in DEBATE_VIEWS order. The View Transitions API does the work; where it is missing, or the person asks
// for reduced motion, or a transition is already running, the swap is instant. Only a user-initiated switch goes through here: a first render, a restore
// (Back, Forward, a pasted URL) and an outline or scroll-spy jump inside a view call `setView` directly and never animate.

import { flushSync } from 'react-dom';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { DEBATE_VIEWS, type DebateView } from './debateViews';

interface ViewTransitionLike { finished: Promise<unknown>; ready?: Promise<unknown>; updateCallbackDone?: Promise<unknown>; skipTransition?: () => void }
type StartViewTransition = (update: () => void) => ViewTransitionLike;

let running = false;
/** The transition now running, so a second switch can end it. */
let current: ViewTransitionLike | null = null;
/** Counts every switch. A transition's callback runs after the browser has captured the old view, so it can run after a LATER switch has already applied;
 *  it applies only if no later switch happened (t/2522, TL review of #7837: otherwise it put the older view back). */
let generation = 0;

/** +1 when `to` sits after `from` in the view order (the new content comes in from the right), -1 when before. */
export function viewDirection(from: DebateView, to: DebateView): 1 | -1 {
  return DEBATE_VIEWS.indexOf(to) >= DEBATE_VIEWS.indexOf(from) ? 1 : -1;
}

/** t/2606: a hidden document (a minimised or backgrounded window) aborts a view transition with an InvalidStateError, so the switch is made without one. */
function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

/** The rejections a skip (a second switch during this one) or an abort (the document was hidden) produce: expected, not errors (t/2606). */
function isExpectedAbort(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'InvalidStateError';
}

/** A skip or an abort rejects `ready` and `updateCallbackDone`; nothing else handles them, so those are silent (t/2606). Any other rejection of `updateCallbackDone` means the view update itself
 *  failed (t/2608): a WARN naming the error is recorded, and the view is not left half-switched silently. */
function expectAbort(t: ViewTransitionLike): void {
  void t.ready?.catch(() => { /* aborted or skipped: silent by design */ });
  void t.updateCallbackDone?.catch((err: unknown) => {
    if (isExpectedAbort(err)) return; // the same abort rejects this one too: silent by design
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-view-transition', level: 'warn', message: 'The view update inside a view transition failed', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
  });
}

/** Whether a transition may run now: motion is allowed and the document is showing. */
function canAnimate(): boolean {
  return !prefersReducedMotion() && !documentHidden();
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
  const mine = ++generation;
  if (from === to || !start || running || !canAnimate()) {
    apply();
    if (running) current?.skipTransition?.(); // a switch during a running transition ends it; its own callback is stale and will not apply
    return;
  }
  const root = document.documentElement;
  root.setAttribute('data-debate-vt', '');
  root.style.setProperty('--debate-vt-dir', String(viewDirection(from, to)));
  running = true;
  const done = () => { if (current && mine === generation) current = null; running = false; root.removeAttribute('data-debate-vt'); root.style.removeProperty('--debate-vt-dir'); };
  try {
    const t = start.call(document, () => { if (mine === generation) flushSync(apply); });
    current = t;
    void t.finished.then(done, done);
    expectAbort(t);
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-view-transition', level: 'warn', message: 'View transition failed; switching the view without it', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    done();
    apply();
  }
}

/** t/2609: runs `fn` once the view transition now running (if any) has finished, so a link that switched the view lands on its item after the flip, not during it. With none running, now. */
export function afterViewTransition(fn: () => void): void {
  const t = running ? current : null;
  if (!t) { fn(); return; }
  void t.finished.then(fn, fn);
}
