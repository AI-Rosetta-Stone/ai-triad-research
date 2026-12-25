// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3272: with another topic open, create-oped-set hands that topic to the op-ed code and takes its camps only.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi } from 'vitest';
import { ipcMain } from 'electron';

const served = vi.hoisted(() => ({ kind: 'pack', id: 'energy' }));
const spies = vi.hoisted(() => ({ spawn: vi.fn(), fetch: vi.fn(), generate: vi.fn(), adapter: vi.fn() }));

vi.mock('../servedTopic.js', () => ({
  servedTopic: () => ({ kind: served.kind, ctx: { id: served.id, campKeys: ['alpha', 'beta'] } }),
  assertTopicServed: () => { if (served.kind === 'refused') throw new Error('the manifest is not usable'); },
}));
vi.mock('child_process', () => ({ default: { spawn: spies.spawn }, spawn: spies.spawn }));
vi.mock('../../../../lib/url-fetch/fetchUrlForPrompt.js', () => ({ fetchUrlForPromptBinary: spies.fetch }));
vi.mock('../../../../lib/oped/generate.js', () => ({ generateOpEdSet: spies.generate }));
vi.mock('../electronAIAdapter.js', () => ({ makeElectronAIAdapter: spies.adapter }));
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }, dialog: {}, BrowserWindow: {}, app: { getPath: vi.fn(() => '/tmp') }, safeStorage: {},
}));
vi.mock('../opedIO.js', () => ({ saveOpEdSetTemp: vi.fn(), finalizeOpEdSet: vi.fn(), loadOpEdSet: vi.fn(), saveOpEdSet: vi.fn(), deleteOpEdSet: vi.fn(), listOpEdSets: vi.fn(() => []) }));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root', getDataRootPath: vi.fn(() => '/fake/data') }));

import { registerOpEdHandlers } from '../ipc/opedHandlers.js';

registerOpEdHandlers();
const create = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[0] === 'create-oped-set')![1] as (...a: unknown[]) => Promise<unknown>;
const ask = (voices: string[], url?: string) => create(
  { sender: { isDestroyed: () => false, send: vi.fn() } }, { topic: 'Grid storage', url, params: { wordCount: 600 }, voices },
);
/** The deps of the one generate call; the run then ends with no events. */
const depsOfRun = async (voices: string[]): Promise<{ topic?: { id: string } }> => {
  spies.generate.mockReset().mockImplementation(async function* () { /* no events */ });
  await ask(voices);
  return spies.generate.mock.calls[0][1];
};

describe('create-oped-set and the open topic (t/3272)', () => {
  it('gives the op-ed code the open topic', async () => {
    served.kind = 'pack';
    expect((await depsOfRun(['alpha'])).topic?.id).toBe('energy');
  });

  it('gives it none for the AI topic, which keeps the AI camps', async () => {
    served.kind = 'ai';
    expect((await depsOfRun(['accelerationist'])).topic).toBeUndefined();
  });

  it('refuses a camp the open topic does not have before anything is fetched or called', async () => {
    served.kind = 'pack';
    for (const spy of Object.values(spies)) spy.mockReset();
    await expect(ask(['accelerationist'], 'https://e.example/a')).rejects.toThrow('The request is invalid');
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });

  it('keeps the manifest\'s own error for a topic that was refused at start', async () => {
    served.kind = 'refused';
    for (const spy of Object.values(spies)) spy.mockReset();
    await expect(ask(['alpha'])).rejects.toThrow('the manifest is not usable');
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });
});
