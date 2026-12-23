// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/2948: uploaded brief templates were kept in the brief-exports container, which deletes after 30 days. They now live in user content only (the old
 * container held none at the recount after that release), and a template with no file is neither listed nor silently replaced by the default one.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveTemplate, listTemplates, loadTemplateBytes, deleteTemplate, type TemplateRecord } from '../storage/templateStore.js';
import { setBriefExportBackend, setUserContentBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const rec = (templateId: string, name: string): TemplateRecord => ({ templateId, name, size: 1, createdAt: '2026-12-23T00:00:00Z' });

describe('brief templates move from brief-exports to user content (t/2948)', () => {
  let root: string;
  let oldStore: FilesystemBackend;
  let userContent: FilesystemBackend;
  const dir = (side: 'old' | 'new'): string => path.join(root, side, 'users', 'u1', 'brief-templates');
  const has = (side: 'old' | 'new', id: string): boolean => fs.existsSync(path.join(dir(side), `template-${id}`, 'template.potx'));
  /** A template as the code before t/2948 left it. */
  function seedOld(...ids: string[]): void {
    for (const id of ids) {
      fs.mkdirSync(path.join(dir('old'), `template-${id}`), { recursive: true });
      fs.writeFileSync(path.join(dir('old'), `template-${id}`, 'template.potx'), Buffer.from([1]));
    }
    fs.writeFileSync(path.join(dir('old'), '_index.json'), JSON.stringify(ids.map((id) => rec(id, `old ${id}`))));
  }

  // The two stores use the SAME file names, as the two containers do in Azure: this pair maps each to its own directory.
  const sided = (side: 'old' | 'new'): StorageBackend => {
    const inner = new FilesystemBackend({ root: path.join(root, side) });
    const move = (p: string): string => path.join(root, side, path.relative(path.join(root, 'data'), p));
    return new Proxy(inner, { get: (t, k) => {
      const fn = Reflect.get(t, k) as unknown;
      return typeof fn === 'function' ? (p: string, ...rest: unknown[]) => (fn as (...a: unknown[]) => unknown).call(t, move(p), ...rest) : fn;
    } }) as unknown as StorageBackend;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2948-'));
    process.env.AI_TRIAD_DATA_ROOT = path.join(root, 'data');
    oldStore = sided('old') as unknown as FilesystemBackend;
    userContent = sided('new') as unknown as FilesystemBackend;
    setBriefExportBackend(oldStore);
    setUserContentBackend(userContent);
  });
  afterEach(() => {
    delete process.env.AI_TRIAD_DATA_ROOT;
    setBriefExportBackend(undefined as unknown as StorageBackend);
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('saves to user content and never to the old container', async () => {
    await saveTemplate(rec('t1', 'one'), Buffer.from([7]));
    expect(has('new', 't1')).toBe(true);
    expect(fs.existsSync(dir('old'))).toBe(false);
  });

  it('does not read the old container', async () => {
    seedOld('a');
    await saveTemplate(rec('b', 'new b'), Buffer.from([2]));
    expect((await listTemplates()).map((t) => t.templateId)).toEqual(['b']);
    await expect(loadTemplateBytes('a')).rejects.toThrow('was not found');
  });

  it('delete removes the template from the list and the store', async () => {
    await saveTemplate(rec('a', 'a'), Buffer.from([1]));
    await saveTemplate(rec('b', 'b'), Buffer.from([2]));
    await deleteTemplate('a');
    expect([has('new', 'a'), has('new', 'b')]).toEqual([false, true]);
    expect((await listTemplates()).map((t) => t.templateId)).toEqual(['b']);
  });

  it('hides a listed template whose file is gone, and refuses to load it rather than use the default', async () => {
    await saveTemplate(rec('gone', 'gone'), Buffer.from([1]));
    await saveTemplate(rec('kept', 'kept'), Buffer.from([1]));
    fs.rmSync(path.join(dir('new'), 'template-gone'), { recursive: true });
    expect((await listTemplates()).map((t) => t.templateId)).toEqual(['kept']);
    await expect(loadTemplateBytes('gone')).rejects.toThrow('was not found');
  });
});
