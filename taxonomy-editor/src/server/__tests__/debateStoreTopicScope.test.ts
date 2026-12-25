// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/2172 2a: debates and chats answer for the request topic. Under a non-default topic every read, write and delete goes to that topic's `users` blob store and never to
 * the default backend, one topic never sees another's records, and a user's debate and chat limits count every topic.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const topic = vi.hoisted(() => ({ id: 'energy-policy' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => topic.id }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  saveDebateSession, loadDebateSession, listDebateSessionsMeta, deleteDebateSession, getDebatesQuotaStatus, saveDebateComments, loadDebateComments,
  saveChatSession, loadChatSession, listChatSessions, deleteChatSession,
  debatesDirOfUser, debatesScopeOfUser, applyDebateDeltaToStorage, saveServerOwnedFields, listDebateSessions,
} from '../storage/debateStore.js';
import { storeOwnDebateLeadImage, copyLeadImageToCommunity, loadCommunityDebateLeadImage } from '../storage/debateLeadImage.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { setUserContentBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { AnonymousSessionStore } from '../storage/anonymousSessionStore.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

/** A default backend that fails the test on any use. */
const forbidden = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : () => { throw new Error(`the default backend was used under a non-default topic: ${String(k)}`); }) }) as StorageBackend;
const debate = { id: 'd1', title: 'one', transcript: [] };

