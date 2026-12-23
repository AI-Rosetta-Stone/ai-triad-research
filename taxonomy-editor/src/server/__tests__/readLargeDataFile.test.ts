// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2941: a large data file is served from the store the taxonomy comes from. With the data root and the backend holding different files, the backend's is served;
 * the data root's copy is a fallback only when the caller allows it, and it warns.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mode = vi.hoisted(() => ({ value: 'github-api' }));
vi.mock('../config.js', async (orig) => {
  const real = await orig<typeof import('../config.js')>();
  return { ...real, get STORAGE_MODE() { return mode.value; } };
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLargeDataFile } from '../storage/readDataFile.js';
import { setBackend } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import { log } from '../logger.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const REL = 'taxonomy/Origin/embeddings.json';
let root: string;
const reads: (string | undefined)[] = [];
function repo(answer: () => Buffer | null): void {
  setBackend({ readBinaryFile: async (_p: string, o?: { ref?: string }) => { reads.push(o?.ref); return answer(); } } as unknown as StorageBackend);
}

describe('readLargeDataFile (t/2941)', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2941-'));
    fs.mkdirSync(path.join(root, 'taxonomy', 'Origin'), { recursive: true });
    fs.writeFileSync(path.join(root, REL), 'share copy');
    process.env.AI_TRIAD_DATA_ROOT = root;
    mode.value = 'github-api';
    reads.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.AI_TRIAD_DATA_ROOT;
    setBackend(new FilesystemBackend({ root: os.tmpdir() }));
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the repo and the share hold different files: the repo file is served, read at the base branch', async () => {
    repo(() => Buffer.from('repo copy'));
    const got = await readLargeDataFile(REL, { allowShareFallback: true });
    expect(got).toEqual({ buf: Buffer.from('repo copy'), source: 'repo' });
    expect(reads).toEqual([BASE_BRANCH_REF]);
  });

  it('a failed repo read with fallback allowed serves the share copy, says share, gives the cause and WARNs', async () => {
    const warn = vi.spyOn(log.storage, 'warn').mockImplementation(() => undefined);
    for (const answer of [() => null, () => Buffer.alloc(0), (): Buffer => { throw new Error('circuit open'); }]) {
      repo(answer);
      const got = await readLargeDataFile(REL, { allowShareFallback: true });
      expect(got.source).toBe('share');
      expect(got.buf.toString()).toBe('share copy');
      expect(got.cause).toMatch(/nothing|empty|circuit open/);
    }
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('a failed repo read with fallback NOT allowed throws and never serves the share copy', async () => {
    repo(() => null);
    await expect(readLargeDataFile(REL, { allowShareFallback: false })).rejects.toMatchObject({ message: expect.stringContaining('not used with an explicit topic list') });
  });

  it('a file above 90 MB warns; one below does not', async () => {
    const warn = vi.spyOn(log.storage, 'warn').mockImplementation(() => undefined);
    repo(() => Buffer.alloc(90 * 1024 * 1024));
    await readLargeDataFile(REL, { allowShareFallback: true });
    expect(warn).not.toHaveBeenCalled();
    repo(() => Buffer.alloc(90 * 1024 * 1024 + 1));
    await readLargeDataFile(REL, { allowShareFallback: true });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('PIN: filesystem mode reads the data root file and never asks the backend', async () => {
    mode.value = 'filesystem';
    repo(() => Buffer.from('repo copy'));
    const got = await readLargeDataFile(REL, { allowShareFallback: false });
    expect(got).toEqual({ buf: Buffer.from('share copy'), source: 'repo' });
    expect(reads).toEqual([]);
  });
});
