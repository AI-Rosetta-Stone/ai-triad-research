// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The shared retrying rename and the pack-root listing (t/3291), and the desktop's embeddings read through the safe path (t/3288).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPackDir, listPackDirSync, readPackFileSync, renameWithRetrySync, writePackFileSync } from './packFiles.js';
import { createEmbeddingIO } from '../electron-shared/embeddingIO.js';

let base: string;
let pack: string;
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-add-'));
  pack = path.join(base, 'pack');
  fs.mkdirSync(pack);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(base, { recursive: true, force: true });
});

const held = (code: string) => Object.assign(new Error(code), { code });

describe('renameWithRetrySync', () => {
  it('retries a held file and then writes it', () => {
    const real = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw held('EBUSY'); }).mockImplementation((a, b) => real(a, b));
    writePackFileSync(pack, 'a.json', 'x', renameWithRetrySync);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(readPackFileSync(pack, 'a.json')?.toString()).toBe('x');
  });

  it('gives up on a file held for too long, and never retries another error', () => {
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw held('EPERM'); });
    expect(() => renameWithRetrySync('a', 'b')).toThrow('EPERM');
    expect(spy).toHaveBeenCalledTimes(11);
    spy.mockClear().mockImplementation(() => { throw held('EXDEV'); });
    expect(() => renameWithRetrySync('a', 'b')).toThrow('EXDEV');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('listing the pack folder itself', () => {
  it('lists it for an empty path, and answers null when there is no pack', async () => {
    fs.writeFileSync(path.join(pack, 'topic.json'), '{}');
    expect(listPackDirSync(pack, '')).toEqual(['topic.json']);
    expect(await listPackDir(pack, '')).toEqual(['topic.json']);
    expect(listPackDirSync(path.join(base, 'none'), '')).toBeNull();
  });
});

describe('the desktop embeddings file', () => {
  it('is not read through a folder that links out of the data folder', () => {
    const outside = path.join(base, 'outside', 'Origin');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'embeddings.json'), JSON.stringify({ node_count: 1, dimension: 1, nodes: {} }));
    fs.symlinkSync(path.join(base, 'outside'), path.join(pack, 'taxonomy'), 'junction');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errors: unknown[] = [];
    const io = createEmbeddingIO({ resolveDataPath: (sub: string) => path.join(pack, sub), recordError: (e: unknown) => errors.push(e) } as never);
    expect(io.loadEmbeddingsFile()).toBeNull();
    expect(String(errors[0])).toMatch(/outside the topic folder/);
  });
});
