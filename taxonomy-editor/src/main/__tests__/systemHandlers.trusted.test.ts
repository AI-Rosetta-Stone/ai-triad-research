// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/969 (Security p/129#21): every system handler goes through trustedHandle. Registers the real
 * handlers against a mocked ipcMain and drives EACH registered channel with an untrusted sender; none
 * may run its body. Also pins that a handler added later without trustedHandle is caught.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const h = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>() }));
const shellOpen = vi.hoisted(() => vi.fn());
const clipWrite = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } },
  shell: { openExternal: shellOpen, openPath: vi.fn() },
  clipboard: { writeText: clipWrite },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock('../fileIO.js', () => ({
  PROJECT_ROOT: process.cwd(),
  getDataRootPath: () => process.cwd(),
  writeJsonFileAtomic: vi.fn(),
}));

import { registerSystemHandlers } from '../ipc/systemHandlers.js';
import { trustTestPages, trustedEvent } from './trustedTestUtil.js';

const untrusted = [
  { name: 'a web page', event: { senderFrame: { url: 'https://evil.example/', parent: null } } },
  { name: 'a null senderFrame', event: { senderFrame: null } },
  { name: 'a subframe of our page', event: { senderFrame: { url: trustedEvent().senderFrame.url, parent: {} } } },
  { name: 'about:blank', event: { senderFrame: { url: 'about:blank', parent: null } } },
  { name: 'no senderFrame at all', event: {} },
];

beforeEach(() => {
  h.handlers.clear();
  shellOpen.mockClear();
  clipWrite.mockClear();
  trustTestPages();
  registerSystemHandlers();
});

describe('every system handler refuses an untrusted sender (t/969)', () => {
  it('registers the 14 system channels, so a new one cannot slip in unnoticed', () => {
    expect([...h.handlers.keys()].sort()).toEqual([
      'capture-screenshot', 'clipboard-write-text', 'document-extraction-available', 'list-ps-prompts',
      'open-external', 'open-file', 'pick-directory', 'pick-document-by-path', 'pick-document-file',
      'read-ps-prompt', 'read-research-file', 'report-error', 'submit-feedback', 'write-research-file',
    ]);
  });

  it.each(untrusted)('refuses all of them from $name before any body runs', ({ event }) => {
    for (const [channel, fn] of h.handlers) {
      expect(() => fn(event, 'https://example.com', 'x'), channel).toThrow(/did not come from this app/);
    }
    expect(shellOpen).not.toHaveBeenCalled();
    expect(clipWrite).not.toHaveBeenCalled();
  });

  it('refuses everything when trusted pages were never configured (fails closed)', async () => {
    vi.resetModules();
    const fresh = await import('../ipc/trustedHandle.js');
    expect(() => fresh.assertTrustedSender(trustedEvent(), 'open-external')).toThrow(/did not come from this app/);
  });

  it('lets the app\'s own page through to the handler', () => {
    const fn = h.handlers.get('clipboard-write-text')!;
    fn(trustedEvent(), 'hello');
    expect(clipWrite).toHaveBeenCalledWith('hello');
  });

  it('systemHandlers.ts has no raw ipcMain.handle left (source check)', () => {
    const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../ipc/systemHandlers.ts'), 'utf8');
    expect(src).not.toMatch(/ipcMain\.handle\(/);
  });
});
