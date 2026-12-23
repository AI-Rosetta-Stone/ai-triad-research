// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/3054: a published community debate's diagnostics are fetched when a diagnostics view of it is opened, not with the item. */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { DebateSession } from '../../../types/debate';
import { isPublishedCommunityCopy } from '../../../hooks/useDebateStore/shared/compressionTrigger';
import { mergePublishedDiagnostics } from './publishedDiagnostics';

type Result = Awaited<ReturnType<typeof api.loadCommunityDebateDiagnostics>>;
export type CommunityDiagnosticsState = 'idle' | 'loading' | 'error';

/** One slot: a file can be 25 MB, and the How view mounts one host per opened entry. A failed load is forgotten. */
let cached: { id: string; result: Promise<Result> } | null = null;

function load(id: string): Promise<Result> {
  if (cached?.id !== id) {
    const slot = { id, result: api.loadCommunityDebateDiagnostics(id) };
    slot.result.catch(() => { /* telemetry — silent by design */ if (cached === slot) cached = null; });
    cached = slot;
  }
  return cached.result;
}

/** Tests only. */
export function resetCommunityDiagnosticsCache(): void { cached = null; }

function needsLoad(debate: DebateSession | null): boolean {
  if (!debate || !isPublishedCommunityCopy(debate)) return false;
  if ((debate as { diagnostics_status?: unknown }).diagnostics_status !== 'published') return false;
  return Object.keys(debate.diagnostics?.entries ?? {}).length === 0;
}

export function useCommunityDiagnostics<T extends DebateSession | null>(debate: T): { debate: T; state: CommunityDiagnosticsState; retry: () => void } {
  const id = needsLoad(debate) ? debate!.id : null;
  const [loaded, setLoaded] = useState<{ id: string; result?: Result } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    load(id).then(
      result => { if (!cancelled) setLoaded({ id, result }); },
      (err: unknown) => {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'community-diagnostics', level: 'error', message: `Failed to load published diagnostics (debate ${id})`,
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        if (!cancelled) setLoaded({ id });
      },
    );
    return () => { cancelled = true; };
  }, [id, attempt]);

  const current = id && loaded?.id === id ? loaded : null;
  const result = current?.result;
  const merged = useMemo(() => {
    if (!debate || !result) return debate;
    // The item said 'published' but the file is gone (removed since): say so, as for any debate that published none.
    return (result.published ? mergePublishedDiagnostics(debate, result.file) : { ...debate, diagnostics_status: 'not_published' }) as T;
  }, [debate, result]);
  const retry = useCallback(() => { setLoaded(null); setAttempt(a => a + 1); }, []);
  const state: CommunityDiagnosticsState = !id || result ? 'idle' : current ? 'error' : 'loading';
  return { debate: merged, state, retry };
}
