// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4387: an open tab used to keep running the previous build after a deploy. The service worker only
// re-checked for a new sw.js on navigation, which a long-lived single-page tab never does. Now:
//   - check for an update hourly (only while polling is allowed: visible and not idle, t/4251) and
//     whenever the tab becomes visible again (throttled);
//   - a new version waits (registerType 'prompt', vite.config.ts) until the user reloads from here;
//   - Reload is held back while there are unsaved taxonomy edits, so a reload never discards work.

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { HOME_UPDATE_SLOT_ID } from '../home/homeSlots';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { gatedInterval, isPollAllowed, isViewerAnonymous, onPollAllowedChange } from '../../lib/pollGate';
import { restoreScrollAfterReload, saveScrollForReload } from '../../lib/reloadScroll';
import './UpdatePrompt.css';

export const UPDATE_CHECK_MS = 60 * 60_000;
/** A returning tab re-checks at most this often (visibility can flap quickly). */
export const VISIBLE_RECHECK_MIN_MS = 60_000;

const recordSw = (message: string, level: 'info' | 'warn' = 'info', data?: Record<string, unknown>) =>
  getGlobalRecorder()?.record({ type: 'state.change', component: 'service-worker', level, message, data });

const isInvalidState = (err: unknown) => err instanceof Error && err.name === 'InvalidStateError';

/**
 * Start the update checks for a registration. Returns a stop function.
 *
 * t/4767: `update()` rejects with InvalidStateError (script 'Unknown') once the registration has no worker —
 * unregistered from another tab (the login page's SW_HEAL_SCRIPT clears every registration) or a first install
 * that never finished. That error never clears on its own, so the tab kept serving its old bundle; re-register
 * `swUrl` (idempotent) and check the fresh registration from then on.
 */
export function startUpdateChecks(registration: ServiceWorkerRegistration, swUrl?: string): () => void {
  let current = registration;
  let lastCheck = 0;
  let reregistering = false;
  const reregister = (err: unknown) => {
    if (reregistering || !swUrl || !('serviceWorker' in navigator)) {
      recordSw('service worker update check failed', 'warn', { error: String(err) });
      return;
    }
    reregistering = true;
    recordSw('service worker registration has no worker; re-registering it', 'warn', { error: String(err), swUrl });
    navigator.serviceWorker.register(swUrl, { scope: current.scope })
      .then((fresh) => { current = fresh; recordSw('service worker re-registered', 'info', { scope: fresh.scope }); })
      .catch((regErr: unknown) => recordSw('service worker re-register failed; retrying at the next check', 'warn', { error: String(regErr) }))
      .finally(() => { reregistering = false; });
  };
  const check = () => {
    lastCheck = Date.now();
    current.update().catch((err: unknown) => {
      if (isInvalidState(err)) { reregister(err); return; }
      // Offline or a transient network error: the next check retries. Recorded, not shown to the user.
      recordSw('service worker update check failed', 'warn', { error: String(err) });
    });
  };
  const stopInterval = gatedInterval(check, UPDATE_CHECK_MS);
  const onVisible = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck >= VISIBLE_RECHECK_MIN_MS) check();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => { stopInterval(); document.removeEventListener('visibilitychange', onVisible); };
}

/** t/1491 (t/1487): on Home the prompt is a compact 'New version · Reload' chip in the status strip (it portals into the strip's slot element, which exists only while Home is mounted), not the floating toast. */
export function UpdatePrompt() {
  const stopChecks = useRef<(() => void) | null>(null);
  const { needRefresh: [needRefresh], updateServiceWorker } = useRegisterSW({
    onRegisteredSW(swUrl, registration) {
      if (!registration || stopChecks.current) return;
      stopChecks.current = startUpdateChecks(registration, swUrl);
    },
  });
  const hasUnsavedEdits = useTaxonomyStore(s => s.dirty.size > 0);

  useEffect(() => () => { stopChecks.current?.(); stopChecks.current = null; }, []);
  // t/1994: once per page load, only when a silent reload saved a position for this page. The restore runs to completion on its own timer, so
  // it is not stopped on unmount (React StrictMode mounts, unmounts and mounts again in dev).
  useEffect(() => { restoreScrollAfterReload(); }, []);
  // t/1988 (TL ruling): an ANONYMOUS viewer (known only from a successful /api/auth/me) cannot have unsaved edits, so once a new
  // service worker is waiting and the tab is hidden or has been idle for the poll-gate idle window, activate it and reload silently.
  // That is what gets old bundles, and their older pollers, off the server. A signed-in viewer keeps the prompt (t/4387).
  // For an anonymous viewer the poll gate is always on (t/1982), so "not allowed to poll" means hidden or idle.
  useEffect(() => {
    if (!needRefresh) return;
    let done = false;
    const updateSilently = () => {
      if (done || !isViewerAnonymous() || hasUnsavedEdits || isPollAllowed()) return;
      done = true;
      recordSw('anonymous tab is hidden or idle; updating to the new app version silently', 'info');
      saveScrollForReload(); // t/1994: the reader keeps their place; restored once after the load
      void updateServiceWorker(true);
    };
    updateSilently();
    return onPollAllowedChange((allowed) => { if (!allowed) updateSilently(); });
  }, [needRefresh, hasUnsavedEdits, updateServiceWorker]);

  useEffect(() => {
    if (needRefresh) recordSw('new app version waiting; showing the reload prompt', 'info', { unsaved_edits: hasUnsavedEdits });
    // Record once per new version, not on every dirty-state change.
  }, [needRefresh]);

  if (!needRefresh) return null;
  const slot = document.getElementById(HOME_UPDATE_SLOT_ID);
  if (slot) {
    return createPortal(
      <span className="pwa-update-chip" role="status">
        <span>New version</span>
        <button
          type="button"
          className="pwa-update-chip-btn"
          disabled={hasUnsavedEdits}
          title={hasUnsavedEdits ? 'You have unsaved changes. Save them before reloading.' : undefined}
          onClick={() => { recordSw('user reloading into the new app version'); void updateServiceWorker(true); }}
        >
          Reload
        </button>
      </span>,
      slot,
    );
  }
  return (
    <div className="pwa-update-toast" role="status">
      <span>A new version is available.</span>
      {hasUnsavedEdits && <span className="pwa-update-hint">Save your changes first, then reload.</span>}
      <button
        className="btn btn-sm"
        disabled={hasUnsavedEdits}
        title={hasUnsavedEdits ? 'You have unsaved changes. Save them before reloading.' : undefined}
        onClick={() => { recordSw('user reloading into the new app version'); void updateServiceWorker(true); }}
      >
        Reload
      </button>
    </div>
  );
}
