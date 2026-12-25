// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2172 2a: the per-user stores answer for the request topic. The default topic (and an unconfigured server) is today's backend and path; another topic is its own
 * `users` blob backend with '/'-joined names, and the same user id and file name in two topics never meet.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const topic = vi.hoisted(() => ({ id: 'ai-policy', reads: 0 }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => { topic.reads++; return topic.id; } }));

import { userStoreScope, configureUserStoreScopes } from '../storage/userStoreScope.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import { resolveDataPath } from '../config.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-2a-'));
const inner = new FilesystemBackend({ root });
const defaultBackend = { name: 'default' } as unknown as StorageBackend;
const blobs = { get: vi.fn((topicId: string, kind: 'users') => new TopicContainedBackend(inner, kind, topicId) as StorageBackend) };
const configure = () => configureUserStoreScopes({ requestContext: async () => nonAiTopicContext(), defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy', 'water-policy'], blobs: blobs as never });

describe('userStoreScope (t/2172 2a)', () => {
  afterEach(() => { configureUserStoreScopes(null); topic.id = 'ai-policy'; topic.reads = 0; blobs.get.mockClear(); });

  it('unconfigured: today\'s backend and path, and the request topic is never read', () => {
    const s = userStoreScope('u1', 'oped-runs', () => defaultBackend);
    expect(s.backend).toBe(defaultBackend);
    expect(s.dir).toBe(resolveDataPath('users/u1/oped-runs'));
    expect(s.join('a', 'b.json')).toBe(path.join(resolveDataPath('users/u1/oped-runs'), 'a', 'b.json'));
    expect(topic.reads).toBe(0);
  });

  it('PIN: the default topic is byte for byte today\'s, including _local', () => {
    configure();
    expect(userStoreScope('u1', 'brief-exports', () => defaultBackend).dir).toBe(resolveDataPath('users/u1/brief-exports'));
    expect(userStoreScope('_local', 'brief-exports', () => defaultBackend).dir).toBe(resolveDataPath('brief-exports'));
    expect(userStoreScope('u1', 'brief-templates', () => defaultBackend).backend).toBe(defaultBackend);
    expect(blobs.get).not.toHaveBeenCalled();
  });

  it('another topic: its own users blob backend and \'/\'-joined names; the default backend is never asked', () => {
    configure(); topic.id = 'energy-policy';
    const asked = vi.fn(() => defaultBackend);
    const s = userStoreScope('u1', 'brief-exports', asked);
    expect(s.dir).toBe('users/energy-policy/u1/brief-exports');
    expect(s.join('export-1', 'record.json')).toBe('users/energy-policy/u1/brief-exports/export-1/record.json');
    expect(blobs.get).toHaveBeenCalledWith('energy-policy', 'users');
    expect(asked).not.toHaveBeenCalled();
  });

  it('the same user and file name in two topics never meet', async () => {
    configure();
    for (const [id, body] of [['energy-policy', 'E'], ['water-policy', 'W']] as const) {
      topic.id = id;
      const s = userStoreScope('u1', 'oped-runs', () => defaultBackend);
      await s.backend.writeFile(s.join('r.json'), body);
    }
    topic.id = 'energy-policy';
    const s = userStoreScope('u1', 'oped-runs', () => defaultBackend);
    expect(await s.backend.readFile(s.join('r.json'))).toBe('E');
    await expect(s.backend.readFile('users/water-policy/u1/oped-runs/r.json')).rejects.toMatchObject({ code: 'TOPIC_PATH_ESCAPE' });
  });

  it('another topic refuses _local and a user id that escapes', () => {
    configure(); topic.id = 'energy-policy';
    expect(() => userStoreScope('_local', 'oped-runs', () => defaultBackend)).toThrow();
    expect(() => userStoreScope('../u2', 'oped-runs', () => defaultBackend)).toThrow();
  });
});
