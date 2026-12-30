// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3709: applyEntries puts just-written entries into the cache without reading the file again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createEmbeddingIO, fileStamp } from '../embeddingIO.js';
import { guardedFs } from './tempRootGuard.js';

let dir: string;
const file = (): string => path.join(dir, 'taxonomy', 'Origin', 'embeddings.json');
const entry = (v: number) => ({ pov: 'safetyist', vector: [v] });
const write = (ids: Record<string, number>): void => {
  const nodes = Object.fromEntries(Object.entries(ids).map(([id, v]) => [id, entry(v)]));
  guardedFs(dir).writeFileSync(file(), JSON.stringify({ model: 'm', dimension: 1, node_count: Object.keys(nodes).length, nodes }), 'utf-8');
};
const io = () => createEmbeddingIO({ resolveDataPath: (sub) => path.join(dir, sub), embedScriptPath: 'unused' });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emb-apply-'));
  guardedFs(dir).mkdirSync(path.dirname(file()), { recursive: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); guardedFs(dir).rmSync(dir, { recursive: true, force: true }); });

describe('applyEntries', () => {
  it('shows a new and a replaced entry on the next load without reading the file again', () => {
    write({ a: 1 });
    const cache = io();
    const loaded = cache.loadEmbeddingsFile();
    const before = fileStamp(file());
    write({ a: 2, b: 3 });
    cache.applyEntries(file(), { a: entry(2), b: entry(3) }, before, fileStamp(file()));
    const next = cache.loadEmbeddingsFile();
    expect(next).toBe(loaded);
    expect(next?.nodes).toEqual({ a: entry(2), b: entry(3) });
    expect(next?.node_count).toBe(2);
  });

  it('drops a cache that holds another version than the one the write read', () => {
    write({ a: 1 });
    const cache = io();
    const loaded = cache.loadEmbeddingsFile();
    write({ a: 1, other: 9 }); // another writer
    const before = fileStamp(file());
    write({ a: 2, other: 9 });
    cache.applyEntries(file(), { a: entry(2) }, before, fileStamp(file()));
    const next = cache.loadEmbeddingsFile();
    expect(next).not.toBe(loaded);
    expect(next?.nodes).toEqual({ a: entry(2), other: entry(9) });
  });

  it('does nothing for another path or before anything is loaded', () => {
    write({ a: 1 });
    const cache = io();
    cache.applyEntries(file(), { b: entry(3) }, fileStamp(file()), fileStamp(file()));
    expect(cache.loadEmbeddingsFile()?.nodes).toEqual({ a: entry(1) });
    cache.applyEntries(path.join(dir, 'elsewhere.json'), { b: entry(3) }, null, null);
    expect(cache.loadEmbeddingsFile()?.nodes).toEqual({ a: entry(1) });
  });
});
