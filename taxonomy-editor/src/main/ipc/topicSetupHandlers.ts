// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3191: the channels of the new-topic screens. What runs behind them is a TopicSetupRunner.

import { app } from 'electron';
import { registerJob } from '../runningWork.js';
import { trustedHandle } from './trustedHandle.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { TopicCommandRequest, TopicProgressEvent } from '../../shared/topicSetupContract.js';
import { internalFailure, type TopicSetupRunner } from '../topicSetup/runner.js';
import { findPwsh } from '../topicSetup/psEnv.js';
import { isSetupSourceOnly } from '../topicSetup/sourceOnly.js';
import { isReadOnly } from '../topicSetup/commandTable.js';
import { stageRunning } from '../topicSetup/stageLocks.js';

const realRunner = async (): Promise<TopicSetupRunner> => (await import('../topicSetup/electronRunner.js')).createElectronRunner();

/** The stand-in in a dev app that asked for it, else the real runner. A packed app never loads the stand-in. */
export async function chooseTopicSetupRunner(isPackaged: boolean, fakeCase: string | undefined, real = realRunner): Promise<TopicSetupRunner> {
  if (isPackaged || !fakeCase) return real();
  console.warn(`[topicSetup] WARN: AITRIAD_FAKE_TOPIC_SETUP is set: the setup commands are a stand-in (${fakeCase})`);
  const { createFakeRunner } = await import('../topicSetup/fake/fakeRunner.js');
  return createFakeRunner(fakeCase);
}

/** `openFolder`: the open topic's folder when setup steps can run in it, else null. */
export function registerTopicSetupHandlers(runner?: Promise<TopicSetupRunner>, openFolder: () => string | null = () => null): Promise<TopicSetupRunner> {
  // Chosen at start: the real runner sweeps run folders a crash left behind.
  const chosen = runner ?? chooseTopicSetupRunner(app.isPackaged, process.env.AITRIAD_FAKE_TOPIC_SETUP);
  chosen.catch((err) => {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicSetup', level: 'error', message: 'the setup runner could not be built',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  });
  const running = new Map<string, AbortController>();
  /** Runs that could leave something half done; a read-only one is not among them (t/3465). */
  const changing = new Set<string>();
  registerJob('A topic setup step is still running.', () => {
    const folder = openFolder();
    return changing.size > 0 || (folder !== null && stageRunning(folder)); // t/3190: also one started in a terminal
  });

  trustedHandle('topic-setup-plan', async (_event, request: TopicCommandRequest) => (await chosen).plan(request));

  trustedHandle('topic-setup-run', async (event, request: TopicCommandRequest) => {
    if (running.has(request.runId)) return internalFailure(request, 'A run with this id is already going.');
    const cancel = new AbortController();
    running.set(request.runId, cancel);
    if (!isReadOnly(request.command)) changing.add(request.runId);
    const onProgress = (progress: TopicProgressEvent) => {
      if (!event.sender.isDestroyed()) event.sender.send('topic-setup-progress', { runId: request.runId, progress });
    };
    try {
      return await (await chosen).run(request, onProgress, cancel.signal);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topicSetup', level: 'error', message: `${request.command} did not finish`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return internalFailure(request, 'The command stopped without a result.');
    } finally {
      running.delete(request.runId);
      changing.delete(request.runId);
    }
  });

  trustedHandle('topic-setup-cancel', (_event, runId: string) => { running.get(runId)?.abort(); });

  trustedHandle('topic-setup-read-flow', async () => (await chosen).readFlow());
  trustedHandle('topic-setup-read-scope', async () => (await chosen).readScope()); // t/3332
  trustedHandle('topic-setup-read-subtopics', async () => (await chosen).readSubtopics()); // t/3332
  trustedHandle('topic-setup-read-camps', async () => (await chosen).readCamps()); // t/3341
  trustedHandle('topic-setup-read-seeds', async () => (await chosen).readSeeds()); // t/3475
  trustedHandle('topic-setup-read-voices', async () => (await chosen).readVoices()); // t/3475
  trustedHandle('topic-setup-read-test-debate', async () => (await chosen).readTestDebate()); // t/3475
  trustedHandle('topic-setup-source-only', () => isSetupSourceOnly()); // t/3469
  trustedHandle('topic-setup-powershell-present', () => findPwsh() !== null); // t/3456
  return chosen;
}
