// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2164 K3b (Security p/93#469): the topic of a flight-recorder dump. The pure rules, writeDump's immutable topic, and a pin that every production
// caller of writeDump passes the request's scope.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const h = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    readFile: async (p: string) => h.files.get(p.replace(/\\/g, '/')) ?? null,
    readFileWithVersion: async (p: string) => { const c = h.files.get(p.replace(/\\/g, '/')); return c === undefined ? null : { content: c, version: `v${c.length}` }; }, // t/2319: the index is updated conditionally
    writeFile: async (p: string, c: string, opts?: { baseSha?: string }) => {
      const key = p.replace(/\\/g, '/');
      if (opts?.baseSha !== undefined) { // a conditional write, as the real backends do it: refused when the file is no longer at the version the writer read
        const cur = h.files.get(key);
        if ((cur === undefined ? '' : `v${cur.length}`) !== opts.baseSha) throw Object.assign(new Error('write conflict'), { code: 'WRITE_CONFLICT' });
      }
      h.files.set(key, c);
    },
    deleteFile: async (p: string) => { h.files.delete(p.replace(/\\/g, '/')); },
  }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { dumpTopicVisible, legacyDumpFilename, legacyDumpTopic, writeDump, readMergedDump, dumpEntryOf, type DumpTopicScope } from '../flightRecorderDumps.js';

const AI: DumpTopicScope = { topicId: 'ai-policy', defaultTopicId: 'ai-policy' };
const ENERGY: DumpTopicScope = { topicId: 'energy', defaultTopicId: 'ai-policy' };
const ROOT = '/state-root';

beforeEach(() => { h.files.clear(); });

describe('dumpTopicVisible', () => {
  it('a stored topic is visible to the same topic only', () => {
    expect(dumpTopicVisible('energy', ENERGY)).toBe(true);
    expect(dumpTopicVisible('energy', AI)).toBe(false);
    expect(dumpTopicVisible('ai-policy', ENERGY)).toBe(false);
    expect(dumpTopicVisible('ai-policy', AI)).toBe(true);
  });
  it('no stored topic belongs to nothing: visible under the default topic only', () => {
    expect(dumpTopicVisible(undefined, AI)).toBe(true);
    expect(dumpTopicVisible(undefined, ENERGY)).toBe(false);
  });
  it('a topic whose id contains the default id is not the default', () => {
    expect(dumpTopicVisible(undefined, { topicId: 'ai-policy-2', defaultTopicId: 'ai-policy' })).toBe(false);
    expect(dumpTopicVisible('ai-policy', { topicId: 'ai-policy-2', defaultTopicId: 'ai-policy' })).toBe(false);
  });
});

describe('legacy file dump names', () => {
  it('the topic goes into the name and comes back out', () => {
    const name = legacyDumpFilename('server-flight-recorder-2026-12-16T00-00-00.000Z', 'energy');
    expect(name).toBe('server-flight-recorder-2026-12-16T00-00-00.000Z--topic-energy.jsonl');
    expect(legacyDumpTopic(name)).toBe('energy');
    expect(legacyDumpTopic('flight-recorder-2026-12-16T00-00-00.000Z--topic-ai-policy.jsonl')).toBe('ai-policy');
  });
  it('the dot of .jsonl is a literal dot: a name that only looks like the suffix has no topic', () => {
    expect(legacyDumpTopic('flight-recorder-1--topic-energyxjsonl')).toBeUndefined();
    expect(legacyDumpTopic('flight-recorder-1--topic-energyXjsonl')).toBeUndefined();
    expect(legacyDumpTopic('flight-recorder-1--topic-energy-jsonl')).toBeUndefined();
  });
  it('a name with no suffix, or a suffix that is not a valid topic id, has no topic (default topic only)', () => {
    expect(legacyDumpTopic('server-flight-recorder-2026-08-28T01-59-20.538Z.jsonl')).toBeUndefined();
    for (const bad of ['--topic-api', '--topic-x', '--topic-UP', '--topic-', '--topic-a_b']) {
      expect(legacyDumpTopic(`flight-recorder-1${bad}.jsonl`)).toBeUndefined();
    }
  });
});

