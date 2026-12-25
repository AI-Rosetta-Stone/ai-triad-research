// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3328: the one conflicts.json of a new topic is changed under conflicts.lock, and is never replaced when it cannot be read.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const H = vi.hoisted(() => ({ root: '' }));
vi.mock('../fileIO.js', async () => {
  const { createDataFiles } = await import('../packDataFiles.js');
  return {
    dataFiles: createDataFiles({ root: () => H.root, isPack: () => true }),
    writeStringAtomic: (file: string, text: string) => { tfs.writeFileSync(file, text, 'utf-8'); },
  };
});

import { updateConflictStore, withConflictLock, type Conflict } from '../conflictStore.js';

H.root = fs.mkdtempSync(path.join(os.tmpdir(), 'conflict-store-'));
const tfs = guardedFs(H.root);
const dir = path.join(H.root, 'conflicts');
const file = path.join(dir, 'conflicts.json');
const lock = path.join(dir, 'conflicts.lock');
const read = (): Record<string, unknown> & { conflicts: Conflict[] } => JSON.parse(fs.readFileSync(file, 'utf-8'));
const add = (id: string): Promise<boolean> => updateConflictStore(dir, (all) => { all.push({ claim_id: id }); return true; });

beforeEach(() => { tfs.rmSync(dir, { recursive: true, force: true }); });
afterAll(() => { tfs.rmSync(H.root, { recursive: true, force: true }); });

describe('updateConflictStore (t/3328)', () => {
  it('makes the file when there is none, and leaves no lock', async () => {
    expect(await add('one')).toBe(true);
    expect(read()).toMatchObject({ _schema_version: '2.0', conflict_count: 1, conflicts: [{ claim_id: 'one' }] });
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('keeps the entries and fields already there', async () => {
    tfs.mkdirSync(dir, { recursive: true });
    tfs.writeFileSync(file, `\uFEFF${JSON.stringify({ _doc: 'mine', conflicts: [{ claim_id: 'old' }] })}`, 'utf-8');
    await add('new');
    expect(read()).toMatchObject({ _doc: 'mine', conflict_count: 2, conflicts: [{ claim_id: 'old' }, { claim_id: 'new' }] });
  });

  it('writes nothing when the change says so', async () => {
    expect(await updateConflictStore(dir, () => false)).toBe(false);
    expect(fs.existsSync(file)).toBe(false);
  });

  it.each([['not JSON', '{'], ['without a conflicts list', '{}']])('refuses a file that is %s and leaves it as it was', async (_name, text) => {
    tfs.mkdirSync(dir, { recursive: true });
    tfs.writeFileSync(file, text, 'utf-8');
    await expect(add('x')).rejects.toThrow(/not a conflicts file/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(text);
    expect(fs.existsSync(lock)).toBe(false);
  });

  it('waits for a running holder', async () => {
    tfs.mkdirSync(dir, { recursive: true });
    tfs.writeFileSync(lock, `${process.pid} 1`, 'utf-8');
    const done = add('after');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(fs.existsSync(file)).toBe(false);
    tfs.rmSync(lock, { force: true });
    await done;
    expect(read().conflicts).toEqual([{ claim_id: 'after' }]);
  });

  it('takes over the lock of a process that is gone', async () => {
    tfs.mkdirSync(dir, { recursive: true });
    tfs.writeFileSync(lock, '999999999 1', 'utf-8');
    await add('taken');
    expect(read().conflicts).toEqual([{ claim_id: 'taken' }]);
  });
});

describe('withConflictLock (t/3329)', () => {
  it('holds the lock while the write runs, and releases it when the write throws', async () => {
    expect(await withConflictLock(dir, () => fs.existsSync(lock))).toBe(true);
    await expect(withConflictLock(dir, () => { throw new Error('no such conflict'); })).rejects.toThrow('no such conflict');
    expect(fs.existsSync(lock)).toBe(false);
  });
});
