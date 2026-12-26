// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3504: choosing another data folder restarts the app, so it asks first, as a topic switch does.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ go: false, calls: [] as string[], words: undefined as unknown }));
vi.mock('../fileIO.js', () => ({
  isDataAvailable: vi.fn(), getDataRootPath: vi.fn(), loadDataConfig: () => ({}),
  setDataRootPath: () => { h.calls.push('set'); },
}));
vi.mock('../ipc/topicSwitchHandlers.js', () => ({
  mayRestart: (words: unknown) => { h.words = words; return Promise.resolve(h.go); },
  clearChosenTopic: () => { h.calls.push('clear'); },
  letWindowsClose: () => { h.calls.push('letClose'); },
  restartApp: () => { h.calls.push('restart'); },
}));
vi.mock('../dataUpdateChecker.js', () => ({ checkForDataUpdates: vi.fn(), pullDataUpdates: vi.fn(), getChangedFiles: vi.fn(), getFileDiff: vi.fn() }));
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
vi.mock('electron', () => ({ app: { getPath: vi.fn() }, ipcMain: { handle: vi.fn(), on: vi.fn() } }));

import { ipcMain } from 'electron';
import { registerDataRepoHandlers } from '../ipc/dataRepoHandlers.js';

registerDataRepoHandlers();
const handler = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[0] === 'set-data-root')![1] as (...a: unknown[]) => Promise<void>;

beforeEach(() => { h.calls = []; });

describe('set-data-root', () => {
  it('changes nothing when the person stays', async () => {
    h.go = false;
    await handler({}, '/some/folder');
    expect(h.calls).toEqual([]);
    expect(h.words).toMatchObject({ title: 'Change data folder?', go: 'Change anyway' });
  });

  it('saves the folder and restarts when they go on, without the windows asking again', async () => {
    h.go = true;
    await handler({}, '/some/folder');
    expect(h.calls).toEqual(['set', 'clear', 'letClose', 'restart']);
  });
});
