// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/3188: a topic folder made elsewhere can hold links. The local server must not follow one out of the folder or into `.git`. */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { readDataFile } from '../storage/readDataFile.js';

let tmp: string;
let root: string;
let outside: string;
let backend: FilesystemBackend;
let savedRoot: string | undefined;

/** A directory junction needs no privilege on Windows. */
const link = (target: string, at: string): Promise<void> => fs.symlink(target, at, process.platform === 'win32' ? 'junction' : 'dir');
const codeOf = (p: Promise<unknown>): Promise<string | undefined> => p.then(() => 'no error', (e: { code?: string }) => e.code);

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-links-'));
  root = path.join(tmp, 'pack');
  outside = path.join(tmp, 'outside');
  await fs.mkdir(path.join(root, '.git'), { recursive: true });
  await fs.mkdir(path.join(root, 'data'));
  await fs.mkdir(outside);
  await fs.writeFile(path.join(root, '.git', 'config'), 'secret');
  await fs.writeFile(path.join(root, 'data', 'ok.json'), '{"ok":1}');
  await fs.writeFile(path.join(outside, 'private.json'), 'private');
  await link(outside, path.join(root, 'escape'));
  await link(path.join(root, '.git'), path.join(root, 'hidden'));
  await link(path.join(root, 'data'), path.join(root, 'alias'));
  backend = new FilesystemBackend({ root });
  savedRoot = process.env.AI_TRIAD_DATA_ROOT;
  process.env.AI_TRIAD_DATA_ROOT = root;
});

afterEach(async () => {
  if (savedRoot === undefined) delete process.env.AI_TRIAD_DATA_ROOT;
  else process.env.AI_TRIAD_DATA_ROOT = savedRoot;
  await fs.rm(tmp, { recursive: true, force: true });
});

const GIT_PATHS = ['.git/config', 'data/../.git/config', 'hidden/config', '.git', 'hidden'];

describe('FilesystemBackend: .git is refused (t/3188)', () => {
  it.each(GIT_PATHS)('refuses every read, list and existence check of %s', async (p) => {
    const calls = [backend.readFile(p), backend.readBinaryFile(p), backend.getBinaryFileSize(p), backend.listDirectory(p), backend.fileExists(p)];
    expect(await Promise.all(calls.map(codeOf))).toEqual(calls.map(() => 'PATH_OUTSIDE_ROOT'));
  });

  it('refuses writes and deletes, including a new file through a link and a .git that does not exist yet', async () => {
    for (const p of ['.git/new', 'hidden/new', 'data/.git/config']) {
      expect(await codeOf(backend.writeFile(p, 'x'))).toBe('PATH_OUTSIDE_ROOT');
      expect(await codeOf(backend.writeFileIfAbsent(p, 'x'))).toBe('PATH_OUTSIDE_ROOT');
    }
    expect(await codeOf(backend.deleteFile('hidden/config'))).toBe('PATH_OUTSIDE_ROOT');
    expect(await fs.readdir(path.join(root, '.git'))).toEqual(['config']);
  });

  it('still reads ordinary files, a link that stays inside, and names that only look like .git', async () => {
    expect(await backend.readFile('data/ok.json')).toBe('{"ok":1}');
    expect(await backend.readFile('alias/ok.json')).toBe('{"ok":1}');
    await backend.writeFile('.gitignore', 'x');
    expect(await backend.readFile('.gitignore')).toBe('x');
    expect(await backend.listDirectory(root)).toContain('data');
  });
});

describe('FilesystemBackend saves: a link planted under a temporary name is not written through (t/3318)', () => {
  const victim = (): string => path.join(outside, 'private.json');
  const saves: Array<[string, () => Promise<unknown>]> = [
    ['writeFile', () => backend.writeFile('data/ok.json', 'new')],
    ['writeBinaryFile', () => backend.writeBinaryFile('data/ok.json', Buffer.from('new'))],
  ];
  const expectSaved = async (): Promise<void> => {
    expect(await fs.readFile(victim(), 'utf-8')).toBe('private');
    expect(await fs.readFile(path.join(root, 'data', 'ok.json'), 'utf-8')).toBe('new');
  };

  // A hard link needs no privilege on any platform.
  it.each(saves)('%s leaves the target of a hard link at <file>.tmp unchanged', async (_name, save) => {
    await fs.link(victim(), path.join(root, 'data', 'ok.json.tmp'));
    await save();
    await expectSaved();
  });

  // File symlinks need developer mode on Windows; CI (Linux) runs this.
  it.skipIf(process.platform === 'win32').each(saves)('%s leaves the target of a symbolic link at <file>.tmp unchanged', async (_name, save) => {
    await fs.symlink(victim(), path.join(root, 'data', 'ok.json.tmp'));
    await save();
    await expectSaved();
  });

  it('leaves no temporary file behind, after a save or a failed one', async () => {
    await backend.writeFile('data/ok.json', 'new');
    await fs.mkdir(path.join(root, 'data', 'dir.json'));
    await expect(backend.writeFile('data/dir.json', 'x')).rejects.toThrow();
    expect((await fs.readdir(path.join(root, 'data'))).sort()).toEqual(['dir.json', 'ok.json']);
  }, 15_000);
});

describe('readDataFile large files: the real path is checked (t/3188)', () => {
  it.each([['escape/private.json', 'pack_path_escapes'], ['hidden/config', 'pack_path_forbidden'], ['.git/config', 'pack_path_forbidden']])('refuses %s', async (p, code) => {
    expect(await codeOf(readDataFile(p, { largeFile: true }))).toBe(code);
  });

  it('reads an ordinary file and one through a link that stays inside', async () => {
    expect((await readDataFile('data/ok.json', { largeFile: true })).toString()).toBe('{"ok":1}');
    expect((await readDataFile('alias/ok.json', { largeFile: true })).toString()).toBe('{"ok":1}');
  });

  it('reports a missing file as not found', async () => {
    await expect(readDataFile('data/none.json', { largeFile: true })).rejects.toThrow(/File not found/);
  });
});
