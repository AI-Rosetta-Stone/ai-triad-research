// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Polls /api/sync/status so the status bar can surface unsynced-change counts.
 *
 * Polls only while the tab is visible and the user is active (pollGate, t/4251), every 45 s.
 *
 * t/1982: an anonymous viewer cannot sync, so it never polls /api/sync/status: the poll callback returns at
 * once while the viewer is known anonymous (a successful /api/auth/me, pollGate.setViewerAnonymous). The one
 * read at page load still happens (the answer may not be in yet); a signed-in viewer behaves as before.
 *
 * When the server reports `enabled: false` (i.e. GIT_SYNC_ENABLED is off or the
 * data root is not a git working tree) polling stops after the first response —
 * there's nothing to show and no reason to keep hitting the server.
 */

import { useEffect, useState, useCallback, useRef } from 'react';
import { getSyncStatus, type SyncStatus } from '../utils/syncApi';
import { gatedInterval, isViewerAnonymous } from '../lib/pollGate';

/** t/4251: was 10 s. The status bar count tolerates 45 s, and a visible-again refresh is immediate. */
export const SYNC_POLL_MS = 45_000;

const DISABLED: SyncStatus = {
  enabled: false,
  unsynced_count: 0,
  session_branch: null,
  pr_number: null,
  pr_url: null,
  push_pending: false,
  github_configured: false,
  main_updated_available: false,
  rebase_in_progress: false,
};

/** `active` false (the desktop app, which has no server to sync with) never asks. */
export function useSyncStatus(active = true): { status: SyncStatus; refresh: () => Promise<void> } {
  const [status, setStatus] = useState<SyncStatus>(DISABLED);
  const mountedRef = useRef(true);

  const refresh = useCallback(async () => {
    const next = await getSyncStatus();
    if (mountedRef.current) setStatus(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (!active) return undefined;
    let stopPolling: (() => void) | null = null;

    void (async () => {
      const first = await getSyncStatus();
      if (!mountedRef.current) return;
      setStatus(first);
      if (!first.enabled) return; // don't start polling if the feature is off
      stopPolling = gatedInterval(() => { if (!isViewerAnonymous()) void refresh(); }, SYNC_POLL_MS);
    })();

    return () => {
      mountedRef.current = false;
      stopPolling?.();
    };
  }, [refresh, active]);

  return { status, refresh };
}
