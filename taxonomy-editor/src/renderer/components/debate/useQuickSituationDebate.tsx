// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3721: the one-click debate on a situation. Visitors, and free-key users whose debates are Quick take only, get a
// Quick take (the server refuses any other kind), and a start that fails says why instead of doing nothing.

import { useCallback, useState, type ReactNode } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { api } from '@bridge';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useTierInfo } from '../../hooks/useTierInfo';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { useAnonDebatesOff } from '../../hooks/useAnonDebatesOff';
import { anonRefusalOf, type AnonRefusal } from '../../bridge/anonLimit';
import { useFreeKey, OwnKeyLine } from './freeKeyDebate';
import { AnonStartRefusal } from './NewDebateAnon';
import { PRESET_DEFAULTS } from './NewDebateDialog';
import { phaseBoundsForPacing } from './SituationDebatePanel';
import { subscribeToSituationDebateStart } from './waitForSituationDebateStart';
import './useQuickSituationDebate.css';

type Failure = { nodeId: string } & ({ refusal: AnonRefusal } | { line: string });

/** Open the debate's window and go to the Debates tab. */
function openDebate(id: string): void {
  void api.openDebateWindow(id).catch((openErr: Error) => {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'situations-tab', level: 'warn', debate_id: id, message: 'Failed to open debate popout window after situation debate launch', error: { name: openErr.name ?? 'Error', message: String(openErr), stack: openErr.stack } });
  });
  useTaxonomyStore.getState().setActiveTab('debate');
}

export function useQuickSituationDebate(nodeId: string | null): { start: () => void; notice: ReactNode } {
  const createSituationDebate = useDebateStore(s => s.createSituationDebate);
  const { tier, refresh } = useTierInfo();
  const { blocked, quickOnly } = useFreeKey(tier, useAuthStatus()?.anonymous === true, refresh);
  const debatesOff = useAnonDebatesOff();
  const [launching, setLaunching] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const start = useCallback(() => {
    if (!nodeId || launching) return;
    setFailure(null);
    // Known refusals stop here: the topic is written by an AI call before the server sees the debate.
    if (debatesOff) return setFailure({ nodeId, refusal: { kind: 'debates_disabled' } });
    if (blocked) return setFailure({ nodeId, line: blocked });
    setLaunching(true);

    // t/3752: go to the debate as soon as its record exists, not after the whole opening round.
    const unsubscribe = subscribeToSituationDebateStart(nodeId, (id) => {
      unsubscribe();
      openDebate(id);
      setLaunching(false);
    });
    const quickTake = { protocolId: PRESET_DEFAULTS.quick.protocolId, pacing: 'tight', useAdaptiveStaging: true, phaseBoundsOverride: phaseBoundsForPacing('tight') };

    createSituationDebate(nodeId, quickOnly ? quickTake : undefined)
      .catch((err: unknown) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'situations-tab', level: 'error', message: 'Failed to create situation debate', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
        const refusal = anonRefusalOf(err);
        setFailure(refusal ? { nodeId, refusal } : { nodeId, line: err instanceof Error ? err.message : 'Failed to start debate. Please try again.' });
        setLaunching(false);
      })
      .finally(() => {
        unsubscribe();
      });
  }, [nodeId, launching, debatesOff, blocked, quickOnly, createSituationDebate]);

  // A failure belongs to the situation it happened on.
  const shown = failure && failure.nodeId === nodeId ? failure : null;
  const notice = shown && (
    <div className="sit-quick-debate-notice">
      {'refusal' in shown
        ? <AnonStartRefusal refusal={shown.refusal} />
        : <p className="ndd-start-error" role="alert"><OwnKeyLine line={shown.line} /></p>}
    </div>
  );

  return { start, notice };
}
