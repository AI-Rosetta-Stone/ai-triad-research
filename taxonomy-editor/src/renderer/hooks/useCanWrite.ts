// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1172: whether this reader may edit the taxonomy. The server decides (it answers /api/auth/me with
// capabilities.write, false for an anonymous reader or a read-only principal, and refuses the writes with a 403
// anyway), so this only hides controls that could not work. The desktop app is always a local editor.
// Until the answer arrives on the web, controls stay hidden: an anonymous reader never sees an Edit button flash.
// If the lookup fails, controls are shown again (the server still refuses the write) and a WARN says so.

import { useEffect, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { bridgeGet } from '../bridge/web-bridge';

interface AuthMe { capabilities?: { write?: boolean } }

let resolved: boolean | null = null;
let inflight: Promise<boolean> | null = null;

function loadCanWrite(): Promise<boolean> {
  inflight ??= bridgeGet<AuthMe>('/api/auth/me')
    .then((me) => {
      // An older server has no capabilities block: keep the previous behaviour (show) rather than hiding for everyone.
      resolved = typeof me.capabilities?.write === 'boolean' ? me.capabilities.write : true;
      return resolved;
    })
    .catch((err: unknown) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'useCanWrite', level: 'warn',
        message: 'Could not read write capability from /api/auth/me; showing editing controls (WARN: fallback, the server still refuses a write)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      resolved = true;
      return true;
    });
  return inflight;
}

/** The effective read-only flag for a detail view: a caller's own `readOnly`, or a reader who cannot write. */
export function useReadOnlyUnlessCanWrite(readOnly?: boolean): boolean {
  const canWrite = useCanWrite();
  return !!readOnly || !canWrite;
}

/** Test seam: forget the cached answer. */
export function resetCanWriteForTests(): void {
  resolved = null;
  inflight = null;
}

export function useCanWrite(): boolean {
  const isWeb = import.meta.env.VITE_TARGET === 'web';
  const [canWrite, setCanWrite] = useState<boolean>(() => (isWeb ? (resolved ?? false) : true));
  useEffect(() => {
    if (!isWeb) return;
    let cancelled = false;
    void loadCanWrite().then((v) => { if (!cancelled) setCanWrite(v); });
    return () => { cancelled = true; };
  }, [isWeb]);
  return canWrite;
}
