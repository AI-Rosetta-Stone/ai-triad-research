// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2319: a topic claim that a failed file write leaves is taken back, and the retention sweep drops an old size-less entry.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ files: new Map<string, string>(), failDumpWrite: false, failDelete: false, onDumpWrite: null as null | (() => Promise<void>) }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    readFile: async (p: string) => h.files.get(p.replace(/\\/g, '/')) ?? null,
    readFileWithVersion: async (p: string) => { const c = h.files.get(p.replace(/\\/g, '/')); return c === undefined ? null : { content: c, version: `v${c.length}` }; }, // t/2319: the index is updated conditionally
    writeFile: async (p: string, c: string) => {
      const isDump = /(client|server)-[^/]+\.jsonl$/.test(p.replace(/\\/g, '/'));
      if (isDump && h.failDumpWrite) throw new Error('backend down');
      h.files.set(p.replace(/\\/g, '/'), c);
      if (isDump && h.onDumpWrite) await h.onDumpWrite(); // a sweep landing while the write is in flight: the bytes are stored, the index update is not
    },
    deleteFile: async (p: string) => { if (h.failDelete) throw new Error('delete down'); h.files.delete(p.replace(/\\/g, '/')); },
  }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { writeDump, dumpEntryOf, pruneDumps, dumpsDir, STALE_CLAIM_MS, type DumpTopicScope } from '../flightRecorderDumps.js';

const AI: DumpTopicScope = { topicId: 'ai-policy', defaultTopicId: 'ai-policy' };
const ENERGY: DumpTopicScope = { topicId: 'energy', defaultTopicId: 'ai-policy' };
const ROOT = '/state-root';
const indexKey = (): string => `${dumpsDir(ROOT).replace(/\\/g, '/')}/dumps-index.json`;
const readIndex = (): Record<string, Record<string, unknown>> => JSON.parse(h.files.get(indexKey()) ?? '{}');

beforeEach(() => { h.files.clear(); h.failDumpWrite = false; h.failDelete = false; h.onDumpWrite = null; });

describe('a failed file write leaves no claim', () => {
  it('the error still reaches the caller and the dumpId is free for another topic', async () => {
    h.failDumpWrite = true;
    await expect(writeDump(ROOT, 'client', 'fail-1', '{"a":1}\n', 'o', ENERGY)).rejects.toThrow('backend down');
    expect(await dumpEntryOf(ROOT, 'fail-1')).toBeUndefined();
    h.failDumpWrite = false;
    await writeDump(ROOT, 'client', 'fail-1', '{"a":1}\n', 'o', AI);
    expect((await dumpEntryOf(ROOT, 'fail-1'))?.topic).toBe('ai-policy');
  });
  it('a failed second half keeps the entry the first half made', async () => {
    await writeDump(ROOT, 'client', 'half-1', '{"a":1}\n', 'o', ENERGY);
    h.failDumpWrite = true;
    await expect(writeDump(ROOT, 'server', 'half-1', '{"b":1}\n', undefined, ENERGY)).rejects.toThrow('backend down');
    const e = await dumpEntryOf(ROOT, 'half-1');
    expect(e?.topic).toBe('energy');
    expect(typeof e?.client).toBe('number');
  });
});

describe('the sweep drops old size-less entries', () => {
  it('drops an old claim-only entry and keeps a fresh one and a real dump', async () => {
    await writeDump(ROOT, 'client', 'real-1', '{"a":1}\n', 'o', AI);
    const idx = readIndex();
    idx['old-claim'] = { ts: Date.now() - STALE_CLAIM_MS - 1000, topic: 'energy' };
    idx['fresh-claim'] = { ts: Date.now() - 1000, topic: 'energy' };
    h.files.set(indexKey(), JSON.stringify(idx));
    await pruneDumps(ROOT);
    const after = readIndex();
    expect(after['old-claim']).toBeUndefined();
    expect(after['fresh-claim']).toBeDefined();
    expect(after['real-1']).toBeDefined();
  });
  it('20 real dumps plus 10 claim-only entries evicts no real dump', async () => {
    const idx: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 20; i++) idx[`real-${i}`] = { ts: Date.now() - i * 1000, client: 10, topic: 'ai-policy' };
    for (let i = 0; i < 10; i++) idx[`claim-${i}`] = { ts: Date.now() - 10_000 + i, topic: 'energy' };
    h.files.set(indexKey(), JSON.stringify(idx));
    await pruneDumps(ROOT);
    const after = readIndex();
    for (let i = 0; i < 20; i++) expect(after[`real-${i}`]).toBeDefined();
    for (let i = 0; i < 10; i++) expect(after[`claim-${i}`]).toBeDefined(); // fresh: still in flight
  });
});

describe('a stale claim whose file landed (t/2326)', () => {
  const fileKey = (kind: string, id: string): string => `${dumpsDir(ROOT).replace(/\\/g, '/')}/${kind}-${id}.jsonl`;
  const seed = (id: string, ageMs: number): void => {
    const idx = readIndex();
    idx[id] = { ts: Date.now() - ageMs, topic: 'energy' };
    h.files.set(indexKey(), JSON.stringify(idx));
    h.files.set(fileKey('client', id), '{"a":1}');
    h.files.set(fileKey('server', id), '{"b":1}');
  };
  it('the sweep deletes the named files with the entry, so no untopiced dump is left readable by its dumpId', async () => {
    seed('orphan-1', STALE_CLAIM_MS + 1000);
    await pruneDumps(ROOT);
    expect(readIndex()['orphan-1']).toBeUndefined();
    expect(h.files.has(fileKey('client', 'orphan-1'))).toBe(false);
    expect(h.files.has(fileKey('server', 'orphan-1'))).toBe(false);
  });
  it('a failed delete keeps the claim for the next sweep, and the files stay under their topic', async () => {
    seed('orphan-2', STALE_CLAIM_MS + 1000);
    h.failDelete = true;
    await pruneDumps(ROOT);
    expect(readIndex()['orphan-2']?.topic).toBe('energy');
    expect(h.files.has(fileKey('client', 'orphan-2'))).toBe(true);
    h.failDelete = false;
    await pruneDumps(ROOT);
    expect(readIndex()['orphan-2']).toBeUndefined();
    expect(h.files.has(fileKey('client', 'orphan-2'))).toBe(false);
  });
  it('a FRESH size-less claim keeps its entry and its files (a write in flight)', async () => {
    seed('fresh-1', 1000);
    await pruneDumps(ROOT);
    expect(readIndex()['fresh-1']).toBeDefined();
    expect(h.files.has(fileKey('client', 'fresh-1'))).toBe(true);
  });
  it('a retry that reuses an old size-less claim of its own topic makes it fresh, so a sweep during the write does not delete the file (SO p/252#272)', async () => {
    const idx = readIndex();
    idx['retry-1'] = { ts: Date.now() - STALE_CLAIM_MS - 5000, topic: 'energy' };
    h.files.set(indexKey(), JSON.stringify(idx));
    let swept = false;
    h.onDumpWrite = async () => { if (!swept) { swept = true; await pruneDumps(ROOT); } };
    await writeDump(ROOT, 'client', 'retry-1', '{"a":1}', 'o', ENERGY);
    expect(h.files.has(fileKey('client', 'retry-1'))).toBe(true);
    expect(readIndex()['retry-1']?.client).toBeTypeOf('number');
  });
});

