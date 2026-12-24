// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812: what the workspace needs for How (details): the list for this debate, the item shown (an unknown ?how= is the theory page, written back with a
// replace), and the opener. The web build lists only the groups the PI made public (D-111). The Diagnostics registry is imported when the How view opens
// (PI: load on demand), so until then the debate page carries none of it.

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DebateSession } from '@lib/debate/types';
import { isElectronMode } from '@bridge';
import { howEntries, resolveHow, THEORY_ID } from './howModel';
import type { HowOutlineModel } from './HowOutline';
import type { HowRequest } from './useDebateView';
import { entryLabel } from '../debate-diagnostics/entryDetail';
import { warnFallback } from './fallbackWarn';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useTopic } from '../../topic/TopicProvider';

type Registry = typeof import('../debate-diagnostics/diagnosticsRegistry');

/** t/1850: the route's entry actions (a push to open or return, a replace to drop an entry that cannot be shown). */
export interface EntryApi { normaliseEntry: () => void }

/** The registry module, imported once the How view is first shown; null until then. A failed import is `failed` (the view falls back to the theory page) and `retry` tries again. */
function useRegistry(wanted: boolean): { registry: Registry | null; failed: boolean; retry: () => void } {
  const [registry, setRegistry] = useState<Registry | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted || registry) return;
    let live = true;
    setFailed(false);
    import('../debate-diagnostics/diagnosticsRegistry')
      .then(m => { if (live) setRegistry(m); })
      .catch((err: unknown) => {
        warnFallback('useHowModel', 'RegistryLoadFailed', `the Diagnostics list could not be loaded; How (details) shows only the theory page: ${String(err)}`);
        getGlobalRecorder()?.record({ type: 'system.error', component: 'useHowModel', level: 'error', message: 'Diagnostics registry import failed', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
        if (live) setFailed(true);
      });
    return () => { live = false; };
  }, [wanted, registry, attempt]);
  return { registry, failed, retry: () => setAttempt(a => a + 1) };
}

export function useHowModel(
  debate: DebateSession | null, view: string, how: HowRequest,
  setHow: (item: string, at?: string) => void, normaliseHow: (item: string) => void, entryApi?: EntryApi,
): { model: HowOutlineModel | null; item: string; at: string | null; open: (item: string, at?: string) => void; ready: boolean; registryFailed: boolean; retryRegistry: () => void;
  entryId: string | null; tab: string | null; hosted: boolean } {
  const hosted = !isElectronMode();
  const topic = useTopic();
  const { registry, failed: registryFailed, retry: retryRegistry } = useRegistry(view === 'how');
  const entries = useMemo(() => (debate && registry ? howEntries(registry.visibleDiagnosticsSections(debate, { hosted, topic })) : howEntries([])), [debate, registry, hosted, topic]);
  const item = resolveHow(how.item, entries);
  // Until the list is loaded a deep link to a Diagnostics item must neither be shown nor rewritten.
  // A failed import is not 'loading forever': the theory page is shown, with an error line and Retry.
  const ready = registry !== null || registryFailed || (how.item ?? THEORY_ID) === THEORY_ID;
  // A ?how= that names nothing the list has (a hidden or hosted-only item, a typo) shows the theory page; the entry is rewritten with a replace, no Back step.
  useEffect(() => {
    if (view === 'how' && registry && how.item && how.item !== item) normaliseHow(THEORY_ID);
  }, [view, registry, how.item, item, normaliseHow]);
  const open = useCallback((id: string, at?: string) => setHow(id, at), [setHow]);
  // t/1850: an entry opens only on the Transcript item and only when the debate has it; anything else is dropped with a replace once the list is ready.
  const entryId = ready && item === 'transcript' && how.entry && debate?.transcript.some(e => e.id === how.entry) ? how.entry : null;
  useEffect(() => {
    // Gated on the registry like normaliseHow: after a failed load the list is unknown, so an entry cannot be judged and ?entry= must survive (Retry then resolves it).
    if (view === 'how' && registry && ready && how.entry && !entryId) entryApi?.normaliseEntry();
  }, [view, registry, ready, how.entry, entryId, entryApi]);
  const label = entryId && debate ? entryLabel(debate, entryId) : null;
  const model = useMemo(() => (debate ? { entries, current: item, onOpen: (id: string) => open(id), entryLabel: label } : null), [debate, entries, item, open, label]);
  return { model, item, at: item === THEORY_ID ? how.at : null, open, ready, registryFailed, retryRegistry, entryId, tab: entryId ? how.tab ?? null : null, hosted };
}
