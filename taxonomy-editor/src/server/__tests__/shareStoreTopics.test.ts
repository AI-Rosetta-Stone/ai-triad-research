// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2172 slice 2b: share registries and public share copies answer for the request topic. The default topic is today's backend and path; a link made in one
 * topic is not found, refreshed or revoked in another.
 */

import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const topic = vi.hoisted(() => ({ id: 'ai-policy' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => topic.id }));

import { publicShareTarget, shareRegistryTarget, userSharesAllTopics, configureUserStoreScopes } from '../storage/userStoreScope.js';
import { readShareRegistry, updateShareRegistry } from '../storage/shareRegistry.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import { resolveDataPath } from '../config.js';
import type { TopicBlobKind } from '../storage/topicBlobKinds.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-2b-'));
const inner = new FilesystemBackend({ root });
const defaultBackend = { name: 'default' } as unknown as StorageBackend;
const configure = () => configureUserStoreScopes({
  defaultTopicId: 'ai-policy',
  topicIds: () => ['ai-policy', 'energy-policy', 'water-policy'],
  blobs: { get: (topicId: string, kind: TopicBlobKind) => new TopicContainedBackend(inner, kind, topicId) },
});

describe('share targets (t/2172 slice 2b)', () => {
  afterEach(() => { configureUserStoreScopes(null); topic.id = 'ai-policy'; });
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  it('PIN: unconfigured and the default topic are byte for byte today\'s, _local included', () => {
    for (const set of [() => {}, configure]) {
      set();
      const reg = shareRegistryTarget('_local', 'oped-shares.json', () => defaultBackend);
      expect(reg).toEqual({ backend: defaultBackend, otherTopic: false, path: path.join(resolveDataPath('users/_local'), 'oped-shares.json') });
      const copy = publicShareTarget('public/opeds', 's1.json', () => defaultBackend);
      expect(copy).toEqual({ backend: defaultBackend, otherTopic: false, path: path.join(resolveDataPath('public/opeds'), 's1.json') });
    }
  });

  it('another topic: the registry is under its users kind, the public copy under its published kind', () => {
    configure(); topic.id = 'energy-policy';
    const asked = vi.fn(() => defaultBackend);
    expect(shareRegistryTarget('u1', 'oped-shares.json', asked).path).toBe('users/energy-policy/u1/oped-shares.json');
    for (const dir of ['public/opeds', 'public/inquiries', 'public/debate-shares', 'public/chat-shares'] as const) {
      expect(publicShareTarget(dir, 's1.json', asked).path).toBe(`community-published/energy-policy/${dir}/s1.json`);
    }
    expect(asked).not.toHaveBeenCalled();
  });

  it('a share made in one topic is not found in another', async () => {
    configure(); topic.id = 'energy-policy';
    const reg = shareRegistryTarget('u1', 'oped-shares.json', () => defaultBackend);
    await updateShareRegistry(reg.backend, reg.path, 'oped', (r) => { r['set-1'] = 's1'; return { changed: true, result: undefined }; });
    const copy = publicShareTarget('public/opeds', 's1.json', () => defaultBackend);
    await copy.backend.writeFile(copy.path, '{"share":"energy"}');

    topic.id = 'water-policy';
    const otherReg = shareRegistryTarget('u1', 'oped-shares.json', () => defaultBackend);
    expect(await readShareRegistry(otherReg.backend, otherReg.path)).toEqual({});
    const otherCopy = publicShareTarget('public/opeds', 's1.json', () => defaultBackend);
    expect(await otherCopy.backend.readFile(otherCopy.path)).toBeNull();

    topic.id = 'energy-policy';
    expect(await readShareRegistry(reg.backend, reg.path)).toEqual({ 'set-1': 's1' });
    expect(await copy.backend.readFile(copy.path)).toBe('{"share":"energy"}');
  });
});

describe('a user\'s shares across topics (t/2172)', () => {
  const none = () => ({}) as never;
  afterEach(() => { configureUserStoreScopes(null); });

  it('unconfigured, and _local: today\'s registry alone', () => {
    expect(userSharesAllTopics('u1', 'chat-shares.json', 'public/chat-shares', none)).toHaveLength(1);
  });

  it('every topic\'s registry and public copy, the default first, each the same place its own request would use', () => {
    configureUserStoreScopes({ defaultTopicId: 'ai-policy', topicIds: () => ['energy-policy', 'ai-policy', 'water-policy'], blobs: { get: () => ({}) as never } });
    const all = userSharesAllTopics('u1', 'chat-shares.json', 'public/chat-shares', none);
    expect(all.map((s) => [s.registry.otherTopic, s.registry.path.replace(/\\/g, '/').replace(/^.*\/users\/u1/, 'users/u1')])).toEqual([
      [false, 'users/u1/chat-shares.json'],
      [true, 'users/energy-policy/u1/chat-shares.json'],
      [true, 'users/water-policy/u1/chat-shares.json'],
    ]);
    expect(all[1]!.publicCopy('s1.json').path).toBe('community-published/energy-policy/public/chat-shares/s1.json');
    expect(all[0]!.publicCopy('s1.json').otherTopic).toBe(false);
    expect(userSharesAllTopics('_local', 'chat-shares.json', 'public/chat-shares', none)).toHaveLength(1);
  });
});
