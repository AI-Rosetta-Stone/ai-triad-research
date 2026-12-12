// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1971: the data repository address is one setting (data_repo_url) whose default is today's AI data repository, only an
// https address without credentials is used, and the clone-data-repo handler passes exactly that address to git.

import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { DEFAULT_DATA_REPO_URL, resolveDataRepoUrl } from '../dataRepoUrl.js';

const h = vi.hoisted(() => ({ configured: undefined as unknown, execFile: vi.fn() }));
vi.mock('child_process', async (orig) => ({ ...(await orig<typeof import('child_process')>()), execFile: h.execFile }));
vi.mock('../fileIO.js', () => ({
  isDataAvailable: vi.fn(), getDataRootPath: vi.fn(), setDataRootPath: vi.fn(),
  loadDataConfig: () => ({ data_repo_url: h.configured }),
}));
vi.mock('../dataUpdateChecker.js', () => ({ checkForDataUpdates: vi.fn(), pullDataUpdates: vi.fn(), getChangedFiles: vi.fn(), getFileDiff: vi.fn() }));
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('electron', () => ({ app: { getPath: vi.fn(() => os.homedir()) }, ipcMain: { handle: vi.fn(), on: vi.fn() } }));

import { ipcMain } from 'electron';
import { registerDataRepoHandlers } from '../ipc/dataRepoHandlers.js';

const record = vi.fn();
beforeEach(() => { record.mockReset(); h.execFile.mockReset(); h.configured = undefined; setGlobalRecorder({ record } as unknown as FlightRecorder); });
afterEach(() => { clearGlobalRecorder(); });
const warns = () => record.mock.calls.filter(([e]) => e.level === 'warn').map(([e]) => String(e.message));

describe('resolveDataRepoUrl (t/1971)', () => {
  it('the default is the AI data repository, as the desktop has always cloned it', () => {
    expect(DEFAULT_DATA_REPO_URL).toBe('https://github.com/AI-Rosetta-Stone/ai-triad-data.git');
  });
  it.each([undefined, null, ''])('uses the default without a WARN when the setting is %j', (v) => {
    expect(resolveDataRepoUrl(v)).toBe(DEFAULT_DATA_REPO_URL);
    expect(warns()).toEqual([]);
  });
  it('uses a configured https address as written (trimmed)', () => {
    expect(resolveDataRepoUrl('  https://example.org/other/pack-data.git ')).toBe('https://example.org/other/pack-data.git');
    expect(warns()).toEqual([]);
  });
  it.each([
    ['an ssh address', 'git@github.com:x/y.git'],
    ['an http address', 'http://example.org/x.git'],
    ['a file address', 'file:///c:/repo'],
    ['an ext transport', 'ext::sh -c touch% /tmp/x'],
    ['an option', '--upload-pack=evil'],
    ['credentials', 'https://user:pw@example.org/x.git'],
    ['a number', 42],
    ['no host', 'https://'],
  ])('refuses %s: the default is used and a WARN says why', (_n, value) => {
    expect(resolveDataRepoUrl(value)).toBe(DEFAULT_DATA_REPO_URL);
    expect(warns()).toHaveLength(1);
    expect(warns()[0]).toContain('data_repo_url in .aitriad.json was not used');
  });
});

describe('clone-data-repo clones from the setting (t/1971)', () => {
  const clone = async (): Promise<string[]> => {
    h.execFile.mockImplementation((_cmd: string, _args: string[], _o: unknown, cb: (e: null, out: string, err: string) => void) => cb(null, 'ok', ''));
    registerDataRepoHandlers();
    const handler = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'clone-data-repo')![1];
    const target = path.join(os.homedir(), 'topicclone-test');
    const r = await handler({}, target) as { success: boolean };
    expect(r.success).toBe(true);
    return h.execFile.mock.calls[0][1] as string[];
  };
  it('passes the default address when nothing is configured', async () => {
    expect((await clone()).slice(0, 2)).toEqual(['clone', DEFAULT_DATA_REPO_URL]);
  });
  it('passes the configured https address', async () => {
    h.configured = 'https://example.org/other/pack-data.git';
    expect((await clone()).slice(0, 2)).toEqual(['clone', 'https://example.org/other/pack-data.git']);
  });
  it('falls back to the default for an address that is not https', async () => {
    h.configured = 'ext::sh -c evil';
    expect((await clone()).slice(0, 2)).toEqual(['clone', DEFAULT_DATA_REPO_URL]);
  });
});