describe('writeDump refuses an id that is not path-safe (t/2347)', () => {
  it.each(['../etc/passwd', 'a/b', 'a\\b', '', 'a.b', '__proto__/x', 'a'.repeat(129)])('%j never reaches the backend or the index', async (bad) => {
    await expect(writeDump(ROOT, 'client', bad, '{"a":1}\n', 'owner-1', AI)).rejects.toMatchObject({ code: 'dump_id_invalid', httpStatus: 400 });
    expect(h.files.size).toBe(0);
  });
  it('a refused id is not echoed in the error', async () => {
    const err = await writeDump(ROOT, 'server', '../secret-path', '{}\n', undefined, AI).catch((e: Error) => e);
    expect(String(err)).not.toContain('secret-path');
  });
  it('a valid id still writes', async () => {
    await writeDump(ROOT, 'client', 'ok-id_1', '{"a":1}\n', 'owner-1', AI);
    expect((await dumpEntryOf(ROOT, 'ok-id_1'))?.topic).toBe('ai-policy');
  });
});

describe('readMergedDump refuses an id that is not path-safe (t/2410)', () => {
  it.each(['../etc/passwd', 'a/b', 'a\\b', '', 'a.b', '__proto__/x', 'a'.repeat(129)])('%j never reaches the backend', async (bad) => {
    const reads = vi.spyOn(h.files, 'get');
    await expect(readMergedDump(ROOT, bad)).rejects.toMatchObject({ code: 'dump_id_invalid', httpStatus: 400 });
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
  });
  it('the error does not echo the id, and a valid id still reads what was written', async () => {
    const err = await readMergedDump(ROOT, '../secret-path').catch((e: Error) => e);
    expect(String(err)).not.toContain('secret-path');
    await writeDump(ROOT, 'client', 'rd-ok', '{"_type":"header","kind":"client"}\n', 'owner-1', AI);
    expect(await readMergedDump(ROOT, 'rd-ok')).not.toBeNull();
  });
});

describe('writeDump: the topic of a dump is immutable', () => {
  it('the first write fixes the topic in the index', async () => {
    await writeDump(ROOT, 'client', 'imm-1', '{"a":1}\n', 'owner-1', ENERGY);
    expect((await dumpEntryOf(ROOT, 'imm-1'))?.topic).toBe('energy');
  });
  it('a write under another topic throws before anything is written, even for the same owner', async () => {
    await writeDump(ROOT, 'client', 'imm-2', '{"a":1}\n', 'owner-1', ENERGY);
    const before = [...h.files.entries()].map(([k, v]) => `${k}=${v}`).sort().join('|');
    await expect(writeDump(ROOT, 'client', 'imm-2', '{"overwrite":1}\n', 'owner-1', AI)).rejects.toMatchObject({ code: 'dump_topic_mismatch' });
    await expect(writeDump(ROOT, 'server', 'imm-2', '{"overwrite":1}\n', undefined, AI)).rejects.toMatchObject({ code: 'dump_topic_mismatch' });
    expect([...h.files.entries()].map(([k, v]) => `${k}=${v}`).sort().join('|')).toBe(before);
    expect((await dumpEntryOf(ROOT, 'imm-2'))?.topic).toBe('energy');
  });
  it('two first writes of the same dumpId from two topics at the same instant: exactly one wins, and its bytes sit under its own topic', async () => {
    const results = await Promise.allSettled([
      writeDump(ROOT, 'client', 'race-1', '{"from":"energy"}\n', 'owner-1', ENERGY),
      writeDump(ROOT, 'client', 'race-1', '{"from":"ai"}\n', 'owner-2', AI),
    ]);
    const won = results.filter(r => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    const winner = results[0].status === 'fulfilled' ? 'energy' : 'ai-policy';
    expect((await dumpEntryOf(ROOT, 'race-1'))?.topic).toBe(winner);
    const file = [...h.files.entries()].find(([k]) => k.endsWith('client-race-1.jsonl'));
    expect(file?.[1]).toContain(winner === 'energy' ? 'energy' : '"ai"');
    const lost = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ code: 'dump_topic_mismatch' });
  });
  it('t/2319 item 2: concurrent writes of DIFFERENT dumpIds each keep their index entry (no lost update)', async () => {
    await Promise.all(Array.from({ length: 6 }, (_, i) => writeDump(ROOT, 'client', `many-${i}`, `{"n":${i}}\n`, 'owner-1', AI)));
    for (let i = 0; i < 6; i++) expect((await dumpEntryOf(ROOT, `many-${i}`))?.client).toBeGreaterThan(0);
  });
  it('the topic is claimed in the index BEFORE the file is written', async () => {
    let indexTopicAtFileWrite: string | undefined;
    const realSet = h.files.set.bind(h.files);
    h.files.set = ((k: string, v: string) => {
      if (k.endsWith('client-claim-1.jsonl')) {
        const idx = [...h.files.entries()].find(([p]) => p.endsWith('dumps-index.json'));
        indexTopicAtFileWrite = idx ? (JSON.parse(idx[1]) as Record<string, { topic?: string }>)['claim-1']?.topic : undefined;
      }
      return realSet(k, v);
    }) as typeof h.files.set;
    try { await writeDump(ROOT, 'client', 'claim-1', '{"a":1}\n', 'owner-1', ENERGY); } finally { h.files.set = realSet; }
    expect(indexTopicAtFileWrite).toBe('energy');
  });
  it('the server half joins the client half under the same topic', async () => {
    await writeDump(ROOT, 'client', 'imm-3', '{"a":1}\n', 'owner-1', ENERGY);
    await writeDump(ROOT, 'server', 'imm-3', '{"b":1}\n', undefined, ENERGY);
    expect((await dumpEntryOf(ROOT, 'imm-3'))?.server).toBeGreaterThan(0);
  });
  it('an entry with no topic can be written only under the default topic, and is then fixed to it', async () => {
    // an entry written before K3b: it has an owner and sizes but no topic
    h.files.set(`${ROOT}/admin/flight-recorder-dumps/dumps-index.json`, JSON.stringify({ 'imm-4': { ts: Date.now(), client: 5, owner: 'owner-1' } }));
    expect((await dumpEntryOf(ROOT, 'imm-4'))?.topic).toBeUndefined();
    await expect(writeDump(ROOT, 'client', 'imm-4', '{"a":2}\n', 'owner-1', ENERGY)).rejects.toMatchObject({ code: 'dump_topic_mismatch' });
    await writeDump(ROOT, 'client', 'imm-4', '{"a":2}\n', 'owner-1', AI);
    expect((await dumpEntryOf(ROOT, 'imm-4'))?.topic).toBe('ai-policy');
  });
  it('dumpEntryOf: an id like __proto__ or constructor finds no entry', async () => {
    expect(await dumpEntryOf(ROOT, '__proto__')).toBeUndefined();
    expect(await dumpEntryOf(ROOT, 'constructor')).toBeUndefined();
  });
});

