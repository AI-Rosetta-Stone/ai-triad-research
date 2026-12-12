// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1971: the data repository address is one setting (data_repo_url) whose default is today's AI data repository, only an
// https address without credentials is used, and the clone-data-repo handler passes exactly that address to git.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearGlobalRecorder, setGlobalRecorder, type FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { DEFAULT_DATA_REPO_URL, gitCloneArgs, gitCloneEnv, resolveDataRepoUrl } from '../dataRepoUrl.js';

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
  it('uses a configured https address as PARSED (trimmed, normalised), so git gets exactly what was validated', () => {
    expect(resolveDataRepoUrl('  https://example.org/other/pack-data.git ')).toBe('https://example.org/other/pack-data.git');
    expect(resolveDataRepoUrl('HTTPS://Example.ORG:443/a b/pack.git')).toBe('https://example.org/a%20b/pack.git');
  });
  it('a configured address WARNs once with the host only, never the path; the default does not WARN', () => {
    resolveDataRepoUrl('https://example.org/private/team-secret/pack-data.git');
    expect(warns()).toHaveLength(1);
    expect(warns()[0]).toContain('example.org');
    expect(warns()[0]).not.toContain('team-secret');
    record.mockReset();
    resolveDataRepoUrl(DEFAULT_DATA_REPO_URL);
    expect(warns()).toEqual([]);
  });
  it('refuses the parser-differential address https://github.com\@evil.example/x.git', () => {
    expect(resolveDataRepoUrl('https://github.com\@evil.example/x.git')).toBe(DEFAULT_DATA_REPO_URL);
  });
  it.each([
    ['an ssh address', 'git@github.com:x/y.git'],
    ['an http address', 'http://example.org/x.git'],
    ['a file address', 'file:///c:/repo'],
    ['an ext transport', 'ext::sh -c touch% /tmp/x'],
    ['an option', '--upload-pack=evil'],
    ['credentials', 'https://user:pw@example.org/x.git'],
    ['a user name alone', 'https://user@example.org/x.git'],
    ['a password alone', 'https://:secret@example.org/x.git'],
    ['a number', 42],
    ['no host', 'https://'],
  ])('refuses %s: the default is used and a WARN says why', (_n, value) => {
    expect(resolveDataRepoUrl(value)).toBe(DEFAULT_DATA_REPO_URL);
    expect(warns()).toHaveLength(1);
    expect(warns()[0]).toContain('data_repo_url in .aitriad.json was not used');
    expect(warns()[0]).not.toContain('pw');
  });
});

describe('the git invocation (t/1971, Security)', () => {
  it('ends option parsing before the address and allows only https for the clone and anything it follows', () => {
    expect(gitCloneArgs('https://example.org/x.git', '/t/dir')).toEqual(['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', 'clone', '--', 'https://example.org/x.git', '/t/dir']);
  });
  it('the child never waits for a terminal prompt', () => {
    expect(gitCloneEnv({ PATH: 'p' })).toEqual({ PATH: 'p', GIT_TERMINAL_PROMPT: '0' });
  });
});

describe('no tracked .aitriad.json redirects the clone (t/1971, Security)', () => {
  it.each(['.aitriad.json', 'deploy/azure/test-data/.aitriad.json', 'operations/devops/cohesion/config/aitriad.json'])('%s has no data_repo_url, or the default', (rel) => {
    const file = path.join(__dirname, '..', '..', '..', '..', rel);
    const cfg = JSON.parse(fs.readFileSync(file, 'utf-8')) as { data_repo_url?: string };
    expect([undefined, DEFAULT_DATA_REPO_URL]).toContain(cfg.data_repo_url);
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
    expect((h.execFile.mock.calls[0][2] as { env: Record<string, string> }).env.GIT_TERMINAL_PROMPT).toBe('0');
    return h.execFile.mock.calls[0][1] as string[];
  };
  it('passes the default address when nothing is configured', async () => {
    expect((await clone()).slice(4, 7)).toEqual(['clone', '--', DEFAULT_DATA_REPO_URL]);
  });
  it('passes the configured https address', async () => {
    h.configured = 'https://example.org/other/pack-data.git';
    expect((await clone()).slice(4, 7)).toEqual(['clone', '--', 'https://example.org/other/pack-data.git']);
  });
  it('a failed clone resolves {success:false} with the ActionableError text (the renderer contract is unchanged)', async () => {
    h.execFile.mockImplementation((_c: string, _a: string[], _o: unknown, cb: (e: Error, out: string, err: string) => void) => cb(new Error('Command failed'), '', 'fatal: could not read Username for https://x: terminal prompts disabled'));
    registerDataRepoHandlers();
    const handler = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'clone-data-repo')![1];
    const r = await handler({}, path.join(os.homedir(), 'topicclone-test')) as { success: boolean; message: string };
    expect(r.success).toBe(false);
    expect(r.message).toBe([
      'the repository asked for a login, which the app cannot answer: fatal: could not read Username for https://x: terminal prompts disabled.',
      'Check the address (data_repo_url in .aitriad.json, or the default) and that the repository is public',
      'For a private repository, clone it yourself with git and pick the folder as the data root',
    ].join(' '));
  });
  it('a failed clone of another kind joins the problem and the retry step with ". "', async () => {
    h.execFile.mockImplementation((_c: string, _a: string[], _o: unknown, cb: (e: Error, out: string, err: string) => void) => cb(new Error('Command failed'), '', 'fatal: no route'));
    registerDataRepoHandlers();
    const handler = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'clone-data-repo')![1];
    const r = await handler({}, path.join(os.homedir(), 'topicclone-test')) as { success: boolean; message: string };
    expect(r).toEqual({ success: false, message: 'fatal: no route. Check the network connection and the target folder, then retry' });
  });
  it.each([['', 'Cloned successfully'], ['Cloning into x...', 'Cloning into x...']])('a successful clone with stdout %j answers %j', async (stdout, message) => {
    h.execFile.mockImplementation((_c: string, _a: string[], _o: unknown, cb: (e: null, out: string, err: string) => void) => cb(null, stdout, ''));
    registerDataRepoHandlers();
    const handler = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'clone-data-repo')![1];
    expect(await handler({}, path.join(os.homedir(), 'topicclone-test'))).toEqual({ success: true, message });
  });
  it('falls back to the default for an address that is not https', async () => {
    h.configured = 'ext::sh -c evil';
    expect((await clone()).slice(4, 7)).toEqual(['clone', '--', DEFAULT_DATA_REPO_URL]);
  });
});
