// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2161 (PR1): the first cross-topic test, over a stateful backend that both topics share (as they share one container). Topic A's contained backend can never touch topic B's names,
 * in either direction, for every operation; a refused call never reaches the inner backend.
 */

import { describe, it, expect } from 'vitest';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import { topicBlobName } from '../storage/topicPaths.js';
import type { StorageBackend } from '../storage/storageBackend.js';

class SharedContainer implements StorageBackend {
  readonly backendName = 'shared-memory';
  files = new Map<string, string>();
  calls: string[] = [];
  async readFile(p: string) { this.calls.push(`read ${p}`); return this.files.get(p) ?? null; }
  async writeFile(p: string, c: string) { this.calls.push(`write ${p}`); this.files.set(p, c); return { version: 'v' }; }
  async listDirectory(p: string) { this.calls.push(`list ${p}`); return [...this.files.keys()].filter(k => k.startsWith(p)); }
  async deleteFile(p: string) { this.calls.push(`delete ${p}`); this.files.delete(p); }
  async fileExists(p: string) { this.calls.push(`exists ${p}`); return this.files.has(p); }
  async readBinaryFile(p: string) { this.calls.push(`readbin ${p}`); const v = this.files.get(p); return v === undefined ? null : Buffer.from(v); }
  async writeBinaryFile(p: string, c: Buffer) { this.calls.push(`writebin ${p}`); this.files.set(p, c.toString()); }
  async writeFileIfAbsent(p: string, c: string) { this.calls.push(`create ${p}`); if (this.files.has(p)) return 'exists' as const; this.files.set(p, c); return 'created' as const; }
}

const codeOf = async (p: Promise<unknown>): Promise<string | undefined> => { try { await p; return undefined; } catch (e) { return (e as { code?: string }).code; } };
const A = 'energy-policy';
const B = 'energy-policy-2'; // an id that has the other as a prefix: the classic containment hole
const nameIn = (topic: string, rest: string) => topicBlobName('users', topic, ...rest.split('/'));

describe('TopicContainedBackend: topic A cannot reach topic B (both directions)', () => {
  it.each([[A, B], [B, A]])('%s never reads, writes, lists, deletes or probes %s', async (me, other) => {
    const shared = new SharedContainer();
    const mine = new TopicContainedBackend(shared, 'users', me);
    const theirs = new TopicContainedBackend(shared, 'users', other);
    await mine.writeFile(nameIn(me, 'debates/d1.json'), 'mine');
    await theirs.writeFile(nameIn(other, 'debates/d1.json'), 'theirs');
    const foreign = nameIn(other, 'debates/d1.json');
    shared.calls.length = 0;
    expect(await codeOf(mine.readFile(foreign))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.writeFile(foreign, 'x'))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.deleteFile(foreign))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.fileExists(foreign))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.listDirectory(nameIn(other, 'debates')))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.readBinaryFile(foreign))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.writeBinaryFile(foreign, Buffer.from('x')))).toBe('TOPIC_PATH_ESCAPE');
    expect(await codeOf(mine.writeFileIfAbsent!(foreign, 'x'))).toBe('TOPIC_PATH_ESCAPE');
    expect(shared.calls).toEqual([]); // nothing reached the inner backend
    expect(shared.files.get(foreign)).toBe('theirs'); // and the other topic's data is untouched
    expect(await mine.readFile(nameIn(me, 'debates/d1.json'))).toBe('mine');
  });

  it('refuses names that only look like the topic: a different kind, a name one level short, "..", a backslash, an absolute name', async () => {
    const shared = new SharedContainer();
    const mine = new TopicContainedBackend(shared, 'users', A);
    for (const bad of [`state/${A}/x.json`, `users/${A}`, `users/${A}/../${B}/x.json`, `users\\${A}\\x.json`, `/users/${A}/x.json`, `users/${B}/x.json`, `users/${A}x/y.json`, 'users/u1/debates/d.json']) {
      expect(await codeOf(mine.readFile(bad)), bad).toBe('TOPIC_PATH_ESCAPE');
    }
    expect(shared.calls).toEqual([]);
  });

  it('allows the topic\'s own prefix (a listing of the whole topic) and its own files', async () => {
    const shared = new SharedContainer();
    const mine = new TopicContainedBackend(shared, 'users', A);
    await mine.writeFile(nameIn(A, 'u1/debates/d1.json'), '1');
    expect(await mine.listDirectory(`users/${A}/`)).toEqual([nameIn(A, 'u1/debates/d1.json')]);
    expect(await mine.fileExists(nameIn(A, 'u1/debates/d1.json'))).toBe(true);
    expect(await mine.writeFileIfAbsent!(nameIn(A, 'u1/debates/d1.json'), '2')).toBe('exists');
  });

  it('an optional method the inner backend lacks stays absent', () => {
    const bare = { backendName: 'bare', readFile: async () => null, writeFile: async () => ({ version: 'v' }), listDirectory: async () => [], deleteFile: async () => undefined, fileExists: async () => false, readBinaryFile: async () => null, writeBinaryFile: async () => undefined } as StorageBackend;
    const c = new TopicContainedBackend(bare, 'users', A);
    expect(c.writeFileIfAbsent).toBeUndefined();
    expect(c.readFileWithVersion).toBeUndefined();
  });

  it('a batch read is refused as a whole when one name is another topic\'s, and reaches the inner backend only when every name is inside', async () => {
    let batches = 0;
    const inner = Object.assign(new SharedContainer(), { readFilesBatch: async (ps: string[]) => { batches++; return { contents: new Map(ps.map(p => [p, 'x'])), fallbackCount: 0, graphqlCost: 0 }; } });
    const mine = new TopicContainedBackend(inner, 'users', A);
    expect(await codeOf(mine.readFilesBatch!([nameIn(A, 'a.json'), nameIn(B, 'a.json')]))).toBe('TOPIC_PATH_ESCAPE');
    expect(batches).toBe(0);
    await mine.readFilesBatch!([nameIn(A, 'a.json')]);
    expect(batches).toBe(1);
  });
});
