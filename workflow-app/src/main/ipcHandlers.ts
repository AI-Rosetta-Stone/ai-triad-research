import { ipcMain, dialog, BrowserWindow } from 'electron';
import type { TopicContext } from '../../../lib/topic/index.js';
import { appNames } from './appName';
import {
  campOptions,
  getPipelineSteps,
  runStep,
  cancelStep,
  getGitStatus,
  getGitDiffStat,
  listProposalFiles,
  readProposalFile,
  getDataRoot,
  restoreEmbeddingsIfAbandoned,
} from './pipeline';

export function registerIpcHandlers(topic: TopicContext, getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('get-step-definitions', () => {
    return getPipelineSteps(topic);
  });

  // t/2197: the displayed app name comes from the topic (the installer identity does not; see appName.ts).
  ipcMain.handle('get-app-names', () => appNames(topic));

  ipcMain.handle('get-topic-camps', () => {
    return campOptions(topic);
  });

  ipcMain.handle('run-step', async (_event, stepId: string, config: Record<string, unknown>) => {
    const win = getWindow();
    const result = await runStep(
      topic,
      stepId,
      config,
      (text) => { win?.webContents.send('step-output', text); },
      (text) => { win?.webContents.send('step-error', text); },
    );
    return result;
  });

  ipcMain.handle('cancel-step', () => {
    cancelStep();
  });

  ipcMain.handle('restore-embeddings-if-abandoned', () => {
    return restoreEmbeddingsIfAbandoned(topic);
  });

  ipcMain.handle('get-git-status', () => {
    return getGitStatus();
  });

  ipcMain.handle('get-git-diff-stat', () => {
    return getGitDiffStat();
  });

  ipcMain.handle('list-proposal-files', () => {
    return listProposalFiles();
  });

  ipcMain.handle('read-proposal-file', (_event, filePath: string) => {
    return readProposalFile(filePath);
  });

  ipcMain.handle('get-data-root', () => {
    return getDataRoot();
  });

  ipcMain.handle('select-files', async () => {
    const win = getWindow();
    if (!win) return [];
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Documents', extensions: ['pdf', 'docx', 'html', 'htm', 'md', 'txt', 'pptx', 'xlsx', 'epub', 'csv'] },
        { name: 'All Files', extensions: ['*'] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  });
}
