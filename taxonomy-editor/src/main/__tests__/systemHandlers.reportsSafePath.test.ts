// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3330: feedback and error reports are saved through the safe path, so a linked `admin` folder is refused.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import fs from 'fs';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const H = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/reports-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = `${root}/data`;
  return { root, handlers: new Map<string, (...args: unknown[]) => unknown>() };
});
vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd(), isPackaged: false },
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { H.handlers.set(channel, fn); } },
  shell: {}, clipboard: {}, dialog: {}, BrowserWindow: {},
}));

import { registerSystemHandlers } from '../ipc/systemHandlers.js';

const tfs = guardedFs(H.root);
const data = path.join(H.root, 'data');
const outside = path.join(H.root, 'outside');
const CASES: Array<[string, string, unknown[]]> = [
  ['submit-feedback', 'feedback', ['up', 'good']],
  ['report-error', 'errors', [{ message: 'boom' }]],
];
const call = (channel: string, args: unknown[]): unknown => H.handlers.get(channel)!({}, ...args);

beforeEach(() => {
  tfs.rmSync(H.root, { recursive: true, force: true });
  tfs.mkdirSync(data, { recursive: true });
  tfs.mkdirSync(outside, { recursive: true });
  registerSystemHandlers();
});
afterAll(() => { delete process.env.AI_TRIAD_DATA_ROOT; tfs.rmSync(H.root, { recursive: true, force: true }); });

describe.each(CASES)('%s (t/3330)', (channel, folder, args) => {
  it(`saves one file under admin/${folder}`, () => {
    expect(call(channel, args)).toMatchObject({ ok: true });
    expect(fs.readdirSync(path.join(data, 'admin', folder))).toHaveLength(1);
  });

  it('is refused when admin is a link, and writes nothing through it', () => {
    fs.symlinkSync(outside, path.join(data, 'admin'), 'junction');
    expect(() => call(channel, args)).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
