// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4251 (PI cost request): the ONE gate every renderer poller goes through. A poller runs only
// while the tab is visible and the user has been active within the idle window. Background tabs
// and idle sessions then make no requests, so the hosted Container App can scale to zero.
//
//   shouldPoll           the pure predicate (visible && recently active)
//   isPollAllowed        the predicate against the live page
//   onPollAllowedChange  notifies when the answer flips (visibility, first input after idle, idle deadline)
//   gatedInterval        a setInterval that exists only while allowed, and fires once when allowed again
//
// Pollers with their own scheduling (healthProbe's backoff chain) use isPollAllowed and
// onPollAllowedChange directly; fixed-interval pollers use gatedInterval. No poller re-implements
// the visibility or idle logic.

import { getClientConfig, onClientConfigRefresh } from './clientConfig';

/** Polling stops after this long with no user input (t/4251: about 10 minutes). */
export const POLL_IDLE_MS = 10 * 60_000;

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;
/** Input events closer together than this don't re-notify subscribers (pointermove is chatty). */
const INPUT_NOTIFY_MIN_GAP_MS = 1_000;

/** The pure predicate: poll only while visible and while the last input is within the idle window. */
export function shouldPoll(visible: boolean, msSinceInput: number, idleMs: number = POLL_IDLE_MS): boolean {
  return visible && msSinceInput < idleMs;
}

let lastInputAt = Date.now(); // a fresh page load counts as activity
let installed = false;
const subscribers = new Set<() => void>();

function notifyAll(): void { for (const evaluate of [...subscribers]) evaluate(); }

function onInput(): void {
  const now = Date.now();
  const gap = now - lastInputAt;
  lastInputAt = now;
  if (gap >= INPUT_NOTIFY_MIN_GAP_MS) notifyAll();
}

function install(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  installed = true;
  for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { passive: true, capture: true });
  document.addEventListener('visibilitychange', notifyAll);
  // t/1982: pollers subscribe while the config is still the default (gate off), so the served config arriving
  // must re-evaluate them; otherwise a tab opened in the background, or left alone after load, polls for ever.
  onClientConfigRefresh(notifyAll);
}

/** Only an explicitly hidden page stops polling; any other state (incl. legacy 'prerender') polls as before. */
function pageVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

// t/1982: an anonymous viewer has no overlay writes to lose, so the scale-to-zero risk that keeps the gate
// off for everyone else (t/4258) does not apply to them: the gate is always ON for a viewer the server has
// SAID is anonymous. Set only from a successful /api/auth/me (a failed load never marks anyone anonymous,
// so a signed-in user on a flaky load keeps polling).
let viewerAnonymous = false;

/** Marks the viewer anonymous (true) or not (false); pollers re-evaluate at once. Call it from a successful /api/auth/me only. */
export function setViewerAnonymous(anonymous: boolean): void {
  if (viewerAnonymous === anonymous) return;
  viewerAnonymous = anonymous;
  notifyAll();
}

/**
 * The one place a /api/auth/me answer reaches the gate. It acts only on an answer that carries a real boolean `anonymous`:
 * a failed load, a null body or a body without the field leaves the flag as it was, and never sets it to true.
 * A later signed-in answer (`anonymous: false`) clears it, so the silent service-worker update stops (t/1988).
 */
export function noteAuthMeAnswer(answer: { anonymous?: unknown } | null | undefined): void {
  if (answer && typeof answer.anonymous === 'boolean') setViewerAnonymous(answer.anonymous);
}

/** True once /api/auth/me has said the viewer is anonymous. */
export function isViewerAnonymous(): boolean { return viewerAnonymous; }

/**
 * Whether the gate is switched on: always for an anonymous viewer (t/1982), otherwise the client config
 * `pollGate.enabled`, read live; default OFF (t/4258). Off, every poller polls as it did before t/4251.
 */
export function pollGateEnabled(): boolean {
  return viewerAnonymous || getClientConfig().pollGate?.enabled === true;
}

/** The predicate against the live page. Always true while the gate is switched off. */
export function isPollAllowed(idleMs: number = POLL_IDLE_MS): boolean {
  install();
  if (!pollGateEnabled()) return true;
  return shouldPoll(pageVisible(), Date.now() - lastInputAt, idleMs);
}

/** t/2659: the page's own hidden/idle answer, ignoring whether the poll gate is switched on (a socket must close for a quiet tab for EVERY viewer, not only anonymous ones). */
export function isTabActive(idleMs: number = POLL_IDLE_MS): boolean {
  install();
  return shouldPoll(pageVisible(), Date.now() - lastInputAt, idleMs);
}

/**
 * Watches an answer and calls `listener(allowed)` whenever it changes: on a visibility change, on the first input after idling, and when the idle
 * deadline passes. `deadlineApplies` says whether an idle deadline timer is needed (see onPollAllowedChange).
 */
function watchAnswer(answer: (idleMs: number) => boolean, deadlineApplies: () => boolean, listener: (allowed: boolean) => void, idleMs: number): () => void {
  install();
  let allowed = answer(idleMs);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  // Re-check the answer, notify on a flip, and (while allowed) re-arm a timer for the idle deadline.
  // Only while the gate is switched on (t/4387 found this): switched off, `allowed` is always true, so
  // once the deadline had passed the delay below fell to 1 ms and re-armed forever, spinning a timer
  // in every idle tab. Switched off there's no deadline to wait for; a later switch-on takes effect at
  // the next input or visibility change.
  const evaluate = () => {
    const next = answer(idleMs);
    if (next !== allowed) { allowed = next; listener(next); }
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = allowed && deadlineApplies() ? setTimeout(evaluate, Math.max(idleMs - (Date.now() - lastInputAt), 0) + 1) : undefined;
  };

  subscribers.add(evaluate);
  evaluate(); // arms the first idle deadline; `allowed` already holds the current answer, so nothing fires
  return () => {
    subscribers.delete(evaluate);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
  };
}

/**
 * Calls `listener(allowed)` whenever the answer changes: on a visibility change, on the first input
 * after idling, and when the idle deadline passes. Returns an unsubscribe function.
 */
export function onPollAllowedChange(listener: (allowed: boolean) => void, idleMs: number = POLL_IDLE_MS): () => void {
  return watchAnswer(isPollAllowed, pollGateEnabled, listener, idleMs);
}

/** t/2659: the same watcher for {@link isTabActive}: it does not depend on the poll gate being switched on. */
export function onTabActiveChange(listener: (active: boolean) => void, idleMs: number = POLL_IDLE_MS): () => void {
  return watchAnswer(isTabActive, () => true, listener, idleMs);
}

/**
 * A `setInterval(fn, ms)` that exists only while polling is allowed. The timer is cleared, not
 * skipped, while hidden or idle; becoming allowed again calls `fn` once at once and restarts the
 * interval. Returns a stop function.
 */
export function gatedInterval(fn: () => void, ms: number, idleMs: number = POLL_IDLE_MS): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stopTimer = () => { if (timer !== undefined) { clearInterval(timer); timer = undefined; } };
  const startTimer = () => { stopTimer(); timer = setInterval(fn, ms); };

  const unsubscribe = onPollAllowedChange((allowed) => {
    if (allowed) { fn(); startTimer(); } else stopTimer();
  }, idleMs);
  if (isPollAllowed(idleMs)) startTimer();

  return () => { unsubscribe(); stopTimer(); };
}

/** Test seam: reset the module's activity clock and listeners. */
export function __resetPollGateForTests(now: number = Date.now()): void {
  lastInputAt = now;
  viewerAnonymous = false;
  subscribers.clear();
}
