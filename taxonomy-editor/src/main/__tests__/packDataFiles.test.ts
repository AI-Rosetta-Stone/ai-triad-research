// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3217: a topic folder made by someone else can't point the app's reads at the rest of the computer.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { assertNotLink, createDataFiles, folderFiles, isInside } from '../packDataFiles.js';
import { followDuplicateOf } from '../duplicateOfHop.js';
import { readSourceCard } from '../sourceCard.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-data-files-'));
const tfs = guardedFs(temp);
const root = path.join(temp, 'pack');
const outside = path.join(temp, 'outside');
const files = (isPack: boolean) => createDataFiles({ root: () => root, isPack: () => isPack });

beforeAll(() => {
  tfs.mkdirSync(path.join(root, 'taxonomy'), { recursive: true });
  tfs.mkdirSync(outside, { recursive: true });
  tfs.writeFileSync(path.join(root, 'taxonomy', 'a.json'), '{"a":1}');
  tfs.writeFileSync(path.join(outside, 'secret.json'), '{}');
  // A junction needs no rights on Windows; elsewhere the type is ignored. Both ends are under the temp folder.
  fs.symlinkSync(outside, path.join(root, 'linked'), 'junction');
});
afterAll(() => tfs.rmSync(temp, { recursive: true, force: true }));

describe('createDataFiles', () => {
  it('reads a file of the topic, and says a missing one is missing', () => {
    expect(files(true).read(path.join(root, 'taxonomy', 'a.json')).toString()).toBe('{"a":1}');
    const missing = path.join(root, 'taxonomy', 'none.json');
    expect(files(true).exists(missing)).toBe(false);
    expect(() => files(true).read(missing)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('lists a folder, says null for none, and will not list through a link', () => {
    expect(files(true).list(path.join(root, 'taxonomy'))).toEqual(['a.json']);
    expect(files(true).list(path.join(root, 'none'))).toBeNull();
    expect(() => files(true).list(path.join(root, 'linked'))).toThrow(/outside the topic folder/);
  });

  it('refuses a link that leaves the topic folder, for every topic', () => {
    for (const isPack of [true, false]) {
      expect(() => files(isPack).read(path.join(root, 'linked', 'secret.json'))).toThrow(/outside the topic folder/);
      expect(() => files(isPack).exists(path.join(root, 'linked', 'secret.json'))).toThrow(/outside the topic folder/);
    }
  });

  const rename = (from: string, to: string) => tfs.renameSync(from, to);

  it('writes a file, making its folder, through the given rename', () => {
    const target = path.join(root, 'taxonomy', 'new', 'b.json');
    const moves: string[] = [];
    files(true).write(target, '{"b":2}', (from, to) => { moves.push(to); rename(from, to); });
    expect(fs.readFileSync(target, 'utf-8')).toBe('{"b":2}');
    expect(moves).toHaveLength(1);
    expect(fs.readdirSync(path.dirname(target))).toEqual(['b.json']);
  });

  it('writes nothing through a link, and nothing outside the data root for a pack', () => {
    expect(() => files(false).write(path.join(root, 'linked', 'secret.json'), 'x', rename)).toThrow(/link/);
    expect(() => files(true).write(path.join(outside, 'secret.json'), 'x', rename)).toThrow(/outside the topic folder/);
    expect(fs.readFileSync(path.join(outside, 'secret.json'), 'utf-8')).toBe('{}');
  });

  it('refuses a path outside the data root for a pack, and reads it for the built-in topic', () => {
    const other = path.join(outside, 'secret.json');
    expect(() => files(true).read(other)).toThrow(/outside the topic folder/);
    expect(files(false).read(other).toString()).toBe('{}');
  });
});

describe('a sources folder is its own root (t/3217)', () => {
  it('does not read a document folder that links out of it', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sources-link-'));
    const guarded = guardedFs(base);
    const sources = path.join(base, 'sources');
    const elsewhere = path.join(base, 'elsewhere');
    guarded.mkdirSync(sources);
    guarded.mkdirSync(elsewhere);
    guarded.writeFileSync(path.join(elsewhere, 'metadata.json'), '{"title":"private","duplicate_of":"other"}');
    guarded.mkdirSync(path.join(sources, 'other'));
    guarded.writeFileSync(path.join(sources, 'other', 'metadata.json'), '{}');
    fs.symlinkSync(elsewhere, path.join(sources, 'doc'), 'junction');
    expect(() => folderFiles(sources).read(path.join(sources, 'doc', 'metadata.json'))).toThrow(/outside the topic folder/);
    expect(readSourceCard(sources, 'doc')).toEqual({ available: false });
    expect(followDuplicateOf(sources, 'doc')).toEqual({ id: 'doc' }); // the linked file's mark is not read
    guarded.rmSync(base, { recursive: true, force: true });
  });
});

describe('isInside (t/3217)', () => {
  it('counts a folder on another drive as outside, as a sources folder named by AI_TRIAD_SOURCES_ROOT can be', () => {
    expect(isInside('C:\\data\\pack', 'D:\\sources', path.win32)).toBe(false);
    expect(isInside('C:\\data\\pack', 'C:\\data\\sources', path.win32)).toBe(false);
    expect(isInside('C:\\data\\pack', 'C:\\data\\pack\\sources', path.win32)).toBe(true);
    expect(isInside('/data/pack', '/data/pack/..hidden', path.posix)).toBe(true);
  });
});

describe('assertNotLink (t/3217)', () => {
  it('refuses a log that is a link, and allows a plain or missing file', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'log-link-'));
    const guarded = guardedFs(base);
    const plain = path.join(base, 'plain.jsonl');
    const linked = path.join(base, 'linked.jsonl');
    guarded.writeFileSync(plain, '');
    guarded.mkdirSync(path.join(base, 'elsewhere'));
    fs.symlinkSync(path.join(base, 'elsewhere'), linked, 'junction');
    expect(() => assertNotLink(plain)).not.toThrow();
    expect(() => assertNotLink(path.join(base, 'missing.jsonl'))).not.toThrow();
    expect(() => assertNotLink(linked)).toThrow(/is a link/);
    guarded.rmSync(base, { recursive: true, force: true });
  });
});
