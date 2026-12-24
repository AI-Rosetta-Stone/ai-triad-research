// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3217: debate files go through the safe path, and a save a lock keeps refusing is not lost (t/1627).

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDebateFiles, writeHeldFile } from '../debateFiles.js';
import { createDesktopLeadImageStore } from '../leadImageStore.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

vi.mock('../../../../lib/debate/lockHolder.js', () => ({ recordLockHolder: () => 'MsMpEng.exe (pid 1)' }));

let root = '';
let outside = '';
let debates = '';
let inRoot: ReturnType<typeof guardedFs>;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'debatefiles-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'debatefiles-out-'));
  debates = path.join(root, 'debates');
  inRoot = guardedFs(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  inRoot.rmSync(root, { recursive: true, force: true });
  guardedFs(outside).rmSync(outside, { recursive: true, force: true });
});

const held = (): NodeJS.ErrnoException => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });

describe('debate files (t/3217)', () => {
  it('refuses to read, write or list a debates folder that links outside the data root', () => {
    guardedFs(outside).writeFileSync(path.join(outside, 'debate-a.json'), '{}');
    fs.symlinkSync(outside, debates, 'junction');
    const files = createDebateFiles(debates);
    expect(() => files.read(path.join(debates, 'debate-a.json'))).toThrow(/outside the topic folder/);
    expect(() => files.list(debates)).toThrow(/outside the topic folder/);
    expect(() => writeHeldFile(files, path.join(debates, 'debate-a.json'), 'new')).toThrow(/link/);
    expect(() => files.remove(path.join(debates, 'debate-a.json'))).toThrow(/link/);
    expect(fs.readFileSync(path.join(outside, 'debate-a.json'), 'utf-8')).toBe('{}');
  });

  it('does not read a lead image through a debates folder that links out', async () => {
    guardedFs(outside).writeFileSync(path.join(outside, 'debate-a.lead.png'), 'x');
    fs.symlinkSync(outside, debates, 'junction');
    await expect(createDesktopLeadImageStore(debates).read('debate-a.lead.png', 100)).rejects.toThrow(/outside the topic folder/);
  });

  it('writes, and removes an earlier failed save copy', () => {
    const file = path.join(debates, 'debate-a.json');
    inRoot.mkdirSync(debates);
    inRoot.writeFileSync(`${file}.tmp`, 'older');
    writeHeldFile(createDebateFiles(debates), file, 'new');
    expect(fs.readFileSync(file, 'utf-8')).toBe('new');
    expect(fs.readdirSync(debates)).toEqual(['debate-a.json']);
  });

  it('keeps the new content at <file>.tmp and names the holder when every try is refused', () => {
    const file = path.join(debates, 'debate-a.json');
    inRoot.mkdirSync(debates);
    inRoot.writeFileSync(file, 'old');
    vi.spyOn(Atomics, 'wait').mockReturnValue('ok');
    let clock = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (clock += 200));
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === fs.realpathSync.native(file)) throw held();
      rename(from, to);
    });
    expect(() => writeHeldFile(createDebateFiles(debates), file, 'new')).toThrow(/held by MsMpEng\.exe \(pid 1\)/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('old');
    expect(fs.readFileSync(`${file}.tmp`, 'utf-8')).toBe('new');
    expect(fs.readdirSync(debates).sort()).toEqual(['debate-a.json', 'debate-a.json.tmp']);
  });
});
