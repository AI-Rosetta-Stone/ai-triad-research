// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/3009: the line the delete alert reads. The first test pins it exactly (the TL's proof of the alert rule writes this same line on staging). Then: it is
 * written only when a file under `users/` was really removed, wrappers pass the intent through, and each maintenance job logs its own name.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { log } from '../logger.js';
import { logUserFileDelete } from '../storage/deleteIntent.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { setUserContentBackend, setBriefExportBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { saveDebateSession, deleteDebateSession } from '../storage/debateStore.js';
import { deleteInquiryJobRecord, getInquiryJobsDir } from '../storage/inquiryJobStore.js';
import { resolveBriefExportJobPoll, getBriefExportJobsDir } from '../storage/briefExportJobStore.js';
import { countRunningOpedRuns } from '../storage/opedRunStore.js';
import { claimJobSlot, releaseJobSlot } from '../storage/jobSlots.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import type { StorageBackend } from '../storage/storageBackend.js';

describe('the delete line as it is emitted (t/3009#20)', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  // The alert reads the TEXT. `log.storage` already sets `component`, so the line carries the key twice and Log Analytics parses the first: the query matches the text.
  it('carries "component":"user-file-delete" in the emitted text, after the logger\'s own component', async () => {
    // Outside production the logger pretty-prints through a worker and ignores the sink, so build it as production does.
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    const { buildLogger } = await import('../logger.js');
    let text = '';
    const storage = buildLogger((chunk) => { text += chunk; }).child({ component: 'storage' });
    vi.spyOn(log.storage, 'info').mockImplementation(((obj: object, msg: string) => storage.info(obj, msg)) as never);
    logUserFileDelete('users/u1/debates/debate-x.json', { intent: 'user-delete', source: 't' });
    expect(text).toContain('"component":"user-file-delete"');
    expect(text).toContain('"intent":"user-delete"');
    expect(text.indexOf('"component":"storage"')).toBeGreaterThan(-1);
    expect(text.indexOf('"component":"storage"')).toBeLessThan(text.indexOf('"component":"user-file-delete"'));
  });
});

describe('the delete log line for user files (t/3009)', () => {
  let root: string;
  let backend: FilesystemBackend;
  let lines: unknown[][];
  const deletes = (): Record<string, unknown>[] => lines.filter((l) => l[1] === 'user file delete').map((l) => l[0] as Record<string, unknown>);
  const put = async (rel: string, content = '{}'): Promise<string> => { const p = path.join(root, rel); await backend.writeFile(p, content); return p; };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't3009-'));
    process.env.AI_TRIAD_DATA_ROOT = root;
    backend = new FilesystemBackend({ root });
    setUserContentBackend(backend);
    setBriefExportBackend(backend);
    lines = [];
    vi.spyOn(log.storage, 'info').mockImplementation(((...args: unknown[]) => { lines.push(args); }) as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.AI_TRIAD_DATA_ROOT;
    setBriefExportBackend(undefined as unknown as StorageBackend);
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); // Windows: a background index write can still be landing
  });

  it('a delete without an intent writes exactly this line', async () => {
    await backend.deleteFile(await put('users/u1/debates/debate-d1-comments.json'));
    expect(lines.filter((l) => l[1] === 'user file delete')).toEqual([
      [{ component: 'user-file-delete', intent: 'unknown', source: 'unknown', kind: 'comments', count: 1 }, 'user file delete'],
    ]);
  });

  it('writes nothing for a missing file or a file outside users/', async () => {
    await backend.deleteFile(path.join(root, 'users/u1/debates/debate-none.json'));
    await backend.deleteFile(await put('community/debates/debate-d1.json'));
    expect(deletes()).toEqual([]);
  });

  it('the topic-contained wrapper passes the intent through', async () => {
    const inner = { deleteFile: vi.fn(async () => {}) };
    const wrapped = Object.assign(Object.create(TopicContainedBackend.prototype) as TopicContainedBackend, { inner, chk: () => {} });
    await wrapped.deleteFile('users/u1/chats/chat-1.json', { intent: 'user-delete', source: 's' });
    expect(inner.deleteFile).toHaveBeenCalledWith('users/u1/chats/chat-1.json', { intent: 'user-delete', source: 's' });
  });

  it("a user's debate delete logs one user-delete line per file that existed", async () => {
    await saveDebateSession({ id: 'd1', title: 'one', transcript: [] }, 'test');
    await put('users/u1/debates/debate-d1-comments.json');
    await deleteDebateSession('d1');
    expect(deletes().map((l) => [l.intent, l.source, l.kind]).sort()).toEqual([
      ['user-delete', 'deleteDebateSession', 'comments'], ['user-delete', 'deleteDebateSession', 'debate'],
    ]);
  });

  it('each job that deletes under users/ logs its own name, never unknown', async () => {
    const old = JSON.stringify({ jobId: 'j1', runId: 'r1', status: 'running', startedAt: 1 });
    await put(path.relative(root, path.join(getInquiryJobsDir('u1'), 'job-j1.json')));
    await deleteInquiryJobRecord('j1');
    await put(path.relative(root, path.join(getBriefExportJobsDir('u1'), 'job-j1.json')), old);
    await resolveBriefExportJobPoll('j1');
    await put('users/u1/oped-runs/oped-run-r1.json', old);
    await countRunningOpedRuns('u1');
    const slot = await claimJobSlot({ backend, jobsDir: path.join(root, 'users/u1/inquiry-jobs'), cap: 1, jobId: 'j1', isLive: async () => false });
    await releaseJobSlot(backend, slot as never);
    await vi.waitFor(() => expect(deletes()).toHaveLength(4));
    expect(deletes().map((l) => [l.intent, l.source, l.kind]).sort()).toEqual([
      ['maintenance:job-records', 'countRunningOpedRuns', 'run-record'],
      ['maintenance:job-records', 'deleteBriefExportJobRecord', 'job-record'],
      ['maintenance:job-records', 'deleteInquiryJobRecord', 'job-record'],
      ['maintenance:job-records', 'releaseJobSlot', 'job-slot'],
    ]);
  });
});
