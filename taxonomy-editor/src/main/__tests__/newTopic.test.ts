// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3190: "New topic": where it goes, what is refused, and the restart onto it.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

// Before the imports, which read it: the pre-push hook and a developer's shell may have one set.
const before = vi.hoisted(() => {
  const value = process.env.AI_TRIAD_DATA_ROOT;
  delete process.env.AI_TRIAD_DATA_ROOT;
  return value;
});
const H = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  userData: '', home: '', picked: '', relaunch: 0, risks: [] as string[], answer: 1, packaged: false,
}));
vi.mock('electron', () => ({
  app: { get isPackaged() { return H.packaged; }, getPath: (what: string) => (what === 'home' ? H.home : H.userData), relaunch: () => { H.relaunch += 1; }, quit: () => {} },
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: !H.picked, filePaths: H.picked ? [H.picked] : [] }),
    showMessageBox: () => Promise.resolve({ response: H.answer }),
  },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { showItemInFolder: () => {} },
  ipcMain: { handle: (c: string, l: (...a: unknown[]) => unknown) => H.handlers.set(c, l) },
}));
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('../fileIO.js', () => ({ getDataRootPath: () => H.userData }));
vi.mock('../runningWork.js', () => ({ approveLeaving: () => {}, workAtRisk: () => H.risks }));
vi.mock('../topicCheck.js', async (load) => ({
  ...await load<typeof import('../topicCheck.js')>(),
  inspectTopicFolder: () => Promise.resolve({ ok: true, id: '', name: 'Energy policy' }),
}));

import { registerNewTopicHandlers } from '../ipc/newTopicHandlers.js';
import { folderName, newTopicPlace } from '../newTopicPlace.js';
import { stageRunning } from '../topicSetup/stageLocks.js';
import type { TopicSetupRunner } from '../topicSetup/runner.js';
import { readTopicList, topicListFile } from '../topicList.js';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'new-topic-'));
const tfs = guardedFs(base);
let n = 0;
const fresh = (): string => {
  const dir = path.join(base, `d${n += 1}`);
  tfs.mkdirSync(dir, { recursive: true });
  return dir;
};
const run = vi.fn();
const call = <T>(channel: string, ...args: unknown[]): Promise<T> => Promise.resolve(H.handlers.get(channel)!({}, ...args)) as Promise<T>;

registerNewTopicHandlers(Promise.resolve({ run } as unknown as TopicSetupRunner));

beforeEach(() => {
  H.userData = fresh();
  H.home = fresh();
  for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) vi.stubEnv(name, '');
  H.picked = '';
  H.relaunch = 0;
  H.risks = [];
  H.answer = 1;
  run.mockReset().mockResolvedValue({ status: 'Completed' });
});
afterAll(() => {
  vi.unstubAllEnvs();
  if (before !== undefined) process.env.AI_TRIAD_DATA_ROOT = before;
  tfs.rmSync(base, { recursive: true, force: true });
});

describe('where a new topic goes', () => {
  it('is a folder of its name, under the home folder until another place is picked', async () => {
    // As on a computer whose Documents folder OneDrive holds: the default is beside it, not in it.
    vi.stubEnv('OneDrive', path.join(H.home, 'OneDrive'));
    expect(await call('topic-new-place', '  Energy policy ')).toEqual({ folder: path.join(H.home, 'AI Triad topics', 'Energy policy'), problem: null });
    H.picked = fresh();
    expect(await call('topic-new-change-place')).toEqual({ cancelled: false });
    expect(await call('topic-new-place', 'Water')).toMatchObject({ folder: path.join(H.picked, 'Water') });
    const picked = H.picked;
    H.picked = '';
    expect(await call('topic-new-change-place')).toEqual({ cancelled: true });
    expect(await call('topic-new-place', 'Water')).toMatchObject({ folder: path.join(picked, 'Water') });
  });

  it.each([['', 'Give the topic a name.'], ['x'.repeat(81), 'up to 80'], ['a<b', 'can\'t be used'], ['..', 'can\'t be used'], ['CON', 'can\'t be used']])(
    'refuses the name %j', (name, problem) => { expect(newTopicPlace(fresh(), name).problem).toContain(problem); });

  it('keeps a name from leaving its place', () => {
    expect(folderName('..\\..\\Windows: a/b')).toBe('Windows a b');
  });

  it('refuses a name whose folder already holds something, and takes an empty one', () => {
    const parent = fresh();
    tfs.mkdirSync(path.join(parent, 'Full'), { recursive: true });
    tfs.writeFileSync(path.join(parent, 'Full', 'x.txt'), 'x');
    tfs.mkdirSync(path.join(parent, 'Empty'), { recursive: true });
    expect(newTopicPlace(parent, 'Full').problem).toBe('There is already a topic folder with that name.');
    expect(newTopicPlace(parent, 'Empty').problem).toBeNull();
  });
});

