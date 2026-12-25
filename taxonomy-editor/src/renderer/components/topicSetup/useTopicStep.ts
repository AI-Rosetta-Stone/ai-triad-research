// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3193: one setup command at a time: run it, follow its progress, cancel it. A command that fails still resolves (status `Failed`);
// only a broken bridge rejects, and that is turned into the same shape so every screen has one way to show it.

import { useCallback, useEffect, useRef, useState } from 'react';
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

function brokenBridge(command: TopicCommandName): TopicStepResult {
  return {
    command, status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [],
    error: { code: 'Internal', goal: `Run ${command}`, problem: 'The app could not run this step.', location: 'topicSetup/useTopicStep', nextSteps: ['Restart the app, then try again.'] },
  };
}

export function useTopicStep(): TopicStepRun {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<TopicStepProgress>({});
  const [result, setResult] = useState<TopicStepResult | null>(null);
  const runId = useRef<string | null>(null);

  useEffect(() => api.onTopicCommandProgress(({ runId: id, progress: p }) => {
    if (id !== runId.current) return;
    if (p.event === 'start') setProgress({ of: p.totalCalls });
    else if (p.event === 'call') setProgress({ call: p.n, of: p.of, part: p.part });
  }), []);

  const run = useCallback(async (command: TopicCommandName, params: Record<string, unknown>) => {
    if (runId.current) return null; // one at a time: a second press while running does nothing
    const id = crypto.randomUUID();
    runId.current = id;
    setRunning(true);
    setProgress({});
    setResult(null);
    let outcome: TopicStepResult;
    try {
      outcome = await api.runTopicCommand({ runId: id, command, params });
    } catch (err) {
      const e = err as Error;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'error', message: `${command} could not be run`, error: { name: e.name, message: e.message, stack: e.stack } });
      outcome = brokenBridge(command);
    }
    runId.current = null;
    setRunning(false);
    setResult(outcome);
    return outcome;
  }, []);

  const cancel = useCallback(() => { if (runId.current) api.cancelTopicCommand(runId.current); }, []);
  const clear = useCallback(() => setResult(null), []);
  return { running, progress, result, run, cancel, clear };
}
