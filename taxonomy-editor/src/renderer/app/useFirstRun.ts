// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1581: the data-availability bootstrap, the preferences hydrate and the web copy-status poll, moved out of MainApp unchanged
// (same effects, same order, same dependency lists).

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { initAIModels, useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { useTopic } from '../topic/TopicProvider';
import type { TopicContext } from '@lib/topic/browser';
import { useFeatureFlagStore } from '../hooks/useFeatureFlags';
import { usePreferencesStore } from '../store/preferencesStore';
import { bindToolMemoryOwner } from '../navigation/toolMemory';
import { skipForAnonymous } from '../utils/anonRouteGate';
import { bootstrapAfterModelsLoaded } from './bootstrapAfterModelsLoaded';
import { errorPayload } from './appHelpers';

export interface CopyStatus { state: string; dir?: string; copied?: number; total?: number }

/** Loads the AI model registry, then the taxonomy. */
function startTaxonomyLoad(topic: TopicContext): void {
  void initAIModels().then(() => bootstrapAfterModelsLoaded(topic, () => useTaxonomyStore.getState().loadAll()));
}

/** t/678: /api/data/root is denied to anonymous visitors; the path is only shown to signed-in users. */
function readDataRoot(): Promise<string> {
  return skipForAnonymous('/api/data/root', 'app').then(skip => (skip ? '' : api.getDataRoot())).catch((err) => {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'app', level: 'warn', message: 'getDataRoot failed (expected for non-admin users)', error: errorPayload(err) });
    return '';
  });
}

/** One poll of the web copy: the status, and (when the copy has finished and the data is there) the end of the first-run state. */
function pollCopyOnce(topic: TopicContext, isCancelled: () => boolean, setCopyStatus: (s: CopyStatus | null) => void, setShowFirstRun: (v: boolean) => void): void {
  void api.getCopyStatus().then(status => {
    if (isCancelled()) return;
    setCopyStatus(status);
    if (status.state !== 'complete') return;
    // Copy finished — re-check data availability
    void api.isDataAvailable().then(available => {
      if (isCancelled() || !available) return; // still not available after copy complete: DeploymentErrorScreen will show
      setShowFirstRun(false);
      setCopyStatus(null);
      startTaxonomyLoad(topic);
    });
  });
}

export interface FirstRun {
  showFirstRun: boolean;
  dataRoot: string;
  copyStatus: CopyStatus | null;
  handleFirstRunComplete: () => void;
  handleFirstRunSkip: () => void;
}

export function useFirstRun(loadAll: () => Promise<void> | void): FirstRun {
  const topic = useTopic();
  const [showFirstRun, setShowFirstRun] = useState(false);
  const [dataRoot, setDataRoot] = useState('');
  const [copyStatus, setCopyStatus] = useState<CopyStatus | null>(null);

  useEffect(() => {
    // Check if data is available before loading
    void Promise.all([
      api.isDataAvailable(),
      readDataRoot(),
      useFeatureFlagStore.getState().refresh(),
    ]).then(([available, root]) => {
      if (root) bindToolMemoryOwner('root', root); // t/1936: another data root starts the tool memory empty
      setDataRoot(root);
      if (!available) setShowFirstRun(true);
      else startTaxonomyLoad(topic);
    });
  }, []);

  // t/4863: hydrate() was never called in production, so saved preferences (the rail's
  // Simple/Advanced, node-detail's What/Why/How tab group) always reset to their defaults on
  // every launch — only the write side (set-preferences) ever ran. Independent of the
  // data-availability bootstrap above: preferences aren't data-root dependent. The store's own
  // startup race guard (nodeDetailTabGroupTouched, t/4574#11) already covers a choice made
  // before this resolves.
  useEffect(() => {
    void usePreferencesStore.getState().hydrate();
  }, []);

  // Poll copy status while showFirstRun is true in web mode
  useEffect(() => {
    const isWeb = import.meta.env.VITE_TARGET === 'web';
    if (!showFirstRun || !isWeb || !dataRoot) return;

    let cancelled = false;
    const poll = () => pollCopyOnce(topic, () => cancelled, setCopyStatus, setShowFirstRun);
    poll();
    const interval = setInterval(poll, 2000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [showFirstRun, dataRoot]);

  const finishFirstRun = () => {
    setShowFirstRun(false);
    void initAIModels().then(() => bootstrapAfterModelsLoaded(topic, loadAll));
  };

  return { showFirstRun, dataRoot, copyStatus, handleFirstRunComplete: finishFirstRun, handleFirstRunSkip: finishFirstRun };
}
