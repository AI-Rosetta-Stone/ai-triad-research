// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: psRunner with the app's own folders, keys, model registry and folder dialog.

import path from 'path';
import { app, BrowserWindow, dialog } from 'electron';
import { loadApiKey } from '../apiKeyStore.js';
import { PROJECT_ROOT, getDataRootPath } from '../fileIO.js';
import { getMainRegistry } from '../modelConfigCache.js';
import { servedTopic } from '../servedTopic.js';
import type { TopicCommandName } from '../../shared/topicSetupContract.js';
import { createPsRunner, type PsRunner } from './psRunner.js';

async function chooseFolder(command: TopicCommandName): Promise<string | null> {
  const win = BrowserWindow.getFocusedWindow();
  if (!win) return null;
  const creating = command === 'New-TopicPack';
  const picked = await dialog.showOpenDialog(win, {
    title: creating ? 'Choose an empty folder for the new topic' : 'Choose a topic folder',
    properties: creating ? ['openDirectory', 'createDirectory'] : ['openDirectory'],
  });
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
}

export function createElectronRunner(): PsRunner {
  const scripts = path.join(PROJECT_ROOT, 'scripts');
  const runner = createPsRunner({
    script: path.join(PROJECT_ROOT, 'taxonomy-editor', 'src', 'main', 'ps', 'invoke-topic-command.ps1'),
    modules: [path.join(scripts, 'AITriad', 'AITriad.psd1'), path.join(scripts, 'RosettaStone', 'RosettaStone.psd1')],
    runRoot: path.join(app.getPath('userData'), 'topic-runs'),
    openPack: () => {
      const topic = servedTopic();
      if (topic.kind === 'setup') return getDataRootPath(); // t/3407
      return topic.kind === 'pack' ? topic.ctx.packRoot : null;
    },
    aiFolder: () => (servedTopic().kind === 'ai' ? getDataRootPath() : null),
    chooseFolder,
    registry: () => getMainRegistry(path.join(PROJECT_ROOT, 'ai-models.json')),
    loadKey: (backend) => loadApiKey(backend),
  });
  app.on('will-quit', () => runner.dispose());
  return runner;
}
