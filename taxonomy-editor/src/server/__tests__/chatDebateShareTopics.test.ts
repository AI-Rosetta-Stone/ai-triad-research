// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2172: chat and debate shares answer for the request topic. The default topic is today's backend and path; under another topic nothing touches the default
 * backend, and a link made in one topic is not found or revoked in another.
 */

import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import type { TopicBlobKind } from '../storage/topicBlobKinds.js';
import type { TopicContext } from '../../../../lib/topic/context.js';

const h = vi.hoisted(() => ({ topic: 'ai-policy', files: new Map<string, string>(), draws: [] as Buffer[] }));

// Real randomness unless a test queues the next draws.
vi.mock('crypto', async (orig) => {
  const actual = await orig<typeof import('crypto')>();
  const randomBytes = (n: number) => h.draws.shift() ?? actual.randomBytes(n);
  return { ...actual, default: { ...actual, randomBytes }, randomBytes };
});

vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => h.topic }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), getStorageUserId: () => 'u1' }));
vi.mock('../storage/debateStore.js', () => ({ loadDebateSession: async (id: string) => ({ id, title: `debate in ${h.topic}`, transcript: [] }) }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  // The default container. It must never be asked under a non-default topic.
  getUserContentBackend: () => {
    if (h.topic !== 'ai-policy') throw new Error('default container used under another topic');
    return {
      name: 'default',
      readFile: async (p: string) => h.files.get(p) ?? null,
      writeFile: async (p: string, c: string) => { h.files.set(p, c); },
      deleteFile: async (p: string) => { h.files.delete(p); },
    };
  },
}));

import * as chat from '../chatShareStore.js';
import * as debate from '../debateShareStore.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import { resolveDataPath } from '../config.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-shares-'));
const inner = new FilesystemBackend({ root });
const ctx = { camps: [] } as unknown as TopicContext;

const stores = [
  { name: 'chat', dir: 'public/chat-shares', registry: 'chat-shares.json', mod: chat, create: () => chat.createShare('c1', 'u1', { title: 't', messages: [] }, ctx) },
  { name: 'debate', dir: 'public/debate-shares', registry: 'debate-shares.json', mod: debate, create: () => debate.createShare('d1', 'u1', ctx) },
] as const;

describe.each(stores)('$name shares and the request topic (t/2172)', ({ dir, registry, mod, create }) => {
  beforeAll(() => configureUserStoreScopes({
    requestContext: async () => nonAiTopicContext(),
    defaultTopicId: 'ai-policy',
    topicIds: () => ['ai-policy', 'energy-policy', 'water-policy'],
    blobs: { get: (topicId: string, kind: TopicBlobKind) => new TopicContainedBackend(inner, kind, topicId) },
  }));
  afterEach(() => { h.topic = 'ai-policy'; h.files.clear(); h.draws.length = 0; });
  afterAll(() => { configureUserStoreScopes(null); });

  it('PIN: the default topic keeps today\'s paths on the default container', async () => {
    const share = await create();
    expect([...h.files.keys()].sort()).toEqual([
      path.join(resolveDataPath(dir), `${share.id}.json`),
      path.join(resolveDataPath('users/u1'), registry),
    ].sort());
  });

  it('an id that would start with a dash is drawn again, so another topic can store it (t/3033)', async () => {
    h.topic = 'energy-policy';
    h.draws.push(Buffer.alloc(16, 0xf8), Buffer.alloc(16, 0));
    const share = await create();
    expect(share.id).toBe('A'.repeat(22));
    expect((await mod.loadShare(share.id))?.id).toBe(share.id);
  });

  it('another topic: its own registry and public copy, not found or revoked elsewhere', async () => {
    h.topic = 'energy-policy';
    const share = await create();
    expect((await mod.loadShare(share.id))?.id).toBe(share.id);
    expect(Object.values((await mod.readRegistry()).registry.shares)).toEqual([share.id]);
    expect(h.files.size).toBe(0);

    h.topic = 'water-policy';
    expect(await mod.loadShare(share.id)).toBeNull();
    expect((await mod.readRegistry()).registry.shares).toEqual({});
    await mod.revokeShare(share.id);

    h.topic = 'ai-policy';
    expect(await mod.loadShare(share.id)).toBeNull();

    h.topic = 'energy-policy';
    expect((await mod.loadShare(share.id))?.id).toBe(share.id);
    await mod.revokeShare(share.id);
    expect(await mod.loadShare(share.id)).toBeNull();
  });
});

afterAll(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
