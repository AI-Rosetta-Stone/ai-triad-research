// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3047: 'get-open-topic' answers the pack at the data root, says when there is no manifest, and never puts the AI topic in place of a broken one.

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

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'opentopic-'));
const tfs = guardedFs(base);
const fixture = path.resolve(import.meta.dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-b');
afterAll(() => { tfs.rmSync(base, { recursive: true, force: true }); });

/** A fresh root holding `manifest` as topic.json, or nothing. */
function root(name: string, manifest?: string): string {
  const dir = path.join(base, name);
  tfs.mkdirSync(dir, { recursive: true });
  if (manifest !== undefined) tfs.writeFileSync(path.join(dir, 'topic.json'), manifest, 'utf-8');
  return dir;
}
const ask = async (dir: string): Promise<Record<string, any>> => { h.root = dir; return await h.handlers.get('get-open-topic')!() as Record<string, any>; };
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => { warn.mockClear(); h.handlers.clear(); registerTopicHandlers(); });

describe('get-open-topic (t/3047)', () => {
  it('answers a pack’s own manifest and page copy, then another root’s on the next call', async () => {
    const pack = JSON.parse(fs.readFileSync(path.join(fixture, 'topic.json'), 'utf-8'));
    const answer = await ask(fixture);
    expect(answer.id).toBe(pack.topic.id);
    expect(answer.manifest.name).toBe(pack.topic.name);
    expect(answer.manifest.camps.map((c: { key: string }) => c.key)).toEqual(pack.camps.map((c: { key: string }) => c.key));
    expect(answer.slots).toBeTypeOf('object');

    const ai = await ask(root('ai', JSON.stringify(BUILTIN_AI_MANIFEST)));
    expect(ai.id).toBe(BUILTIN_AI_MANIFEST.topic.id);
    expect(ai.manifest.name).toBe(BUILTIN_AI_MANIFEST.topic.name);
  });

  it('says there is no manifest, with one WARN', async () => {
    expect(await ask(root('empty'))).toEqual({ noManifest: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['not JSON', '{ nope', 'manifest_not_object'],
    ['refused by the validator', '{"topic":{}}', undefined],
  ])('answers an error for a manifest that is %s, never the AI topic', async (_name, text, code) => {
    const dir = root(`bad-${text.length}`, text);
    const answer = await ask(dir);
    expect(answer.id).toBeUndefined();
    expect(answer.error.file).toBe(path.join(dir, 'topic.json'));
    if (code) expect(answer.error.code).toBe(code);
    expect(answer.error.code).not.toBe('topic_manifest_unavailable');
    expect(answer.error.message).toContain(answer.error.code);
  });
});
