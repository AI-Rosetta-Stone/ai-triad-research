// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3686: the cached review queue and counts are cleared by every decision, and a second action on a decided submission says so plainly.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { runWithUser } from '../security/userContext.js';
import { communityReviewHandler } from '../community/admin/communityReviewHandler.js';
import { registerReviewHandler, clearReviewHandlers, getReviewQueue, getReviewStats, executeReviewAction } from '../community/admin/reviewRegistry.js';
import { approveSubmission, rejectSubmission } from '../community/communitySubmissions.js';
import { aiTopic } from './communityTopics.js';

let dataRoot: string;
const subsDir = () => path.join(dataRoot, 'community', '_submissions');
const pending = (id: string) => ({
  id, type: 'chat', originalId: `orig-${id}`, submittedBy: 'alice', submittedAt: '2026-06-10T00:00:00.000Z', status: 'pending',
  data: { id: `orig-${id}`, title: 'A chat', messages: [] },
});
const write = (id: string): void => { fs.mkdirSync(subsDir(), { recursive: true }); fs.writeFileSync(path.join(subsDir(), `sub-${id}.json`), JSON.stringify(pending(id))); };
const asUser = <T>(fn: () => T): T => runWithUser({ principalName: 'tester', idp: 'github', storageUserId: 'tester', isAnonymous: false }, fn);
const queued = async (): Promise<string[]> => (await asUser(() => getReviewQueue())).map(i => i.id);
const act = (action: 'promote' | 'reject', id: string) => asUser(() => executeReviewAction({ domain: 'community', groupId: `community:${id}`, action, itemIds: [id], reason: 'no' }, aiTopic));

beforeAll(() => { dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'review-fresh-')); process.env.AI_TRIAD_DATA_ROOT = dataRoot; });
afterAll(() => { clearReviewHandlers(); fs.rmSync(dataRoot, { recursive: true, force: true }); delete process.env.AI_TRIAD_DATA_ROOT; });
beforeEach(() => { fs.rmSync(path.join(dataRoot, 'community'), { recursive: true, force: true }); clearReviewHandlers(); registerReviewHandler(communityReviewHandler); });

describe('the review queue after a decision (t/3686)', () => {
  it.each([['promote', 'approved'], ['reject', 'rejected']] as const)('%s removes the item from the next load, and a second action says it was already %s', async (action, done) => {
    write('a');
    expect(await queued()).toEqual(['community:a']);
    expect((await asUser(() => getReviewStats())).total).toBe(1);

    await act(action, 'a');

    expect(await queued()).toEqual([]);
    expect((await asUser(() => getReviewStats())).total).toBe(0);
    await expect(act('promote', 'a')).rejects.toMatchObject({ statusCode: 409, message: `This was already ${done}.` });
  });

  it('a refused action also clears a stale queue (decided by another copy of the server)', async () => {
    write('a');
    expect(await queued()).toEqual(['community:a']);
    fs.writeFileSync(path.join(subsDir(), 'sub-a.json'), JSON.stringify({ ...pending('a'), status: 'approved' }));

    await expect(act('promote', 'a')).rejects.toMatchObject({ statusCode: 409 });

    expect(await queued()).toEqual([]);
  });

  it.each([['approve'], ['reject']])('%s outside the review framework clears it too', async (how) => {
    write('a');
    expect(await queued()).toEqual(['community:a']);

    await asUser(() => (how === 'approve' ? approveSubmission('a', undefined, aiTopic) : rejectSubmission('a', 'no', aiTopic.id)));

    expect(await queued()).toEqual([]);
  });
});
