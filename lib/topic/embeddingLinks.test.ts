// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The desktop embeddings file is read only through the safe path (t/3288), with real links.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmbeddingIO } from '../electron-shared/embeddingIO.js';

const FILE = { model: 'm', dimension: 1, node_count: 1, nodes: { 'n-1': { pov: 'p', vector: [1] } } };
const put = (dir: string): void => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'embeddings.json'), JSON.stringify(FILE));
};

describe('the desktop embeddings file and links out of the data folder', () => {
  let base: string;
  let data: string;
  const errors: unknown[] = [];
  const io = () => createEmbeddingIO({
    resolveDataPath: (sub) => path.join(data, sub),
    embedScriptPath: 'unused.py',
    recordError: (err) => errors.push(err),
  });

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-links-'));
    data = path.join(base, 'data');
    fs.mkdirSync(path.join(data, 'taxonomy'), { recursive: true });
    errors.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('loads an ordinary file', () => {
    put(path.join(data, 'taxonomy', 'Origin'));
    expect(io().loadEmbeddingsFile()?.node_count).toBe(1);
  });

  it('reports a missing file as ENOENT', () => {
    expect(io().loadEmbeddingsFile()).toBeNull();
    expect((errors[0] as NodeJS.ErrnoException).code).toBe('ENOENT');
  });

  it('refuses a folder linked out of the data folder', () => {
    put(path.join(base, 'outside'));
    fs.symlinkSync(path.join(base, 'outside'), path.join(data, 'taxonomy', 'Origin'), 'junction');
    expect(io().loadEmbeddingsFile()).toBeNull();
    expect(errors).toHaveLength(1);
    expect((errors[0] as NodeJS.ErrnoException).code).not.toBe('ENOENT');
  });
});
