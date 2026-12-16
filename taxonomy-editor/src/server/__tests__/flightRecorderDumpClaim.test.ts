// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2319: a topic claim that a failed file write leaves is taken back, and the retention sweep drops an old size-less entry.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ files: new Map<string, string>(), failDumpWrite: false }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    readFile: async (p: string) => h.files.get(p.replace(/\\/g, '/')) ?? null,
    writeFile: async (p: string, c: string) => {
      if (h.failDumpWrite && /(client|server)-[^/]+\.jsonl$/.test(p.replace(/\\/g, '/'))) throw new Error('backend down');
      h.files.set(p.replace(/\\/g, '/'), c);
    },
    deleteFile: async (p: string) => { h.files.delete(p.replace(/\\/g, '/')); },
  }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { writeDump, dumpEntryOf, pruneDumps, dumpsDir, STALE_CLAIM_MS, type DumpTopicScope } from '../flightRecorderDumps.js';

const AI: DumpTopicScope = { topicId: 'ai-policy', defaultTopicId: 'ai-policy' };
const ENERGY: DumpTopicScope = { topicId: 'energy', defaultTopicId: 'ai-policy' };
const ROOT = '/state-root';
const indexKey = (): string => `${dumpsDir(ROOT).replace(/\\/g, '/')}/dumps-index.json`;
const readIndex = (): Record<string, Record<string, unknown>> => JSON.parse(h.files.get(indexKey()) ?? '{}');

beforeEach(() => { h.files.clear(); h.failDumpWrite = false; });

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
