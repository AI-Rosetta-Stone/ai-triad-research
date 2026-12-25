// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/2172 2a: signed-in op-ed sets and inquiry results answer for the request topic (that topic's `users` blob store, never the default backend), and anonymous op-ed
 * sets are refused under a non-default topic until their expiry sweep covers it.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const state = vi.hoisted(() => ({ topic: 'energy-policy', anon: false, user: 'u1' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => state.topic }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => state.anon, getStorageUserId: () => state.user }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveOpedSetInProgress, loadOpedSetInProgress, listOpedSets, deleteOpedSet, getOpedSetsQuotaStatus } from '../storage/opedStore.js';
import { saveInquiryResult, listInquiryResults, loadInquiryResult, type InquiryResultSummary } from '../storage/inquiryResultStore.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { setUserContentBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import type { InquiryResult } from '../../../../lib/inquiry/index.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

describe('op-ed sets and inquiry results under a non-default topic (t/2172 2a)', () => {
  let root: string;
  let inner: FilesystemBackend;
  let data: FilesystemBackend;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-oped-'));
    process.env.AI_TRIAD_DATA_ROOT = path.join(root, 'data');
    inner = new FilesystemBackend({ root: path.join(root, 'blobs') });
    data = new FilesystemBackend({ root: path.join(root, 'data') });
    setUserContentBackend(data);
    configureUserStoreScopes({ requestContext: async () => nonAiTopicContext(), defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy'], blobs: { get: (id, kind) => new TopicContainedBackend(inner, kind, id) } });
    Object.assign(state, { topic: 'energy-policy', anon: false, user: 'u1' });
  });
  afterEach(() => {
    configureUserStoreScopes(null);
    delete process.env.AI_TRIAD_DATA_ROOT;
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('an op-ed set stays in its topic, and the limit counts every topic', async () => {
    await saveOpedSetInProgress('s1', { a: 1 });
    expect(await inner.readFile('users/energy-policy/u1/oped-sets/oped-set-s1.json.inprogress')).toContain('"a"');
    expect(await loadOpedSetInProgress('s1')).toEqual({ a: 1 });
    await data.writeFile(path.join(root, 'data', 'users', 'u1', 'oped-sets', 'oped-set-old.json'), '{}');
    await inner.writeFile('users/energy-policy/u1/oped-sets/oped-set-new.json', '{}');
    expect((await getOpedSetsQuotaStatus()).current).toBe(2);
    state.topic = 'ai-policy';
    expect((await getOpedSetsQuotaStatus()).current).toBe(2);
    expect(await loadOpedSetInProgress('s1')).toBeNull();
    expect(await listOpedSets()).toEqual([]);
    state.topic = 'energy-policy';
    await deleteOpedSet('new');
    expect(await inner.readFile('users/energy-policy/u1/oped-sets/oped-set-new.json')).toBeNull();
  });

  it('an anonymous visitor is refused under a non-default topic and served under the default one', async () => {
    Object.assign(state, { anon: true, user: 'anon-11111111-2222-4333-8444-555555555555' });
    await expect(listOpedSets()).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('not available under this topic') });
    state.topic = 'ai-policy';
    expect(await listOpedSets()).toEqual([]);
  });

  it('an inquiry result stays in its topic', async () => {
    const summary: InquiryResultSummary = { jobId: 'j1', question: 'q', debateId: null, truncated: false, createdAt: '2026-12-23T00:00:00Z' };
    await saveInquiryResult('j1', {} as InquiryResult, summary);
    expect(await inner.readFile('users/energy-policy/u1/inquiry-results/inquiry-j1.json')).not.toBeNull();
    expect((await listInquiryResults()).map((r) => r.jobId)).toEqual(['j1']);
    state.topic = 'ai-policy';
    expect(await listInquiryResults()).toEqual([]);
    expect(await loadInquiryResult('j1')).toBeNull();
  });
});
