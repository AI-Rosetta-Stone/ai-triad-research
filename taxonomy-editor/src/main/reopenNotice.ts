// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3462: at start, when the topic open last time cannot be opened again, say so on screen. Otherwise the person can take the
// usual topic for the one they had open. Said once: the choice is cleared when the message is closed.

import { app, dialog, type BrowserWindow } from 'electron';
import path from 'path';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { reopenFailure } from './chosenTopic.js';
import { getDataRootPath } from './fileIO.js';
import type { ServedTopic } from './servedTopic.js';
import { shown } from './topicCheck.js';
import { readTopicList, sameFolder, topicListFile, writeTopicList } from './topicList.js';

/** The open topic's name; its folder's name when its manifest was not read (refused, or still in setup). */
function openName(served: ServedTopic): string {
  if (served.kind === 'ai' || served.kind === 'pack') return served.ctx.name;
  return (served.kind === 'setup' && served.pending.name) || path.basename(getDataRootPath());
}

export async function tellReopenFailure(window: BrowserWindow | null, served: ServedTopic): Promise<void> {
  const failure = reopenFailure();
  if (!failure || !window) return;
  try {
    await dialog.showMessageBox(window, {
      type: 'warning',
      title: 'Topic not opened',
      buttons: ['OK'],
      message: `“${shown(failure.name)}” was not opened. “${shown(openName(served))}” is open instead.`,
      detail: `${shown(failure.reason)}\n\nFolder: ${shown(failure.folder)}\n\nIt stays on your list of topics. To see the list, choose the topic name at the top of the window.`,
    });
    const file = topicListFile(app.getPath('userData'));
    const list = readTopicList(file);
    if (list.open !== null && sameFolder(list.open, failure.folder)) writeTopicList(file, { ...list, open: null });
  } catch (err) {
    // The message is shown again next start: the choice is only cleared once it has been seen.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'reopenNotice', level: 'warn', message: `The message that ${failure.folder} was not opened could not be completed`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    console.warn(`WARN reopenNotice: ${String(err)}`);
  }
}
