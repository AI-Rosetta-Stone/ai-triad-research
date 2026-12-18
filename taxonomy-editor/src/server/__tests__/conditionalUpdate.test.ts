// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2540: the conditional read-modify-write loop. No update is lost to a concurrent writer; only a lost race is retried. */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { updateFileConditionally, CONDITIONAL_UPDATE_UNSUPPORTED, CONDITIONAL_UPDATE_EXHAUSTED } from '../storage/conditionalUpdate.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { gitBlobSha } from '../storage/gitBlobSha.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => { try { await p; return undefined; } catch (e) { return (e as { code?: string }).code; } };
const conflict = (): Error => Object.assign(new Error('conflict'), { code: 'WRITE_CONFLICT' });

/** An in-memory backend with the real contract: a write under `baseSha` succeeds only against the current content's hash ('' = must not exist). */
class MemBackend {
  readonly backendName = 'mem';
  files = new Map<string, string>();
  writes = 0;
  beforeWrite: (() => void) | null = null;
  async readFileWithVersion(p: string) { const c = this.files.get(p); return c === undefined ? null : { content: c, version: gitBlobSha(c) }; }
  async writeFile(p: string, content: string, opts?: { baseSha?: string }) {
    this.beforeWrite?.(); this.beforeWrite = null;
    const cur = this.files.get(p);
    if (opts?.baseSha !== undefined && (cur === undefined ? opts.baseSha !== '' : gitBlobSha(cur) !== opts.baseSha)) throw conflict();
    this.files.set(p, content); this.writes++; return { version: gitBlobSha(content) };
  }
}
const asBackend = (m: MemBackend): StorageBackend => m as unknown as StorageBackend;

describe('updateFileConditionally', () => {
  it('creates a missing file (the write is conditioned on the file being absent)', async () => {
    const m = new MemBackend();
    expect(await updateFileConditionally(asBackend(m), 'idx.json', cur => JSON.stringify({ n: cur === null ? 1 : 0 }))).toEqual({ written: true, attempts: 1 });
    expect(m.files.get('idx.json')).toBe('{"n":1}');
  });
  it('writes the next text computed from the CURRENT text', async () => {
    const m = new MemBackend(); m.files.set('idx.json', '{"a":1}');
    await updateFileConditionally(asBackend(m), 'idx.json', cur => JSON.stringify({ ...JSON.parse(cur ?? '{}'), b: 2 }));
    expect(JSON.parse(m.files.get('idx.json')!)).toEqual({ a: 1, b: 2 });
  });
  it('mutate returning null writes nothing', async () => {
    const m = new MemBackend(); m.files.set('idx.json', 'x');
    expect(await updateFileConditionally(asBackend(m), 'idx.json', () => null)).toEqual({ written: false, attempts: 1 });
    expect(m.writes).toBe(0);
  });
  it('a lost race re-reads and recomputes: the other writer\'s change survives', async () => {
    const m = new MemBackend(); m.files.set('idx.json', '{"a":1}');
    m.beforeWrite = () => { m.files.set('idx.json', '{"a":1,"other":true}'); }; // another writer lands between our read and our write
    const seen: Array<string | null> = [];
    const r = await updateFileConditionally(asBackend(m), 'idx.json', cur => { seen.push(cur); return JSON.stringify({ ...JSON.parse(cur ?? '{}'), mine: true }); });
    expect(r).toEqual({ written: true, attempts: 2 });
    expect(seen).toEqual(['{"a":1}', '{"a":1,"other":true}']);
    expect(JSON.parse(m.files.get('idx.json')!)).toEqual({ a: 1, other: true, mine: true });
  });
  it('gives up with CONDITIONAL_UPDATE_EXHAUSTED when every attempt loses', async () => {
    const m = new MemBackend(); m.files.set('idx.json', '0');
    const orig = m.writeFile.bind(m); let n = 0;
    m.writeFile = async () => { n++; throw conflict(); }; void orig;
    expect(await codeOf(updateFileConditionally(asBackend(m), 'idx.json', () => '1', { maxAttempts: 3 }))).toBe(CONDITIONAL_UPDATE_EXHAUSTED);
    expect(n).toBe(3);
  });
  it('does not retry any other error', async () => {
    const m = new MemBackend(); m.files.set('idx.json', '0'); let n = 0;
    m.writeFile = async () => { n++; throw Object.assign(new Error('disk'), { code: 'EIO' }); };
    expect(await codeOf(updateFileConditionally(asBackend(m), 'idx.json', () => '1'))).toBe('EIO');
    expect(n).toBe(1);
  });
  it('refuses a backend that cannot version its reads', async () => {
    const bare = { backendName: 'bare', writeFile: async () => ({ version: 'v' }) } as unknown as StorageBackend;
    expect(await codeOf(updateFileConditionally(bare, 'x', () => 'y'))).toBe(CONDITIONAL_UPDATE_UNSUPPORTED);
  });
});

describe('over the real FilesystemBackend', () => {
  let dir: string;
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  it('20 concurrent updaters each add their own key and none is lost', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cond-update-'));
    const backend = new FilesystemBackend({ root: dir });
    const file = path.join(dir, 'dumps-index.json');
    await Promise.all(Array.from({ length: 20 }, (_, i) => updateFileConditionally(backend, file, cur => JSON.stringify({ ...JSON.parse(cur ?? '{}'), [`d${i}`]: i }), { maxAttempts: 40 })));
    const final = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number>;
    expect(Object.keys(final).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `d${i}`).sort());
  });
});