describe('debates and chats under a non-default topic (t/2172 2a)', () => {
  let root: string;
  let inner: FilesystemBackend;
  let defaultStore: StorageBackend;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-debates-'));
    process.env.AI_TRIAD_DATA_ROOT = path.join(root, 'data');
    inner = new FilesystemBackend({ root: path.join(root, 'blobs') });
    defaultStore = forbidden;
    setUserContentBackend(defaultStore);
    configureUserStoreScopes({ defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy', 'water-policy'], blobs: { get: (id, kind) => new TopicContainedBackend(inner, kind, id) }, requestContext: async () => nonAiTopicContext({ id: topic.id }) });
    topic.id = 'energy-policy';
  });
  afterEach(() => {
    configureUserStoreScopes(null);
    delete process.env.AI_TRIAD_DATA_ROOT;
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("a topic's own camps are named in the saved row, the rebuilt list and the guest list; the AI camps are not (t/3363)", async () => {
    setUserContentBackend(new Proxy(forbidden, { get: (t, k) => (k === 'listDirectory' ? async () => [] : Reflect.get(t, k)) }));
    const transcript = ['regulators', 'utilities', 'skeptic'].map((speaker) => ({ type: 'statement', speaker }));
    const rowsOf = async () => (await listDebateSessionsMeta() as { camps?: string[] }[]).map((d) => d.camps);

    await saveDebateSession({ ...debate, transcript }, 'test');
    await vi.waitFor(async () => expect(await inner.readFile('users/energy-policy/u1/debates/_index.json')).not.toBeNull());
    expect(await rowsOf()).toEqual([['utl', 'reg']]); // the row the save wrote

    fs.rmSync(path.join(root, 'blobs', 'users', 'energy-policy', 'u1', 'debates', '_index.json'));
    expect(await rowsOf()).toEqual([['utl', 'reg']]); // the full rebuild

    const guests = new AnonymousSessionStore({ baseDir: path.join(root, 'guests'), maxSessions: 3, sessionTtlMs: 60_000, maxSessionSizeBytes: 1_000_000, cleanupIntervalMs: 60_000 });
    try {
      await guests.saveDebate('s1', { ...debate, transcript });
      expect((await guests.listDebates('s1') as { camps: string[] }[])[0].camps).toEqual(['utl', 'reg']);
    } finally { guests.stop(); }
  });

  it("a delta save, a server-owned save and the Ask a Question back-fill name the topic's camps too (t/3363)", async () => {
    setUserContentBackend(new Proxy(forbidden, { get: (t, k) => (k === 'listDirectory' ? async () => [] : Reflect.get(t, k)) }));
    const index = 'users/energy-policy/u1/debates/_index.json';
    const campsOf = async (id: string) => (JSON.parse((await inner.readFile(index)) ?? '[]') as { id: string; camps: string[] }[]).find((r) => r.id === id)?.camps;
    const turn = (speaker: string) => ({ id: speaker, type: 'statement', speaker }) as never;

    const { newVersion } = await saveDebateSession(debate, 'test', { expectedVersion: 0 });
    await vi.waitFor(async () => expect(await campsOf('d1')).toEqual([]));
    const delta = await applyDebateDeltaToStorage({ debateId: 'd1', baseVersion: newVersion, newTranscriptEntries: [turn('utilities')], changedNodes: [], changedEdges: [], newMutations: [] });
    await vi.waitFor(async () => expect(await campsOf('d1')).toEqual(['utl']));

    await inner.writeFile(index, '[]');
    await saveServerOwnedFields('d1', { lead_image_attempt: { outcome: 'no-match', at: '2026-01-01T00:00:00Z' } }, delta.newVersion);
    await vi.waitFor(async () => expect(await campsOf('d1')).toEqual(['utl']));

    await inner.writeFile('users/energy-policy/u1/debates/inquiry-debate-q1.json', JSON.stringify({ id: 'q1', transcript: [turn('regulators')] }));
    await listDebateSessions();
    await vi.waitFor(async () => expect(await campsOf('q1')).toEqual(['reg']));
  });

  it('a debate, its comments and its image are saved, listed, loaded and deleted inside the topic', async () => {
    // The quota count reads the default topic too, so it needs a real (empty) store there; every other call must not touch it.
    const empty = new FilesystemBackend({ root: path.join(root, 'data') });
    const listOnly = new Proxy(forbidden, { get: (t, k) => (k === 'listDirectory' ? empty.listDirectory.bind(empty) : Reflect.get(t, k)) });
    setUserContentBackend(listOnly);

    await saveDebateSession(debate, 'test');
    // Listed BEFORE the comments file exists: the index rebuild counts `debate-*-comments.json` as a debate (t/2172 note), and whether its background run has finished is a race.
    expect((await listDebateSessionsMeta() as { id: string }[]).map((d) => d.id)).toEqual(['d1']);
    await saveDebateComments('d1', { debateId: 'd1', comments: [] });
    await storeOwnDebateLeadImage('d1', { bytes: Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000000000000', 'hex'), contentType: 'image/png', width: 1, height: 1 });
    expect(await inner.readFile('users/energy-policy/u1/debates/debate-d1.json')).toContain('one');
    expect((await loadDebateSession('d1') as { id: string }).id).toBe('d1');
    expect((await loadDebateComments('d1') as { debateId: string }).debateId).toBe('d1');

    topic.id = 'water-policy';
    expect(await listDebateSessionsMeta()).toEqual([]);
    await expect(loadDebateSession('d1')).rejects.toThrow('not found');
    await deleteDebateSession('d1');

    topic.id = 'energy-policy';
    expect((await loadDebateSession('d1') as { id: string }).id).toBe('d1');
    await deleteDebateSession('d1');
    await expect(loadDebateSession('d1')).rejects.toThrow('not found');
    expect(fs.readdirSync(path.join(root, 'blobs', 'users', 'energy-policy', 'u1', 'debates')).filter((f) => f.includes('.lead.'))).toEqual([]);
  });

  it('the debate and chat limits count the default topic and every other topic', async () => {
    const data = new FilesystemBackend({ root: path.join(root, 'data') });
    setUserContentBackend(data);
    await data.writeFile(path.join(root, 'data', 'users', 'u1', 'debates', 'debate-old.json'), '{}');
    await saveDebateSession(debate, 'test');
    topic.id = 'water-policy';
    expect((await getDebatesQuotaStatus()).current).toBe(2);
    topic.id = 'ai-policy';
    expect((await getDebatesQuotaStatus()).current).toBe(2);
  });

  it("another user's debate is read through the request topic, and the old directory-only form refuses there (t/2961)", async () => {
    const data = new FilesystemBackend({ root: path.join(root, 'data') });
    setUserContentBackend(data);
    await data.writeFile(path.join(root, 'data', 'users', 'u2', 'debates', 'debate-d1.json'), '{"title":"default topic"}');

    const scope = debatesScopeOfUser('u2');
    expect(await scope.backend.readFile(scope.join('debate-d1.json'))).toBeNull();
    expect(() => debatesDirOfUser('u2')).toThrow('not converted to topics');

    topic.id = 'ai-policy';
    expect(debatesDirOfUser('u2')).toBe(path.join(root, 'data', 'users', 'u2', 'debates'));
    expect(await debatesScopeOfUser('u2').backend.readFile(debatesScopeOfUser('u2').join('debate-d1.json'))).toContain('default topic');
  });

  it('community lead images go to the passed destination, and without one a non-default topic is refused (t/2961)', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000000000000', 'hex');
    const stored = await storeOwnDebateLeadImage('d1', { bytes: png, contentType: 'image/png', width: 1, height: 1 });
    const li = { ...stored, content_type: 'image/png' } as unknown as Parameters<typeof loadCommunityDebateLeadImage>[1];
    await expect(copyLeadImageToCommunity('u1', 'd1', 'c1', li)).rejects.toThrow('no community destination');
    await expect(loadCommunityDebateLeadImage('c1', li)).rejects.toThrow('no community destination');

    const dest = { backend: new TopicContainedBackend(inner, 'community-published', 'energy-policy'), dir: 'community-published/energy-policy/debates' };
    const out = await copyLeadImageToCommunity('u1', 'd1', 'c1', li, dest);
    expect(out).toHaveProperty('record');
    expect((await inner.readBinaryFile('community-published/energy-policy/debates/debate-c1.lead.png'))?.length).toBe(png.length);
  });

  it('a chat stays in its topic', async () => {
    const empty = new FilesystemBackend({ root: path.join(root, 'data') });
    setUserContentBackend(new Proxy(forbidden, { get: (t, k) => (k === 'listDirectory' ? empty.listDirectory.bind(empty) : Reflect.get(t, k)) }));
    await saveChatSession({ id: 'c1', title: 'hello' });
    expect((await listChatSessions() as { id: string }[]).map((c) => c.id)).toEqual(['c1']);
    topic.id = 'water-policy';
    expect(await listChatSessions()).toEqual([]);
    await expect(loadChatSession('c1')).rejects.toThrow('not found');
    topic.id = 'energy-policy';
    expect((await loadChatSession('c1') as { title: string }).title).toBe('hello');
    await deleteChatSession('c1');
    await expect(loadChatSession('c1')).rejects.toThrow('not found');
  });
});
