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

// t/3194: the app runs one writing command per topic and answers Busy to a second (psRunner.ts). So every command waits for a
// draft save that is under way, and a draft save waits until no other command is running. Both are kept here, across screens.
let draftSave: Promise<unknown> | null = null;
let writing = 0;
const idle: (() => void)[] = [];
const stopped = new Set<string>();
/** What was typed into a stage and waits for a running command before it can be saved (t/3495). */
export const heldTyped = new Map<string, unknown>();

/** Resolves once no draft save is under way, so what is read next holds it (t/3514). */
export async function whenDraftSaved(): Promise<void> { while (draftSave) await draftSave; }
/** Whether a command other than a draft save is running, or waiting to. */
export const topicIsWriting = () => writing > 0;
export const whenTopicIdle = () => (writing === 0 ? Promise.resolve() : new Promise<void>(done => idle.push(done)));
export const useTopicWriting = () => useSyncExternalStore(subscribe, topicIsWriting);

/** Test hook: forget every run. */
export function __resetTopicRunsForTests(): void { runs.clear(); draftSave = null; writing = 0; idle.length = 0; stopped.clear(); heldTyped.clear(); }

function brokenBridge(command: TopicCommandName): TopicStepResult {
  return {
    command, status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [],
    error: { code: 'Internal', goal: `Run ${command}`, problem: 'The app could not run this step.', location: 'topicSetup/useTopicStep', nextSteps: ['Restart the app, then try again.'] },
  };
}

const cancelled = (command: TopicCommandName): TopicStepResult => ({ command, status: 'Cancelled', calls: 0, costUsd: 0, done: [], remaining: [] });

async function runKept(key: string, command: TopicCommandName, params: Record<string, unknown>): Promise<TopicStepResult | null> {
  if (runs.get(key)?.runId) return null; // one at a time: a second press while running does nothing
  const id = crypto.randomUUID();
  const isSave = command === 'Save-TopicDraft';
  if (!isSave) writing += 1;
  keep(key, { runId: id, progress: {}, result: null }); // running from here, so the button shows busy while it waits
  while (draftSave) await draftSave;
  const sent = stopped.delete(id) ? Promise.resolve(cancelled(command)) : send(key, id, command, params);
  if (isSave) draftSave = sent;
  const outcome = await sent;
  if (isSave) draftSave = null; else writing -= 1;
  keep(key, { runId: null, result: outcome });
  if (writing === 0) idle.splice(0).forEach(done => done());
  return outcome;
}

async function send(key: string, id: string, command: TopicCommandName, params: Record<string, unknown>): Promise<TopicStepResult> {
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
  return outcome;
}

export function useTopicStep(key: string): TopicStepRun {
  const kept = useSyncExternalStore(subscribe, () => runs.get(key) ?? IDLE);
  const run = useCallback((command: TopicCommandName, params: Record<string, unknown>) => runKept(key, command, params), [key]);
  const cancel = useCallback(() => { const id = runs.get(key)?.runId; if (id) { stopped.add(id); api.cancelTopicCommand(id); } }, [key]);
  const clear = useCallback(() => keep(key, { result: null }), [key]);
  return { running: kept.runId !== null, progress: kept.progress, result: kept.result, run, cancel, clear };
}
