// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1323: the reason shown when diagnostics are missing, or null when nothing is to be said.
 *  `scope` 'entry' = the entry pane header (any reason); 'overview' = one line on the overview, only when the whole
 *  debate has none. Reads the auth answer once, and records a fallback WARN once per debate and reason (not per turn). */

import { useEffect } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useAuthStatus } from '../../../hooks/useAuthStatus';
import { noDiagnosticsReason, noDiagnosticsOverviewReason, type NoDiagnosticsReason } from './noDiagnosticsReason';

type DebateLike = { id?: string; diagnostics?: { entries?: Record<string, unknown> } };

export function useNoDiagnosticsReason(debate: DebateLike, show: boolean, scope: 'entry' | 'overview' = 'entry'): NoDiagnosticsReason | null {
  const auth = useAuthStatus();
  const anonymous = auth?.anonymous === true;
  let reason: NoDiagnosticsReason | null = null;
  if (show) reason = scope === 'overview' ? noDiagnosticsOverviewReason(debate, anonymous) : noDiagnosticsReason(debate, anonymous);
  // Hosted app, no diagnostics object, auth not answered yet: the reason could still turn out to be 'anonymous', so say
  // nothing rather than flash a sentence that may be wrong. (Desktop never asks, so it never waits.)
  if (reason?.kind === 'missing-entry' && !debate.diagnostics && auth === null && import.meta.env.VITE_TARGET === 'web') reason = null;
  const kind = reason?.kind;
  useEffect(() => {
    if (!kind) return;
    getGlobalRecorder()?.record({
      type: 'system.error', component: scope === 'overview' ? 'OverviewNoDiagnosticsNote' : 'EntryHeader', level: 'warn',
      message: `Diagnostics unavailable; showing reason '${kind}' (debate ${debate.id})`,
      error: { name: 'DiagnosticsUnavailable', message: kind, stack: '' },
    });
  }, [debate.id, kind, scope]);
  return reason;
}
