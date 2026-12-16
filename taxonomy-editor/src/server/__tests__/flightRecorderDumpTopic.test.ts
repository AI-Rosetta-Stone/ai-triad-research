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
    writeFile: async (p: string, c: string) => { h.files.set(p.replace(/\\/g, '/'), c); },
    deleteFile: async (p: string) => { h.files.delete(p.replace(/\\/g, '/')); },
  }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { dumpTopicVisible, legacyDumpFilename, legacyDumpTopic, writeDump, dumpEntryOf, type DumpTopicScope } from '../flightRecorderDumps.js';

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
  it('a name with no suffix, or a suffix that is not a valid topic id, has no topic (default topic only)', () => {
    expect(legacyDumpTopic('server-flight-recorder-2026-08-28T01-59-20.538Z.jsonl')).toBeUndefined();
    for (const bad of ['--topic-api', '--topic-x', '--topic-UP', '--topic-', '--topic-a_b']) {
      expect(legacyDumpTopic(`flight-recorder-1${bad}.jsonl`)).toBeUndefined();
    }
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
  it('the server half joins the client half under the same topic', async () => {
    await writeDump(ROOT, 'client', 'imm-3', '{"a":1}\n', 'owner-1', ENERGY);
    await writeDump(ROOT, 'server', 'imm-3', '{"b":1}\n', undefined, ENERGY);
    expect((await dumpEntryOf(ROOT, 'imm-3'))?.server).toBeGreaterThan(0);
  });
  it('an entry with no topic can be written only under the default topic, and is then fixed to it', async () => {
    await writeDump(ROOT, 'client', 'imm-4', '{"a":1}\n', 'owner-1'); // written without a scope: no topic recorded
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
