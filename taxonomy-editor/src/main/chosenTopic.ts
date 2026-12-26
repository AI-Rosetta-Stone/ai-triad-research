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
import { markChosenFolder, readTopicList, sameFolder, topicListFile } from './topicList.js';

/** AI_TRIAD_DATA_ROOT as the app was started with it. */
export const externalDataRoot: string | undefined = process.env.AI_TRIAD_DATA_ROOT || undefined;
let applied = false;

/** A topic that was open last time and is not open now, for the message on screen (t/3462). */
export interface ReopenFailure { folder: string; name: string; reason: string }
let failure: ReopenFailure | null = null;
export const reopenFailure = (): ReopenFailure | null => failure;

/**
 * Why the folder cannot be started on, or null. The full check ran when it was chosen; a folder can change between runs, so what
 * could run its author's code is looked at again. A folder that has gone, or cannot be read, must not stop the app starting.
 */
function whyNot(folder: string): string | null {
  try {
    if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return 'That folder is no longer there.';
    if (!['topic.json', 'setup/flow.json'].some((file) => fs.existsSync(path.join(folder, file)))) return 'That folder no longer holds a topic.';
    const linked = linkedPackFolder(folder);
    if (linked !== null) return `'${linked}' in that folder is now a link, and a topic's folders may not be links.`;
    return plainGitHazard(folder);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'chosenTopic', level: 'warn', message: `The last topic opened (${folder}) cannot be read`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return 'That folder cannot be read.';
  }
}

export function applyChosenTopic(userData: string): void {
  if (externalDataRoot) return;
  failure = null;
  const { open, topics } = readTopicList(topicListFile(userData));
  if (!open) return;
  const reason = whyNot(open);
  if (reason !== null) {
    failure = { folder: open, name: topics.find((t) => sameFolder(t.path, open))?.name || path.basename(open), reason };
    const message = `The last topic opened (${open}) is no longer usable, so the app opens its usual folder: ${reason}`;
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
