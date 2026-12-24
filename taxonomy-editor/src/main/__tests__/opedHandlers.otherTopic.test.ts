// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3293: with another topic open, create-oped-set refuses before any source is fetched and before any AI call.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi } from 'vitest';
import { ipcMain } from 'electron';

const served = vi.hoisted(() => ({ kind: 'pack', id: 'energy' }));
const spies = vi.hoisted(() => ({ spawn: vi.fn(), fetch: vi.fn(), generate: vi.fn(), adapter: vi.fn() }));

vi.mock('../servedTopic.js', () => ({
  servedTopic: () => ({ kind: served.kind, ctx: { id: served.id } }),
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
const ask = () => create({ sender: { isDestroyed: () => false, send: vi.fn() } }, { topic: '', url: 'https://e.example/a', params: { wordCount: 600 }, voices: ['accelerationist'] });

describe('create-oped-set on a topic other than AI (t/3293)', () => {
  it('refuses with a plain message, and fetches and calls nothing', async () => {
    served.kind = 'pack';
    await expect(ask()).rejects.toMatchObject({ problem: 'Op-eds can only be written on the AI topic for now.', nextSteps: ['Open the AI topic to write an op-ed.'] });
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });

  it('keeps the manifest\'s own error for a topic that was refused at start', async () => {
    served.kind = 'refused';
    await expect(ask()).rejects.toThrow('the manifest is not usable');
    for (const spy of Object.values(spies)) expect(spy).not.toHaveBeenCalled();
  });
});