describe('every production caller of writeDump passes the request scope', () => {
  const root = path.resolve(__dirname, '..');
  const calls = (file: string): string[] =>
    fs.readFileSync(path.join(root, file), 'utf-8').split('\n').filter(l => /\bwriteDump\(/.test(l) && !/^\s*(\/\/|import)/.test(l) && !/async function writeDump/.test(l));
  it.each(['routes/diagnostics.ts', 'routes/admin.ts'])('%s', (file) => {
    const found = calls(file);
    expect(found.length).toBeGreaterThan(0);
    for (const line of found) expect(line, line).toMatch(/\bscope\b/);
  });
  it('scope is required, not optional, on every function that decides who may read or write a dump', () => {
    for (const file of ['flightRecorderDumps.ts', 'routes/frDumpAccess.ts']) {
      expect(fs.readFileSync(path.join(root, file), 'utf-8'), file).not.toMatch(/scope[?]: DumpTopicScope/);
    }
  });
  it('the admin server-dump route refuses a dumpId held by another topic BEFORE it writes', () => {
    const src = fs.readFileSync(path.join(root, 'routes/admin.ts'), 'utf-8');
    const route = src.slice(src.indexOf("post('/api/admin/flight-recorder/dump'"));
    expect(route.indexOf('refuseDumpTopicConflict(res, dumpId, scope)')).toBeGreaterThan(0);
    expect(route.indexOf('refuseDumpTopicConflict(res, dumpId, scope)')).toBeLessThan(route.indexOf('writeDump('));
  });
  it('no other production file calls writeDump', () => {
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name === '__tests__' || e.name === 'node_modules') continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts') && /\bwriteDump\(/.test(fs.readFileSync(p, 'utf-8'))) hits.push(path.relative(root, p).replace(/\\/g, '/'));
      }
    };
    walk(root);
    expect(hits.sort()).toEqual(['flightRecorderDumps.ts', 'routes/admin.ts', 'routes/diagnostics.ts']);
  });
});
