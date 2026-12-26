// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3478: the exported Markdown heads each voice with the camp's name, for the AI topic and for another one.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { describe, it, expect, vi } from 'vitest';
import { ipcMain } from 'electron';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const open = vi.hoisted(() => ({ ctx: undefined as unknown }));
const written = vi.hoisted(() => vi.fn());
const set = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('../servedTopic.js', () => ({ servedTopic: () => ({ kind: 'pack', ctx: open.ctx }), assertTopicServed: () => {} }));
vi.mock('fs', async (original) => {
  const real = (await original<typeof import('fs')>()).default;
  return { default: { ...real, writeFileSync: written }, writeFileSync: written };
});
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() }, app: { getPath: vi.fn(() => '/tmp') }, safeStorage: {},
  dialog: { showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: '/out/oped.md' })) }, BrowserWindow: { fromWebContents: () => ({}) },
}));
vi.mock('../opedIO.js', () => ({ saveOpEdSetTemp: vi.fn(), finalizeOpEdSet: vi.fn(), loadOpEdSet: () => set.value, saveOpEdSet: vi.fn(), deleteOpEdSet: vi.fn(), listOpEdSets: vi.fn(() => []) }));
vi.mock('../fileIO.js', () => ({ PROJECT_ROOT: '/fake/root', getDataRootPath: vi.fn(() => '/fake/data'), resolveDataPath: vi.fn(() => '/fake/data') }));

import { registerOpEdHandlers } from '../ipc/opedHandlers.js';

registerOpEdHandlers();
const handler = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[0] === 'export-oped-set')![1] as (...a: unknown[]) => Promise<unknown>;

const exported = async (done: string, failed: string): Promise<string> => {
  set.value = {
    set_id: 's1', topic: 'Grid storage', created_at: '2026-12-26T00:00:00Z',
    opeds: [
      { pov: done, status: 'complete', headline: 'H', body: 'B', grounding: [{ label: 'An idea', pov: done, how_reflected: 'used' }] },
      { pov: failed, status: 'failed' },
    ],
  };
  written.mockReset();
  await handler({ sender: {} }, 's1');
  return written.mock.calls[0][1] as string;
};

describe('export-oped-set names each camp (t/3478)', () => {
  it('uses the AI camps\' names', async () => {
    open.ctx = BUILTIN_AI_CONTEXT;
    const md = await exported('accelerationist', 'safetyist');
    expect(md).toContain('## Accelerationist\n');
    expect(md).toContain('## Safetyist — failed');
    expect(md).toContain('- An idea (Accelerationist): used');
  });

  it('names a camp that an older set stored as its short code', async () => {
    open.ctx = BUILTIN_AI_CONTEXT;
    const md = await exported('acc', 'skp');
    expect(md).toContain('## Accelerationist\n');
    expect(md).toContain('## Skeptic — failed');
    expect(md).toContain('- An idea (Accelerationist): used');
  });

  it('uses the open topic\'s names, and keeps a key the topic does not have', async () => {
    const names: Record<string, string> = { builder: 'Grid builder' };
    open.ctx = { campByKey: (key: string) => (names[key] ? { label: names[key] } : undefined), campByPrefix: () => undefined };
    const md = await exported('builder', 'gone');
    expect(md).toContain('## Grid builder\n');
    expect(md).toContain('## gone — failed');
  });
});
