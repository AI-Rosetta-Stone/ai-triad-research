// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3344: the topic switcher's channels. The page never supplies a path to open: it picks from the list the app keeps, or from
// a folder the app's own dialog returned.

import { app, BrowserWindow, dialog, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getDataRootPath } from '../fileIO.js';
import { servedTopic } from '../servedTopic.js';
import { externalDataRoot, releaseChosenTopic } from '../chosenTopic.js';
import { inspectTopicFolder, shown, type TopicFolderCheck } from '../topicCheck.js';
import { forget, readTopicList, remember, sameFolder, topicListFile, writeTopicList, type TopicList as SavedTopics } from '../topicList.js';
import { SafePath } from '../ipcSchemas.js';
import { describeTopicFolder, type TopicRow } from '../topicRow.js';
import { approveLeaving, workAtRisk } from '../runningWork.js';
import { trustedHandle } from './trustedHandle.js';

export interface TopicListAnswer {
  /** Why switching is off, or null. */
  disabled: string | null;
  topics: ({ path: string; id: string; name: string; open: boolean; missing: boolean } & TopicRow)[];
}
export type TopicPick = { cancelled: true } | ({ cancelled: false; path: string } & TopicFolderCheck);
export type TopicSwitch = { ok: true } | { ok: false; reason: string; /** The person chose to stay. */ cancelled?: true };

export const DISABLED = 'AI_TRIAD_DATA_ROOT is set on this computer and decides which topic opens. Unset it, then restart the app.';
const listFile = (): string => topicListFile(app.getPath('userData'));

/** Runs before any window exists and inside the first-run dialog: a list that cannot be written must not stop either. */
function keepingGoing(what: string, write: () => void): void {
  try {
    write();
  } catch (err) {
    const message = `The list of topics opened on this computer could not be written, so ${what}`;
    console.warn(`WARN topicSwitch: ${message}: ${String(err)}`);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicSwitch', level: 'warn', message,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

/** The folder open now goes on the list, so there is a way back to it. */
function rememberOpenFolder(): void {
  const topic = servedTopic();
  if (topic.kind === 'refused') return;
  const list = readTopicList(listFile());
  const folder = getDataRootPath();
  // A topic in setup has only what stage 1 has named so far; the entry is brought up to date at each start.
  const { id, name } = topic.kind === 'setup' ? { id: topic.pending.topicId ?? '', name: shown(topic.pending.name ?? path.basename(folder)) } : topic.ctx;
  const home = !externalDataRoot && (list.open === null || !sameFolder(list.open, folder));
  keepingGoing('this folder is not on it', () => {
    writeTopicList(listFile(), remember(list, { path: folder, id, name, ...(home ? { home } : {}) }));
  });
}

/** Puts `list` on disk with `open` as the topic to start on, and restarts onto it. */
export function restartOnto(list: SavedTopics, open: string | null): void {
  writeTopicList(listFile(), { ...list, open });
  letWindowsClose();
  restartApp();
}

export const readList = (): SavedTopics => readTopicList(listFile());

/** Restarts the app so that every path and cache is derived again from the chosen folder. */
export function restartApp(): void {
  releaseChosenTopic();
  app.relaunch();
  app.quit();
}

/** The person chose a data folder another way (the first-run dialog), so that choice stands. */
export function clearChosenTopic(): void {
  const list = readTopicList(listFile());
  if (list.open === null) return;
  keepingGoing('the topic chosen before opens again next time', () => writeTopicList(listFile(), { ...list, open: null }));
}

const SWITCH_WORDS = { title: 'Switch topic?', message: 'Switching topics restarts the app. This will be lost or stopped:', go: 'Switch anyway' };

/** Asked here, in the main process, so the page cannot skip it. True when nothing is at risk or the person says to go on. */
export async function mayRestart(words = SWITCH_WORDS): Promise<boolean> {
  const risks = workAtRisk(BrowserWindow.getAllWindows().map((w) => w.webContents.id));
  if (risks.length === 0) return true;
  const { response } = await dialog.showMessageBox({
    type: 'warning', title: words.title, buttons: ['Stay', words.go], defaultId: 0, cancelId: 0,
    message: words.message, detail: risks.join('\n'),
  });
  return response === 1;
}

/** Lets every window close: a restart that one of them silently blocked would leave the app half switched. */
export function letWindowsClose(): void {
  approveLeaving();
  for (const w of BrowserWindow.getAllWindows()) w.webContents.on('will-prevent-unload', (event) => event.preventDefault());
}

export function registerTopicSwitchHandlers(): void {
  rememberOpenFolder();
  /** Folders the dialog returned in this run: the only paths not on the list that may be opened. */
  const picked: string[] = [];

  trustedHandle('topic-list', async (): Promise<TopicListAnswer> => {
    const current = getDataRootPath();
    const topics = readTopicList(listFile()).topics.map(async (t) => ({
      path: t.path, id: t.id, name: t.name, open: sameFolder(t.path, current), missing: !fs.existsSync(t.path),
      ...await describeTopicFolder(t.path),
    }));
    return { disabled: externalDataRoot ? DISABLED : null, topics: await Promise.all(topics) };
  });

  // Only a folder on the list, and shown in its parent: nothing is opened or run.
  trustedHandle('topic-show-folder', (_event, folder: string): void => {
    SafePath.parse(folder);
    const known = readTopicList(listFile()).topics.find((t) => sameFolder(t.path, folder));
    if (known && fs.existsSync(known.path)) shell.showItemInFolder(path.resolve(known.path));
  });

  trustedHandle('topic-pick-folder', async (): Promise<TopicPick> => {
    const result = await dialog.showOpenDialog({ title: 'Open a topic folder', properties: ['openDirectory'] });
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return { cancelled: true };
    picked.push(folder);
    return { cancelled: false, path: folder, ...(await inspectTopicFolder(folder)) };
  });

  trustedHandle('topic-switch', async (_event, folder: string): Promise<TopicSwitch> => {
    SafePath.parse(folder);
    if (externalDataRoot) return { ok: false, reason: DISABLED };
    let list = readTopicList(listFile());
    const known = list.topics.find((t) => sameFolder(t.path, folder));
    const target = known?.path ?? picked.find((p) => sameFolder(p, folder));
    if (!target) return { ok: false, reason: 'Open that folder with "Open a topic folder" first.' };
    // The person's own configured folder is opened as it always is, by clearing the choice.
    let open: string | null = null;
    if (!known?.home) {
      const check = await inspectTopicFolder(target);
      if (!check.ok) return { ok: false, reason: check.reason };
      list = remember(list, { path: target, id: check.id, name: check.name });
      open = target;
    }
    if (!await mayRestart()) return { ok: false, reason: 'You stayed on this topic.', cancelled: true };
    restartOnto(list, open);
    return { ok: true };
  });

  trustedHandle('topic-forget', (_event, folder: string): void => {
    SafePath.parse(folder);
    // Takes the entry off the list only; nothing on disk is deleted.
    writeTopicList(listFile(), forget(readTopicList(listFile()), folder));
  });
}
