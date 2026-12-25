// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// A folder or a link to nothing named like the lock must end in the lock error, not hang (t/3331).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withLock } from './fileOps.js';

describe('a lock path that can never be taken', () => {
  let dir: string;
  let lock: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-stuck-'));
    lock = path.join(dir, '.link-registry.lock');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const attempt = () => withLock(lock, () => 'ran', { waitMs: 100, staleMs: 0 });

  it('a folder', async () => {
    fs.mkdirSync(lock);
    await expect(attempt()).rejects.toThrow(/Another write holds the registry lock/);
    expect(fs.statSync(lock).isDirectory()).toBe(true);
  });

  it('a link to nothing', async () => {
    fs.symlinkSync(path.join(dir, 'gone'), lock, 'junction');
    await expect(attempt()).rejects.toThrow(/Another write holds the registry lock/);
    expect(fs.existsSync(path.join(dir, 'gone'))).toBe(false);
  });

  it('a free path still runs', async () => {
    expect(await attempt()).toBe('ran');
    expect(fs.existsSync(lock)).toBe(false);
  });
});

describe('where there are no hard links', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes the lock directly, with a WARN, and still releases it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-nolink-'));
    const lock = path.join(dir, '.link-registry.lock');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(fs, 'linkSync').mockImplementation(() => { throw Object.assign(new Error('no links'), { code: 'EISDIR' }); });
    expect(await withLock(lock, () => fs.existsSync(lock))).toBe(true);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no hard link'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
