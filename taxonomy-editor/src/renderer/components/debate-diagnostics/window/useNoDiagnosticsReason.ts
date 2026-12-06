// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1323: the reason shown in the entry header when an entry has no diagnostics, or null when nothing is to be said.
 *  Reads the auth answer once, and records a fallback WARN once per debate and reason (not per turn). */

import { useEffect } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useAuthStatus } from '../../../hooks/useAuthStatus';
import { noDiagnosticsReason, type NoDiagnosticsReason } from './noDiagnosticsReason';

export function useNoDiagnosticsReason(debate: { id?: string; diagnostics?: unknown }, show: boolean): NoDiagnosticsReason | null {
  const auth = useAuthStatus();
  const reason = show ? noDiagnosticsReason(debate, auth?.anonymous === true) : null;
  const kind = reason?.kind;
  useEffect(() => {
    if (!kind) return;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'EntryHeader', level: 'warn',
      message: `Diagnostics unavailable for entry; showing reason '${kind}' (debate ${debate.id})`,
      error: { name: 'DiagnosticsUnavailable', message: kind, stack: '' },
    });
  }, [debate.id, kind]);
  return reason;
}
