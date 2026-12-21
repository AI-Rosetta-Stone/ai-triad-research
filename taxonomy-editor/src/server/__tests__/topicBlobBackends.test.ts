// @vitest-environment node
//
// t/2172 PR3: the per-topic blob-store accessor. End to end on a real FilesystemBackend where the behaviour is the point, and with fakes where only the routing is.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { storageWarn } = vi.hoisted(() => ({ storageWarn: vi.fn() }));
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, storage: { ...real.log.storage, warn: storageWarn } } };
});

import { createTopicBlobBackends, TOPIC_BLOB_DEFAULT_REFUSED } from '../storage/topicBlobBackends.js';
import { resolveTopicPath, TOPIC_PATH_ESCAPE, TOPIC_KIND_INVALID } from '../storage/topicPaths.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';

let root: string;
const topic = (id: string) => ({ id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') });
const IDS = ['ai', 'energy', 'energy-policy'];
const topics = { defaultId: 'ai', forTopic: (id: string) => { if (!IDS.includes(id)) throw Object.assign(new Error('unknown_topic'), { code: 'unknown_topic' }); return topic(id) as never; } };
const make = (extra: object = {}) => createTopicBlobBackends({ topics, env: 'prod', ...extra });

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-blobs-')); storageWarn.mockClear(); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('end to end on disk (no blob account): read, write, list, delete, create-if-absent and the CAS write, all inside one topic and one kind', () => {
  it('a topic reads and writes only its own names; the bytes land under the topic state root, not the pack data root', async () => {
    const b = make().get('energy', 'community-published');
    const name = resolveTopicPath('community-published', 'energy', 'debates/debate-x.json');
    await b.writeFile(name, '{"a":1}');
    expect(await b.readFile(name)).toBe('{"a":1}');
    expect(await b.fileExists(name)).toBe(true);
    expect(await b.listDirectory('community-published/energy/debates')).toEqual(['debate-x.json']);
    expect(fs.existsSync(path.join(root, 'energy', 'state', 'topic-blobs', name))).toBe(true);
    expect(fs.existsSync(path.join(root, 'energy', 'data'))).toBe(false);
    await b.deleteFile(name);
    expect(await b.readFile(name)).toBeNull();
  });

  it('writeFileIfAbsent fails on an existing blob, readFileWithVersion gives a version, and a write on a stale version is refused', async () => {
    const b = make().get('energy', 'community-drafts');
    const name = resolveTopicPath('community-drafts', 'energy', 'claims/m1.json');
    expect(await b.writeFileIfAbsent!(name, 'one')).toBe('created');
    expect(await b.writeFileIfAbsent!(name, 'two')).toBe('exists');
    const v1 = await b.readFileWithVersion!(name);
    expect(v1?.content).toBe('one');
    await b.writeFile(name, 'three', { baseSha: v1!.version });
    await expect(b.writeFile(name, 'four', { baseSha: v1!.version })).rejects.toBeTruthy();
    expect(await b.readFile(name)).toBe('three');
  });

  it('topic A can never reach topic B, a longer id that starts with A, another kind, or a case-twin or look-alike name; nothing is written', async () => {
    const reg = make();
    const a = reg.get('energy', 'community-published');
    const other = ['community-published/energy-policy/debates/x.json', 'community-moderation/energy/_submissions/x.json', 'Community-published/energy/x.json',
      'community-published/Energy/x.json', 'community-published/еnergy/x.json', 'community-published/energy/../energy-policy/x.json', 'community-published/energy', '/community-published/energy/x.json'];
    for (const n of other) {
      await expect(a.writeFile(n, 'x'), n).rejects.toMatchObject({ code: TOPIC_PATH_ESCAPE });
      await expect(a.readFile(n), n).rejects.toMatchObject({ code: TOPIC_PATH_ESCAPE });
      await expect(a.deleteFile(n), n).rejects.toMatchObject({ code: TOPIC_PATH_ESCAPE });
      await expect(a.listDirectory(n), n).rejects.toMatchObject({ code: TOPIC_PATH_ESCAPE });
    }
    expect(fs.existsSync(path.join(root, 'energy', 'state', 'topic-blobs'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'energy-policy'))).toBe(false);
  });

  it('two topics with the same kind keep separate stores', async () => {
    const reg = make();
    const n1 = resolveTopicPath('community-published', 'energy', 'debates/d.json');
    const n2 = resolveTopicPath('community-published', 'energy-policy', 'debates/d.json');
    await reg.get('energy', 'community-published').writeFile(n1, 'energy');
    await reg.get('energy-policy', 'community-published').writeFile(n2, 'policy');
    expect(await reg.get('energy', 'community-published').readFile(n1)).toBe('energy');
    expect(await reg.get('energy-policy', 'community-published').readFile(n2)).toBe('policy');
    expect(await reg.get('energy', 'community-published').listDirectory('community-published/energy/debates')).toEqual(['d.json']);
  });
});

