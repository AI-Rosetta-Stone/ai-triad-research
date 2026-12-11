// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1986 (t/1982): the admin review-count poll behind the Toolbar badge. Moved out of Toolbar.tsx so it can be tested alone.
// It polls through the shared poll gate (visible and active only, t/4251), only for an admin (flag) that is not anonymous,
// and stops for good on the first 401 or 403: the server has said no, and asking every 5 minutes all night changes nothing.

import { useState, useEffect } from 'react';
import { api, isElectronMode } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { skipForAnonymous } from '../../utils/anonRouteGate';
import { useFlag } from '../../hooks/useFeatureFlags';
import { gatedInterval } from '../../lib/pollGate';
import { isAuthRefusalError } from '../../bridge/sourceAccess';

export const ADMIN_REVIEW_POLL_MS = 300_000;

export function useAdminReviewCount(): number {
  const adminFeatures = useFlag('permission-admin-features');
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!isElectronMode() && !adminFeatures) return;
    let cancelled = false;
    let refused = false;
    let configState: boolean | null = null;
    let stopGate: () => void = () => undefined;
    const doPoll = () => {
      if (refused) return;
      // t/678: denied to anonymous visitors (the admin flag alone didn't keep them out, t/678#10).
      skipForAnonymous('/api/admin/review/stats', 'Toolbar')
        .then(skip => (skip || cancelled || refused ? null : api.adminReviewStats()))
        .then(s => { if (!cancelled && s) setCount(s.total ?? 0); })
        .catch((err) => {
          if (isAuthRefusalError(err)) {
            refused = true; // one event, then no more polls
            stopGate();
            getGlobalRecorder()?.record({ type: 'system.error', component: 'Toolbar', level: 'info', message: 'Admin review stats refused (401/403); polling stopped (t/1986)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
            return;
          }
          getGlobalRecorder()?.record({ type: 'system.error', component: 'Toolbar', level: 'warn', message: 'Admin review stats poll failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        });
    };
    const poll = () => {
      if (isElectronMode()) {
        if (configState === false) return;
        if (configState === null) {
          api.adminReviewConfigured().then(configured => {
            configState = configured;
            if (configured) doPoll();
          }).catch(() => {});
          return;
        }
      }
      doPoll();
    };
    poll();
    stopGate = gatedInterval(poll, ADMIN_REVIEW_POLL_MS);
    return () => { cancelled = true; stopGate(); };
  }, [adminFeatures]);
  return count;
}
