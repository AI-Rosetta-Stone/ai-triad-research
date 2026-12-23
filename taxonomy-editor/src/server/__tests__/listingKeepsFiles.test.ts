// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/3008 (prevention for t/2970): listing a user store leaves every file that was already there byte for byte, whatever it is: unknown, malformed, a leftover
 * partial write, an earlier casualty. One case per store. And the anonymous session sweep keeps a session whose age it cannot tell.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listDebateSessions, listChatSessions } from '../storage/debateStore.js';
import { listOpedSets } from '../storage/opedStore.js';
import { listInquiryResults } from '../storage/inquiryResultStore.js';
import { listBriefExports } from '../storage/briefExportStore.js';
import { listTemplates } from '../storage/templateStore.js';
import { AnonymousSessionStore } from '../storage/anonymousSessionStore.js';
import { setUserContentBackend, setBriefExportBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const JUNK: Record<string, string> = {
  'unknown.bin': 'x\u0000y', 'notes.json': '{"keep":true}', 'broken.json': '{"cut off', '_index.json.bak': 'old',
  'debate-bad.json': 'not json', 'debate-undefined.json': '{"comments":[]}', 'chat-bad.json': 'not json', 'oped-set-bad.json': '{', 'oped-set-x.json.inprogress': '{"partial":1}',
  'mine-debate.json': 'not json', 'cli-runs/odd.txt': 'odd', 'cli-runs/bad-debate.json': '{', 'sub/nested.json': '1',
};

describe('listing a user store removes and changes nothing (t/3008)', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't3008-'));
    process.env.AI_TRIAD_DATA_ROOT = root;
    const backend = new FilesystemBackend({ root });
    setUserContentBackend(backend);
    setBriefExportBackend(backend);
  });
  afterEach(() => {
    delete process.env.AI_TRIAD_DATA_ROOT;
    setBriefExportBackend(undefined as unknown as StorageBackend);
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); // Windows: a background index write can still be landing
  });

  it.each([
    ['debates', listDebateSessions], ['chats', listChatSessions], ['oped-sets', listOpedSets],
    ['inquiry-results', listInquiryResults], ['brief-exports', listBriefExports], ['brief-templates', listTemplates],
  ] as const)('%s', async (folder, list) => {
    const dir = path.join(root, 'users', 'u1', folder);
    for (const [name, content] of Object.entries(JUNK)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
    }
    await list();
    await list();
    await new Promise((r) => setTimeout(r, 50)); // any fire-and-forget work a listing started
    for (const [name, content] of Object.entries(JUNK)) expect(fs.readFileSync(path.join(dir, name), 'utf-8'), name).toBe(content);
  });

  it('the anonymous session sweep keeps a session whose marker is not a valid date, and removes a dated expired one', async () => {
    const baseDir = path.join(root, 'anon');
    for (const [name, marker] of [['torn', ''], ['junk', 'yesterday'], ['old', '1000000000000']] as const) {
      fs.mkdirSync(path.join(baseDir, name), { recursive: true });
      fs.writeFileSync(path.join(baseDir, name, '.last-access'), marker);
    }
    const store = new AnonymousSessionStore({ baseDir, sessionTtlMs: 1000, cleanupIntervalMs: 3_600_000 });
    await store.cleanup();
    expect(fs.readdirSync(baseDir).sort()).toEqual(['junk', 'torn']);
  });
});
