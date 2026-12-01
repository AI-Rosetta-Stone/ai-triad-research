// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/966 (t/428): the `pick-document-by-path` IPC handler (a dropped File whose OS path the preload
 * resolved) and the size cap now shared with `pick-document-file`. Drives the REAL handlers by
 * mocking `electron` (capture the registered handler) and `../fileIO.js`; extraction is real.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...a: unknown[]) => unknown>(),
  dialogPath: '',
}));

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
  shell: {}, clipboard: {},
  BrowserWindow: { getFocusedWindow: () => ({}) },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [h.dialogPath] }) },
}));
vi.mock('../fileIO.js', () => ({
  PROJECT_ROOT: os.tmpdir(),
  getDataRootPath: () => os.tmpdir(),
  writeJsonFileAtomic: () => {},
}));

import { registerSystemHandlers } from '../ipc/systemHandlers.js';
import { trustTestPages, trustedEvent } from './trustedTestUtil.js';
import { MAX_DOCUMENT_BYTES } from '../documentFileReader.js';

let dir = '';
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't966-handler-')); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { h.handlers.clear(); trustTestPages(); registerSystemHandlers(); });

const invoke = (ch: string, ...args: unknown[]) => {
  const fn = h.handlers.get(ch);
  if (!fn) throw new Error(`${ch} not registered`);
  return fn(trustedEvent(), ...args) as Promise<Record<string, unknown>>;
};

describe('pick-document-by-path (t/966)', () => {
  it('extracts a dropped .txt and returns fileName, content, format and wordCount, with NO path', async () => {
    const p = path.join(dir, 'note.txt');
    fs.writeFileSync(p, 'alpha beta gamma delta');
    const out = await invoke('pick-document-by-path', p);
    expect(out.cancelled).toBe(false);
    expect(out.fileName).toBe('note.txt');
    expect(out.content).toContain('alpha beta gamma delta');
    expect(out.wordCount).toBe(4);
    expect(out.format).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain(dir); // no path leaked in any field
    expect(out).not.toHaveProperty('filePath');
  });

  it("answers { cancelled: true, reason: 'no-path' } when the preload could not resolve a path ('')", async () => {
    expect(await invoke('pick-document-by-path', '')).toEqual({ cancelled: true, reason: 'no-path' });
    expect(await invoke('pick-document-by-path', undefined)).toEqual({ cancelled: true, reason: 'no-path' });
  });

  it("refuses an unsupported extension, a directory and an oversize file as results, not throws", async () => {
    const exe = path.join(dir, 'x.exe');
    fs.writeFileSync(exe, 'x');
    expect(await invoke('pick-document-by-path', exe)).toEqual({ cancelled: true, reason: 'unsupported-type' });

    const folder = path.join(dir, 'f.txt');
    fs.mkdirSync(folder);
    const asDir = await invoke('pick-document-by-path', folder);
    expect(asDir.cancelled).toBe(true);

    const big = path.join(dir, 'big.txt');
    fs.writeFileSync(big, Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 97));
    expect(await invoke('pick-document-by-path', big)).toEqual({ cancelled: true, reason: 'too-large' });
  });
});

describe('pick-document-file shares the cap (t/966, t/275 follow-up)', () => {
  it('still returns filePath for the debate dialog on a normal file', async () => {
    const p = path.join(dir, 'debate.md');
    fs.writeFileSync(p, '# Title\n\nbody text');
    h.dialogPath = p;
    const out = await invoke('pick-document-file');
    expect(out.cancelled).toBe(false);
    expect(out.filePath).toBe(p);
    expect(out.fileName).toBe('debate.md');
  });

  it('rejects a file over 10 MB before reading it, with an actionable message', async () => {
    const big = path.join(dir, 'huge.txt');
    fs.writeFileSync(big, Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 97));
    h.dialogPath = big;
    await expect(invoke('pick-document-file')).rejects.toThrow(/larger than 10 MB/);
  });
});
