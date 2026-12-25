// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3407: the app starts on a new topic still in setup, and nothing of the AI topic is read or written in it.

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

// A fresh pack as New-TopicPack lays it out: setup progress, no topic.json, no dictionary.
const H = vi.hoisted(() => ({ before: process.env.AI_TRIAD_DATA_ROOT, root: '' }));
vi.hoisted(() => {
  const fsx = require('fs') as typeof import('fs'); // eslint-disable-line @typescript-eslint/no-require-imports
  const osx = require('os') as typeof import('os'); // eslint-disable-line @typescript-eslint/no-require-imports
  H.root = fsx.mkdtempSync(`${osx.tmpdir()}/topic-in-setup-`);
  process.env.AI_TRIAD_DATA_ROOT = H.root;
});
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { createConflictFile, getSourcesDir, isDataAvailable, validateDataRoot } from '../fileIO.js';
import { saveChatSession } from '../chatIO.js';
import { saveDebateSession } from '../debateIO.js';
import { updateConflictStore } from '../conflictStore.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';
import { assertTopicServed, chooseServedTopic, resetServedTopic } from '../servedTopic.js';

const tfs = guardedFs(H.root);
tfs.mkdirSync(path.join(H.root, 'setup'), { recursive: true });
tfs.mkdirSync(path.join(H.root, 'taxonomy'), { recursive: true });
tfs.writeFileSync(path.join(H.root, 'setup', 'flow.json'), JSON.stringify({ schemaVersion: 1, revision: 0, stages: {} }));

describe('a topic still in setup (t/3407)', () => {
  it('starts, counts as data, and is not the AI topic', async () => {
    resetServedTopic();
    expect(await chooseServedTopic(H.root)).toMatchObject({ kind: 'setup', pending: {} });
    expect(() => validateDataRoot()).not.toThrow();
    expect(isDataAvailable()).toBe(true);
    expect(getSourcesDir()).toBeNull();
    expect(() => assertTopicServed()).toThrow('still being set up');
  });

  it('refuses a debate, a chat and a conflict, and nothing lands in the folder', async () => {
    resetServedTopic();
    await chooseServedTopic(H.root);
    const before = fs.readdirSync(H.root, { recursive: true }).sort();
    await expect(saveDebateSession({ id: 'd1', title: 'x', transcript: [] }, 'test', BUILTIN_AI_CONTEXT)).rejects.toThrow('still being set up');
    expect(() => saveChatSession({ id: 'c1', title: 'x', messages: [] })).toThrow('still being set up');
    expect(() => createConflictFile('claim-2', { claim_id: 'claim-2' })).toThrow('still being set up');
    await expect(updateConflictStore(path.join(H.root, 'conflicts'), () => true)).rejects.toThrow('still being set up');
    expect(fs.readdirSync(H.root, { recursive: true }).sort()).toEqual(before);
  });

  it('refuses a folder whose setup progress cannot be read, instead of serving the AI topic', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'broken-setup-'));
    const files = guardedFs(other);
    files.mkdirSync(path.join(other, 'setup'), { recursive: true });
    files.writeFileSync(path.join(other, 'setup', 'flow.json'), '{');
    resetServedTopic();
    expect(await chooseServedTopic(other)).toMatchObject({ kind: 'refused', error: { code: 'TOPIC_SETUP_UNREADABLE' } });
  });

  it('leaves a folder with neither a manifest nor setup progress as before', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'not-a-topic-'));
    expect((await chooseServedTopic(other)).kind).toBe('ai');
  });
});

process.on('exit', () => { if (H.before !== undefined) process.env.AI_TRIAD_DATA_ROOT = H.before; });
