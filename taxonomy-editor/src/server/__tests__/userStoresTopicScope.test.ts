// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2172 2a (Quality on #8356): the brief-export and brief-template STORES themselves answer for the request topic. Under a non-default topic every read, write and delete
 * goes to that topic's blob store (exports: `brief-exports`, with the 30-day delete rule; templates: `users`, kept, t/2948) and never to the default backend, and one topic never sees another's records. Reverting either store to its own paths fails here.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const topic = vi.hoisted(() => ({ id: 'energy-policy' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => topic.id }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveBriefExport, listBriefExports, loadBriefExportRecord, loadBriefArtifact, deleteBriefExport, getBriefExportsQuotaStatus, type BriefExportRecord } from '../storage/briefExportStore.js';
import { saveTemplate, listTemplates, loadTemplateBytes, deleteTemplate } from '../storage/templateStore.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { setBriefExportBackend, resetUserContentBackendForTests, setUserContentBackend } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import { BRIEF_ARTIFACTS } from '../../../../lib/brief/types.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

/** A default backend that fails the test on any use. */
const forbidden = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : () => { throw new Error(`the default backend was used under a non-default topic: ${String(k)}`); }) }) as StorageBackend;

const record = { exportId: 'ex1', debateId: 'd1' } as unknown as BriefExportRecord;
const template = { templateId: 't1', name: 'one', size: 3, createdAt: '2026-12-23T00:00:00Z' };

describe('the brief-export and template stores under a non-default topic (t/2172 2a)', () => {
  let root: string;
  let inner: FilesystemBackend;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2172-stores-'));
    inner = new FilesystemBackend({ root });
    setBriefExportBackend(forbidden);
    setUserContentBackend(forbidden);
    configureUserStoreScopes({ requestContext: async () => nonAiTopicContext(), defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy', 'water-policy'], blobs: { get: (id, kind) => new TopicContainedBackend(inner, kind, id) } });
    topic.id = 'energy-policy';
  });
  afterEach(() => {
    configureUserStoreScopes(null);
    delete process.env.AI_TRIAD_DATA_ROOT;
    setBriefExportBackend(undefined as unknown as StorageBackend);
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('brief exports: save, list, load and delete stay in the topic, and another topic sees none of it', async () => {
    await saveBriefExport(record, [{ name: BRIEF_ARTIFACTS.pptx, bytes: new Uint8Array([1, 2, 3]) }]);
    expect((await listBriefExports()).map((e) => e.exportId)).toEqual(['ex1']);
    expect(await loadBriefExportRecord('ex1')).toMatchObject({ exportId: 'ex1' });
    expect(await loadBriefArtifact('ex1', BRIEF_ARTIFACTS.pptx)).toEqual({ bytes: Buffer.from([1, 2, 3]) });
    expect(await inner.readFile('brief-exports/energy-policy/u1/brief-exports/export-ex1/record.json')).toContain('ex1');

    topic.id = 'water-policy';
    expect(await listBriefExports()).toEqual([]);
    expect(await loadBriefExportRecord('ex1')).toBeNull();
    await deleteBriefExport('ex1'); // another topic's delete must not reach energy-policy
    topic.id = 'energy-policy';
    expect(await loadBriefExportRecord('ex1')).not.toBeNull();

    await deleteBriefExport('ex1');
    expect(await loadBriefExportRecord('ex1')).toBeNull();
    await vi.waitFor(async () => expect(await listBriefExports()).toEqual([])); // the index removal is fire-and-forget: wait, or it runs after the topic setup is gone
  });

  it('the export quota counts every topic, so it does not grow with the number of topics (t/2172#40)', async () => {
    setBriefExportBackend(inner); // the default topic is read too when counting
    process.env.AI_TRIAD_DATA_ROOT = root; // and its paths are under the data root
    await saveBriefExport(record, []);
    topic.id = 'water-policy';
    await saveBriefExport({ ...record, exportId: 'ex2' }, []);
    expect((await listBriefExports()).map((e) => e.exportId)).toEqual(['ex2']); // the list stays per topic
    expect((await getBriefExportsQuotaStatus()).current).toBe(2);
    topic.id = 'ai-policy';
    expect((await getBriefExportsQuotaStatus()).current).toBe(2);
  });

  it('brief templates: save, list, load and delete stay in the topic, and another topic sees none of it', async () => {
    await saveTemplate(template, Buffer.from([9, 8, 7]));
    expect((await listTemplates()).map((t) => t.templateId)).toEqual(['t1']);
    expect(await loadTemplateBytes('t1')).toEqual(Buffer.from([9, 8, 7]));
    expect(await inner.readFile('users/energy-policy/u1/brief-templates/template-t1/record.json')).toContain('one');

    topic.id = 'water-policy';
    expect(await listTemplates()).toEqual([]);
    await expect(loadTemplateBytes('t1')).rejects.toThrow('was not found');
    await deleteTemplate('t1');
    topic.id = 'energy-policy';
    expect(await loadTemplateBytes('t1')).toEqual(Buffer.from([9, 8, 7]));

    await deleteTemplate('t1');
    await expect(loadTemplateBytes('t1')).rejects.toThrow('was not found');
    expect(await listTemplates()).toEqual([]);
  });
});
