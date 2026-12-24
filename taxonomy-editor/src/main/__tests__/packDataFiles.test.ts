// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3217: a topic folder made by someone else can't point the app's reads at the rest of the computer.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDataFiles } from '../packDataFiles.js';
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

  it('refuses a path outside the data root for a pack, and reads it for the built-in topic', () => {
    const other = path.join(outside, 'secret.json');
    expect(() => files(true).read(other)).toThrow(/outside the topic folder/);
    expect(files(false).read(other).toString()).toBe('{}');
  });
});