describe('a place in OneDrive', () => {
  const refused = 'That folder is in OneDrive, and a topic can\'t be kept there. Choose another folder.';

  it.each(['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'])('is refused under %s, whether or not the folder exists yet, and nothing is made', async (variable) => {
    const cloud = fresh();
    vi.stubEnv(variable, cloud);
    for (const parent of [cloud, path.join(cloud, 'Documents', 'AI Triad topics')]) {
      expect(newTopicPlace(parent, 'Water')).toEqual({ folder: path.join(parent, 'Water'), problem: refused, about: 'place' });
    }
    expect(newTopicPlace(cloud, '')).toMatchObject({ about: 'place' });
    H.picked = cloud;
    await call('topic-new-change-place');
    expect(await call('topic-new-place', 'Water')).toMatchObject({ problem: refused, about: 'place' });
    expect(await call('topic-new-create', 'Water')).toEqual({ ok: false, reason: refused });
    expect(run).not.toHaveBeenCalled();
  });

  it('is told apart from a sibling whose name starts the same, and from a problem with the name', () => {
    const root = fresh();
    vi.stubEnv('OneDrive', path.join(root, 'OneDrive'));
    expect(newTopicPlace(path.join(root, 'OneDriveOther'), 'Water').problem).toBeNull();
    expect(newTopicPlace(root, '')).toEqual({ folder: root, problem: 'Give the topic a name.' });
  });
});

describe('creating', () => {
  it('makes nothing in a packaged copy, which says why (t/3469)', async () => {
    H.packaged = true;
    try {
      expect(await call('topic-new-create', 'Water')).toEqual({ ok: false, reason: expect.stringContaining('source code') });
      expect(H.relaunch).toBe(0);
    } finally { H.packaged = false; }
  });
  it('runs New-TopicPack in the app\'s own folder for the name, lists it and restarts onto it', async () => {
    expect(await call('topic-new-create', 'Energy policy')).toEqual({ ok: true });
    const { folder } = newTopicPlace(path.dirname(run.mock.calls[0][3] as string), 'Energy policy');
    expect(path.basename(folder)).toBe('Energy policy');
    expect(run.mock.calls[0][0]).toMatchObject({ command: 'New-TopicPack', params: { Name: 'Energy policy' } });
    expect(run.mock.calls[0][3]).toBe(folder);
    const list = readTopicList(topicListFile(H.userData));
    expect(list.open).toBe(folder);
    expect(list.topics[0]).toMatchObject({ path: folder, name: 'Energy policy' });
    expect(H.relaunch).toBe(1);
  });

  it('makes nothing when the person stays', async () => {
    H.risks = ['A debate is running.'];
    H.answer = 0;
    expect(await call('topic-new-create', 'Energy policy')).toMatchObject({ ok: false, cancelled: true });
    expect(run).not.toHaveBeenCalled();
    expect(H.relaunch).toBe(0);
  });

  it('passes on the command\'s reason and stays', async () => {
    run.mockResolvedValue({ status: 'Failed', error: { problem: 'git init failed' } });
    expect(await call('topic-new-create', 'Energy policy')).toEqual({ ok: false, reason: 'git init failed' });
    expect(H.relaunch).toBe(0);
  });
});

describe('a create that stops part way', () => {
  it('says to delete the folder it left, and leaves it there', async () => {
    let left = '';
    run.mockImplementation(async (_request, _progress, _cancel, folder: string) => {
      left = folder;
      tfs.mkdirSync(path.join(folder, 'setup'), { recursive: true });
      return { status: 'Failed', error: { problem: 'git init failed.' } };
    });
    expect(await call('topic-new-create', 'Energy policy')).toEqual({ ok: false, reason: `git init failed. Delete the folder ${left} before trying that name again.` });
    expect(fs.existsSync(left)).toBe(true);
  });
});

describe('a setup step running in a terminal', () => {
  const lock = (folder: string, text: string): void => {
    tfs.mkdirSync(path.join(folder, 'setup'), { recursive: true });
    tfs.writeFileSync(path.join(folder, 'setup', 'stage-3.lock'), text);
  };

  it('is seen by its lock while the process is alive', () => {
    const folder = fresh();
    expect(stageRunning(folder)).toBe(false);
    lock(folder, `${process.pid} 1`);
    expect(stageRunning(folder)).toBe(true);
    lock(folder, '999999999 1');
    expect(stageRunning(folder)).toBe(false);
  });
});
