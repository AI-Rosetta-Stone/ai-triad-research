// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3462: the message at start when the topic open last time cannot be opened again.

import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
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
const H = vi.hoisted(() => ({ userData: '', root: '', shown: [] as { message: string; detail: string }[], fails: false }));
vi.mock('electron', () => ({
  app: { getPath: () => H.userData || 'unset-user-data' },
  dialog: {
    showMessageBox: (_w: unknown, o: { message: string; detail: string }) => {
      H.shown.push(o);
      return H.fails ? Promise.reject(new Error('no window')) : Promise.resolve({ response: 0 });
    },
  },
}));
vi.mock('../fileIO.js', () => ({ getDataRootPath: () => H.root }));

import type { BrowserWindow } from 'electron';
import { applyChosenTopic, releaseChosenTopic, reopenFailure } from '../chosenTopic.js';
import { tellReopenFailure } from '../reopenNotice.js';
import type { ServedTopic } from '../servedTopic.js';
import { readTopicList, topicListFile, writeTopicList } from '../topicList.js';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-reopen-'));
const tfs = guardedFs(base);
const window = {} as BrowserWindow;
const served = { kind: 'ai', ctx: { name: 'AI policy' } } as unknown as ServedTopic;
let n = 0;

function folder(files: Record<string, string>): string {
  const dir = path.join(base, `f${n += 1}`);
  tfs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    tfs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    tfs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const start = (open: string): void => {
  writeTopicList(topicListFile(H.userData), { schemaVersion: 1, open, topics: [{ path: open, id: 'energy', name: 'Energy policy' }] });
  applyChosenTopic(H.userData);
};
const openChoice = (): string | null => readTopicList(topicListFile(H.userData)).open;

beforeEach(() => {
  H.userData = folder({});
  H.root = folder({});
  H.shown.length = 0;
  H.fails = false;
});
afterEach(() => { releaseChosenTopic(); });
afterAll(() => {
  if (before !== undefined) process.env.AI_TRIAD_DATA_ROOT = before;
  tfs.rmSync(base, { recursive: true, force: true });
});

describe('the last topic cannot be reopened', () => {
  it.each([
    ['has gone', () => path.join(base, 'nowhere'), 'That folder is no longer there.'],
    ['holds no topic', () => folder({ 'notes.txt': 'x' }), 'That folder no longer holds a topic.'],
    ['holds a git hook', () => folder({ 'topic.json': '{}', '.git/hooks/post-checkout': '#!/bin/sh\n' }), 'is a git hook'],
  ])('says which topic, why, and what is open instead when the folder %s, once', async (_what, make, reason) => {
    const dir = make();
    start(dir);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBeUndefined();
    await tellReopenFailure(window, served);
    expect(H.shown).toHaveLength(1);
    expect(H.shown[0].message).toBe('“Energy policy” was not opened. “AI policy” is open instead.');
    expect(H.shown[0].detail).toContain(reason);
    expect(H.shown[0].detail).toContain(`Folder: ${dir}`);
    expect(H.shown[0].detail).toContain('It stays on your list of topics. To see the list, choose the topic name at the top of the window.');
    expect(openChoice()).toBeNull();
    applyChosenTopic(H.userData);
    expect(reopenFailure()).toBeNull();
  });

  it('keeps the choice, to say it again, when the message could not be shown', async () => {
    const dir = path.join(base, 'nowhere');
    start(dir);
    H.fails = true;
    await tellReopenFailure(window, served);
    expect(openChoice()).toBe(dir);
  });

  it('says nothing when the topic reopens', async () => {
    const dir = folder({ 'topic.json': '{}' });
    start(dir);
    await tellReopenFailure(window, served);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBe(dir);
    expect(H.shown).toHaveLength(0);
  });
});
