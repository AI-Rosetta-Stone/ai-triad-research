// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2172 (Security p/228#123): the op-ed run cap bounds spend, so its cross-replica count is site-wide. A running record made under one topic counts under another,
 * even with the per-topic user stores configured.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';

const topic = vi.hoisted(() => ({ id: 'energy-policy' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => topic.id }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { upsertOpedRun, countRunningOpedRuns } from '../storage/opedRunStore.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { setUserContentBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

describe('op-ed run cap across topics (t/2172)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-cap-'));
  afterEach(() => { configureUserStoreScopes(null); resetUserContentBackendForTests(); delete process.env.AI_TRIAD_DATA_ROOT; fs.rmSync(root, { recursive: true, force: true }); });

  it('a running record made under topic A counts under topic B', async () => {
    process.env.AI_TRIAD_DATA_ROOT = root;
    setUserContentBackend(new FilesystemBackend({ root }));
    configureUserStoreScopes({ requestContext: async () => nonAiTopicContext(), defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy', 'water-policy'], blobs: { get: () => { throw new Error('the run records must not go to a per-topic store'); } } });
    topic.id = 'energy-policy';
    await upsertOpedRun({ runId: 'run-1', userId: 'u1', setId: 'set-1', status: 'running', perVoice: {}, startedAt: Date.now() });
    topic.id = 'water-policy';
    expect(await countRunningOpedRuns('u1')).toBe(1);
  });
});
