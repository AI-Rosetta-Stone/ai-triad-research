// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/2948: uploaded brief templates were kept in the brief-exports container, which deletes after 30 days. They now live in user content, the old copy is still
 * read until the one-time copy has run, DELETE clears both, and a template with no file is neither listed nor silently replaced by the default one.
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

  it('still lists and loads a template that is only in the old container, alongside a new one', async () => {
    seedOld('a');
    await saveTemplate(rec('b', 'new b'), Buffer.from([2]));
    expect((await listTemplates()).map((t) => t.templateId).sort()).toEqual(['a', 'b']);
    expect(await loadTemplateBytes('a')).toEqual(Buffer.from([1]));
  });

  it('delete removes both copies, so the template does not come back', async () => {
    seedOld('a', 'b');
    await saveTemplate(rec('a', 'new a'), Buffer.from([2]));
    await deleteTemplate('a');
    expect([has('old', 'a'), has('new', 'a')]).toEqual([false, false]);
    expect((await listTemplates()).map((t) => t.templateId)).toEqual(['b']);
    await expect(loadTemplateBytes('a')).rejects.toThrow('was not found');
  });

  it('hides a listed template whose file is gone, and refuses to load it rather than use the default', async () => {
    seedOld('gone', 'kept');
    fs.rmSync(path.join(dir('old'), 'template-gone'), { recursive: true });
    expect((await listTemplates()).map((t) => t.templateId)).toEqual(['kept']);
    await expect(loadTemplateBytes('gone')).rejects.toThrow('was not found');
  });
});
