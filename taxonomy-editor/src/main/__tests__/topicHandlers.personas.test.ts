// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2751: 'get-topic-personas' answers the personas of the pack at the data root; the AI topic falls back with a WARN, another pack never does.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ root: '', handlers: new Map<string, () => Promise<unknown>>() }));
vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: () => Promise<unknown>) => { h.handlers.set(ch, fn); } } }));
vi.mock('../fileIO.js', () => ({ getDataRootPath: () => h.root }));

import { registerTopicHandlers } from '../ipc/topicHandlers.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'personas-'));
const tfs = guardedFs(base);
const fixture = path.resolve(import.meta.dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-b');
afterAll(() => { tfs.rmSync(base, { recursive: true, force: true }); });

function root(name: string, manifest?: string): string {
  const dir = path.join(base, name);
  tfs.mkdirSync(dir, { recursive: true });
  if (manifest !== undefined) tfs.writeFileSync(path.join(dir, 'topic.json'), manifest, 'utf-8');
  return dir;
}
const ask = async (dir: string): Promise<Record<string, any>> => { h.root = dir; return await h.handlers.get('get-topic-personas')!() as Record<string, any>; };
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
const aiCamps = BUILTIN_AI_MANIFEST.camps.map(c => c.key).sort();

beforeEach(() => { warn.mockClear(); h.handlers.clear(); registerTopicHandlers(); });

describe('get-topic-personas (t/2751)', () => {
  it('answers a fixture pack’s own personas', async () => {
    const pack = JSON.parse(fs.readFileSync(path.join(fixture, 'topic.json'), 'utf-8'));
    const answer = await ask(fixture);
    expect(answer.error).toBeUndefined();
    expect(answer.id).toBe(pack.topic.id);
    expect(answer.personas.source).toBe('pack');
    expect(Object.keys(answer.personas.defaults).sort()).toEqual(pack.camps.map((c: { key: string }) => c.key).sort());
    expect(Object.keys(answer.personas.files).sort()).toEqual(Object.keys(answer.personas.defaults).sort());
    expect(answer.behaviourRevision).toBeTruthy();
    expect(answer.wording).toBeTypeOf('object');
  });

  it.each([['a manifest and no persona files', JSON.stringify(BUILTIN_AI_MANIFEST)], ['no manifest', undefined]])(
    'gives the AI topic the fallback personas, with a WARN, for %s', async (_name, manifest) => {
      const answer = await ask(root(`ai-${manifest === undefined ? 'none' : 'manifest'}`, manifest));
      expect(answer.personas.source).toBe('builtin-ai-fallback');
      expect(Object.keys(answer.personas.defaults).sort()).toEqual(aiCamps);
      expect(warn).toHaveBeenCalled();
    });

  it('answers the resolver’s code for another pack without its persona files, never the AI personas', async () => {
    const answer = await ask(root('bare', fs.readFileSync(path.join(fixture, 'topic.json'), 'utf-8')));
    expect(answer.personas).toBeUndefined();
    expect(answer.error.code).toMatch(/^persona_/);
  });

  it('answers an error for a broken manifest', async () => {
    const answer = await ask(root('broken', '{ nope'));
    expect(answer.error.code).toBe('manifest_not_object');
  });
});
