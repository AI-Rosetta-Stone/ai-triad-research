// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Data-repo handlers (t/1689 split of ipcHandlers.ts, ADR-007).
// Data-root availability/config, clone of the ai-triad-data sibling repo, and
// update detection (check/pull/changed-files/diff). Handler bodies moved
// verbatim; channel names unchanged.

import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { isDataAvailable, getDataRootPath, loadDataConfig, setDataRootPath } from '../fileIO.js';
import { cloneFailure, gitCloneArgs, gitCloneEnv, resolveDataRepoUrl } from '../dataRepoUrl.js';
import { checkForDataUpdates, pullDataUpdates, getChangedFiles, getFileDiff } from '../dataUpdateChecker.js';
import { SafePath } from '../ipcSchemas.js';
import { trustedHandle } from './trustedHandle.js';
import { clearChosenTopic, letWindowsClose, mayRestart, restartApp } from './topicSwitchHandlers.js';

const FOLDER_WORDS = { title: 'Change data folder?', message: 'Changing the data folder restarts the app. This will be lost or stopped:', go: 'Change anyway' };

export function registerDataRepoHandlers(): void {
  trustedHandle('is-data-available', () => {
    return isDataAvailable();
  });

  trustedHandle('get-data-root', () => {
    return getDataRootPath();
  });

  trustedHandle('set-data-root', async (_event, newRoot: string) => {
    SafePath.parse(newRoot);
    if (!await mayRestart(FOLDER_WORDS)) return; // t/3504: as a topic switch does, before anything is changed
    setDataRootPath(path.resolve(newRoot));
    clearChosenTopic();
    // Relaunch so module-level cached paths are re-derived from the updated config
    letWindowsClose();
    restartApp();
  });

  trustedHandle('clone-data-repo', async (_event, targetPath: string) => {
    // Validate target path is within user's home directory
    const resolved = path.resolve(targetPath);
    const home = app.getPath('home');
    if (!resolved.startsWith(home + path.sep) && resolved !== home) {
      return { success: false, message: `Target path must be within ${home}` };
    }
    const repoUrl = resolveDataRepoUrl(loadDataConfig().data_repo_url);
    return new Promise<{ success: boolean; message: string }>((resolve) => {
      const parentDir = path.dirname(resolved);
      if (!fs.existsSync(parentDir)) {
        fs.mkdirSync(parentDir, { recursive: true });
      }
      execFile('git', gitCloneArgs(repoUrl, resolved), { timeout: 300000, windowsHide: true, env: gitCloneEnv() }, (err, stdout, stderr) => {
        if (err) {
          // The renderer's contract is {success, message}: the ActionableError's text is the message (a throw would lose it over IPC).
          const failure = cloneFailure(stderr, err.message);
          resolve({ success: false, message: `${failure.problem}. ${failure.nextSteps.join(' ')}` });
        } else {
          resolve({ success: true, message: stdout || 'Cloned successfully' });
        }
      });
    });
  });

  trustedHandle('check-data-updates', async () => {
    return checkForDataUpdates();
  });

  trustedHandle('pull-data-updates', async () => {
    return pullDataUpdates();
  });

  trustedHandle('get-changed-files', async () => {
    return getChangedFiles();
  });

  trustedHandle('get-file-diff', async (_event, filePath: string) => {
    return getFileDiff(filePath);
  });
}
