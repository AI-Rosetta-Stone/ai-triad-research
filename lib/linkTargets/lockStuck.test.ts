// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// A folder or a link to nothing named like the lock must end in the lock error, not hang (t/3331).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
