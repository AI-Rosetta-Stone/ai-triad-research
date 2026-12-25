// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193: one setup command at a time: run it, follow its progress, cancel it. A command that fails still resolves (status `Failed`);
// only a broken bridge rejects, and that is turned into the same shape so every screen has one way to show it.
// t/3334: a run is kept outside the screen, under `key`, so a person who leaves a step and comes back still sees it running or finished.

import { useCallback, useSyncExternalStore } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TopicCommandName, TopicStepResult } from '../../../shared/topicSetupContract';

export interface TopicStepProgress {
  /** The call now running and how many there are; absent until the command says. */
  call?: number;
  of?: number;
  part?: string;
}

export interface TopicStepRun {
  running: boolean;
  progress: TopicStepProgress;
  result: TopicStepResult | null;
  run: (command: TopicCommandName, params: Record<string, unknown>) => Promise<TopicStepResult | null>;
  cancel: () => void;
  clear: () => void;
}

interface Kept { runId: string | null; progress: TopicStepProgress; result: TopicStepResult | null }

const IDLE: Kept = { runId: null, progress: {}, result: null };
const runs = new Map<string, Kept>();
const listeners = new Set<() => void>();

function keep(key: string, patch: Partial<Kept>): void {
  runs.set(key, { ...(runs.get(key) ?? IDLE), ...patch });
  listeners.forEach(tell => tell());
}

const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; };

/** Test hook: forget every run. */
export function __resetTopicRunsForTests(): void { runs.clear(); }

function brokenBridge(command: TopicCommandName): TopicStepResult {
  return {
    command, status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [],
    error: { code: 'Internal', goal: `Run ${command}`, problem: 'The app could not run this step.', location: 'topicSetup/useTopicStep', nextSteps: ['Restart the app, then try again.'] },
  };
}

async function runKept(key: string, command: TopicCommandName, params: Record<string, unknown>): Promise<TopicStepResult | null> {
  if (runs.get(key)?.runId) return null; // one at a time: a second press while running does nothing
  const id = crypto.randomUUID();
  keep(key, { runId: id, progress: {}, result: null });
  const stopListening = api.onTopicCommandProgress(({ runId, progress: p }) => {
    if (runId !== id) return;
    if (p.event === 'start') keep(key, { progress: { of: p.totalCalls } });
    else if (p.event === 'call') keep(key, { progress: { call: p.n, of: p.of, part: p.part } });
  });
  let outcome: TopicStepResult;
  try {
    outcome = await api.runTopicCommand({ runId: id, command, params });
  } catch (err) {
    const e = err as Error;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'error', message: `${command} could not be run`, error: { name: e.name, message: e.message, stack: e.stack } });
    outcome = brokenBridge(command);
  }
  stopListening();
  keep(key, { runId: null, result: outcome });
  return outcome;
}

export function useTopicStep(key: string): TopicStepRun {
  const kept = useSyncExternalStore(subscribe, () => runs.get(key) ?? IDLE);
  const run = useCallback((command: TopicCommandName, params: Record<string, unknown>) => runKept(key, command, params), [key]);
  const cancel = useCallback(() => { const id = runs.get(key)?.runId; if (id) api.cancelTopicCommand(id); }, [key]);
  const clear = useCallback(() => keep(key, { result: null }), [key]);
  return { running: kept.runId !== null, progress: kept.progress, result: kept.result, run, cancel, clear };
}
