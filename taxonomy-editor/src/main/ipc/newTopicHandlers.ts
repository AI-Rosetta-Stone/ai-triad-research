// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3190: "New topic". The page gives only a name: the folder is the app's own choice, under a place the app keeps or the
// person picked in the app's dialog. Creating runs New-TopicPack, then restarts onto the new topic (t/3344).

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { app, dialog } from 'electron';
import { z } from 'zod';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { externalDataRoot } from '../chosenTopic.js';
import { getDataRootPath } from '../fileIO.js';
import { servedTopic } from '../servedTopic.js';
import { newTopicPlace } from '../newTopicPlace.js';
import { isSetupSourceOnly, SOURCE_ONLY } from '../topicSetup/sourceOnly.js';
import { inspectTopicFolder, shown } from '../topicCheck.js';
import { remember } from '../topicList.js';
import type { TopicSetupRunner } from '../topicSetup/runner.js';
import { DISABLED, mayRestart, readList, restartOnto, type TopicSwitch } from './topicSwitchHandlers.js';
import { trustedHandle } from './trustedHandle.js';

/** The open topic's folder, when setup steps can run in it. */
export function setupFolder(): string | null {
  const topic = servedTopic();
  return topic.kind === 'pack' || topic.kind === 'setup' ? getDataRootPath() : null;
}

const Name = z.string().max(500);
const NOT_CREATED = 'The topic could not be created.';

/** Where new topics are kept until the person picks another folder, for this run only. Not under Documents, which OneDrive often holds. */
let chosenParent: string | null = null;
const parent = (): string => chosenParent ?? path.join(app.getPath('home'), 'AI Triad topics');

/**
 * A create that stopped part way leaves its folder, and the same name is then refused as taken. It was empty or absent before
 * (newTopicPlace), so the person is told it can be deleted; the app deletes nothing.
 */
function whyNotCreated(problem: string, folder: string): string {
  const reason = shown(problem);
  const leftOver = fs.existsSync(folder) && fs.readdirSync(folder).length > 0;
  return leftOver ? `${reason} Delete the folder ${shown(folder)} before trying that name again.` : reason;
}

async function create(runner: Promise<TopicSetupRunner>, name: string): Promise<TopicSwitch> {
  if (isSetupSourceOnly()) return { ok: false, reason: SOURCE_ONLY }; // before anything is made
  if (externalDataRoot) return { ok: false, reason: DISABLED };
  const place = newTopicPlace(parent(), name);
  if (place.problem) return { ok: false, reason: place.problem };
  // Asked before anything is made: "Stay" must not leave a new folder behind.
  if (!await mayRestart()) return { ok: false, reason: 'You stayed on this topic.', cancelled: true };
  const result = await (await runner).run(
    { command: 'New-TopicPack', params: { Name: name.trim() }, runId: randomUUID() }, () => {}, new AbortController().signal, place.folder,
  );
  if (result.status !== 'Completed') return { ok: false, reason: whyNotCreated(result.error?.problem ?? NOT_CREATED, place.folder) };
  const check = await inspectTopicFolder(place.folder);
  if (!check.ok) return { ok: false, reason: check.reason };
  restartOnto(remember(readList(), { path: place.folder, id: check.id, name: check.name }), place.folder);
  return { ok: true };
}

export function registerNewTopicHandlers(runner: Promise<TopicSetupRunner>): void {
  let creating = false;

  trustedHandle('topic-new-place', (_event, name: string) => newTopicPlace(parent(), Name.parse(name)));

  trustedHandle('topic-new-change-place', async () => {
    const picked = await dialog.showOpenDialog({ title: 'Where to keep new topics', defaultPath: parent(), properties: ['openDirectory', 'createDirectory'] });
    const folder = picked.filePaths[0];
    if (picked.canceled || !folder) return { cancelled: true };
    chosenParent = folder;
    return { cancelled: false };
  });

  trustedHandle('topic-new-create', async (_event, name: string): Promise<TopicSwitch> => {
    const parsed = Name.parse(name);
    if (creating) return { ok: false, reason: 'The topic is already being created.' };
    creating = true;
    try {
      return await create(runner, parsed);
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'newTopic', level: 'error', message: NOT_CREATED,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { ok: false, reason: NOT_CREATED };
    } finally {
      creating = false;
    }
  });
}
