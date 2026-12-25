// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344: the topic chosen in the app, applied before any module works out its data paths, so main.ts imports this first.
// It is applied as AI_TRIAD_DATA_ROOT, so the terminal and every child process read the same folder as the app.
// A value already in the environment wins, and the switcher is then off.

import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { linkedPackFolder } from '../../../lib/topic/packGit.js';
import { plainGitHazard } from './topicGitHazard.js';
import { markChosenFolder, readTopicList, topicListFile } from './topicList.js';

/** AI_TRIAD_DATA_ROOT as the app was started with it. */
export const externalDataRoot: string | undefined = process.env.AI_TRIAD_DATA_ROOT || undefined;
let applied = false;

/**
 * The full check ran when the folder was chosen; a folder can change between runs, so what could run its author's code is
 * looked at again. A folder that has gone, or cannot be read, must not stop the app starting.
 */
function canStart(folder: string): boolean {
  try {
    return ['topic.json', 'setup/flow.json'].some((file) => fs.existsSync(path.join(folder, file))) && linkedPackFolder(folder) === null && plainGitHazard(folder) === null;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'chosenTopic', level: 'warn', message: `The last topic opened (${folder}) cannot be read`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

export function applyChosenTopic(userData: string): void {
  if (externalDataRoot) return;
  const { open } = readTopicList(topicListFile(userData));
  if (!open) return;
  if (!canStart(open)) {
    const message = `The last topic opened (${open}) is no longer usable, so the app opens its usual folder`;
    console.warn(`WARN chosenTopic: ${message}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'chosenTopic', level: 'warn', message });
    return;
  }
  process.env.AI_TRIAD_DATA_ROOT = open;
  applied = true;
  markChosenFolder(open);
}

/** Takes our own value out again, so a restarted app does not mistake it for the person's. */
export function releaseChosenTopic(): void {
  if (!applied) return;
  delete process.env.AI_TRIAD_DATA_ROOT;
  applied = false;
  markChosenFolder(null);
}

applyChosenTopic(app.getPath('userData'));