describe('what is refused instead of defaulted', () => {
  it('an unknown topic, an unknown kind, and the DEFAULT topic', () => {
    const reg = make();
    expect(() => reg.get('nope', 'community-published')).toThrow(/unknown_topic/);
    expect(() => reg.get('energy', 'users-x' as never)).toThrow(expect.objectContaining({ code: TOPIC_KIND_INVALID }));
    expect(() => reg.get('ai', 'community-published')).toThrow(expect.objectContaining({ code: TOPIC_BLOB_DEFAULT_REFUSED }));
  });
  it('a backend is built once per topic and kind', () => {
    const reg = make();
    expect(reg.get('energy', 'community-published')).toBe(reg.get('energy', 'community-published'));
    expect(reg.get('energy', 'community-published')).not.toBe(reg.get('energy', 'community-moderation'));
    expect(reg.get('energy', 'community-published')).not.toBe(reg.get('energy-policy', 'community-published'));
    expect(reg.get('energy', 'community-published')).toBeInstanceOf(TopicContainedBackend);
  });
});

describe('with a blob account: the container comes from the kind\'s CLASS', () => {
  const fake = (): StorageBackend => ({ backendName: 'fake', readFile: async () => null, writeFile: async () => ({ version: 'v' }), listDirectory: async () => [], deleteFile: async () => undefined, fileExists: async () => false, readBinaryFile: async () => null, writeBinaryFile: async () => undefined } as StorageBackend);
  it('a private kind goes to topics, the published kind to topics-published; staging has its own; one azure backend per class', () => {
    const made: string[] = [];
    const reg = make({ accountUrl: 'https://x.blob.core.windows.net', makeAzure: (c: string) => { made.push(c); return fake(); } });
    for (const k of ['community-moderation', 'community-drafts', 'community-glossary', 'community-published'] as const) reg.get('energy', k);
    reg.get('energy-policy', 'community-moderation');
    expect(made.sort()).toEqual(['topics', 'topics-published']);
    const stagingMade: string[] = [];
    const st = createTopicBlobBackends({ topics, env: 'staging', accountUrl: 'https://x', makeAzure: (c: string) => { stagingMade.push(c); return fake(); } });
    st.get('energy', 'community-published'); st.get('energy', 'community-drafts');
    expect(stagingMade.sort()).toEqual(['staging-topics', 'staging-topics-published']);
  });
});

describe('the contained backend drops a ref and filters a listing (Security B3)', () => {
  it('a ref never reaches the inner backend, on every call that takes options', async () => {
    const seen: unknown[] = [];
    const inner = { backendName: 'spy', readFile: async (_p: string, o: unknown) => { seen.push(o); return null; }, listDirectory: async (_p: string, o: unknown) => { seen.push(o); return []; }, fileExists: async (_p: string, o: unknown) => { seen.push(o); return false; },
      readBinaryFile: async (_p: string, o: unknown) => { seen.push(o); return null; }, readFileWithVersion: async (_p: string, o: unknown) => { seen.push(o); return null; }, writeFile: async (_p: string, _c: string, o: unknown) => { seen.push(o); return { version: 'v' }; } } as unknown as StorageBackend;
    const b = new TopicContainedBackend(inner, 'community-published', 'energy');
    const n = 'community-published/energy/x.json';
    await b.readFile(n, { ref: 'main' }); await b.listDirectory('community-published/energy/', { ref: 'main' }); await b.fileExists(n, { ref: 'main' }); await b.readBinaryFile(n, { ref: 'main' });
    await b.readFileWithVersion!(n, { ref: 'main' }); await b.writeFile(n, 'x', { ref: 'main', baseSha: 's' });
    expect(seen).toHaveLength(6);
    for (const o of seen) expect(o && (o as { ref?: string }).ref).toBeUndefined();
    expect(seen[5]).toEqual({ baseSha: 's' });
  });
  it('a listing that answers with FULL blob names keeps those inside this kind and topic and drops the names of another topic or another kind', async () => {
    const inner = { backendName: 'spy', listDirectory: async () => ['community-published/energy/a.json', 'community-published/energy-policy/b.json', 'community-moderation/energy/c.json', 'community-published/Energy/d.json'] } as unknown as StorageBackend;
    const b = new TopicContainedBackend(inner, 'community-published', 'energy');
    expect(await b.listDirectory('community-published/energy/')).toEqual(['community-published/energy/a.json']);
  });
  it('a listing keeps plain names and drops anything else with a WARN', async () => {
    const inner = { backendName: 'spy', listDirectory: async () => ['a.json', '../x', 'b/c', '..', '.', 'd\\e', 'f.json'] } as unknown as StorageBackend;
    const b = new TopicContainedBackend(inner, 'community-published', 'energy');
    expect(await b.listDirectory('community-published/energy/debates')).toEqual(['a.json', 'f.json']);
    expect(storageWarn).toHaveBeenCalledTimes(1);
  });
});
