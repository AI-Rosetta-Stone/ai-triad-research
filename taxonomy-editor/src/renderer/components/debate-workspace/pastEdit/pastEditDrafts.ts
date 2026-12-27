// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: what the person has typed or ticked and not yet accepted, per run. Kept outside the screen and in local storage, so closing
// the screen, changing tab or quitting the app loses none of it.

import { create } from 'zustand';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { topicKey } from '../../../topic/rememberedState';
import type { Draft } from './types';

const KEY = 'past-edit-drafts';
type ByRun = Record<string, Record<string, Draft>>;

function read(): ByRun {
  try {
    return JSON.parse(window.localStorage.getItem(topicKey(KEY)) ?? '{}') as ByRun;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'pastEditDrafts', level: 'warn', message: 'WARN: the saved past-edit drafts could not be read; starting with none', error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
    return {};
  }
}

/** `null` until first use: the key is the open topic's, which is not yet bound when this module loads. */
export const usePastEditDrafts = create<{ runs: ByRun | null }>(() => ({ runs: null }));

export function loadDrafts(): ByRun {
  const { runs } = usePastEditDrafts.getState();
  if (runs) return runs;
  const stored = read();
  usePastEditDrafts.setState({ runs: stored });
  return stored;
}

/** `null` forgets the idea's draft: it has been accepted. */
export function setDraft(runId: string, nodeId: string, draft: Draft | null): void {
  const runs = loadDrafts();
  const run = { ...runs[runId] };
  if (draft) run[nodeId] = draft;
  else delete run[nodeId];
  const next = { ...runs, [runId]: run };
  usePastEditDrafts.setState({ runs: next });
  try {
    window.localStorage.setItem(topicKey(KEY), JSON.stringify(next));
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'pastEditDrafts', level: 'warn', message: 'WARN: a past-edit draft could not be saved; it lasts until the app closes', error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
  }
}
