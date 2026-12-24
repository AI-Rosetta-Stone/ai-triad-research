// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2176 submissions slice: submit, list, approve and reject work inside one topic's own stores, on a real tmp state root, with a second topic and the default present.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { defaultWrites } = vi.hoisted(() => ({ defaultWrites: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    backendName: 'default-user-content',
    readFile: async () => null,
    listDirectory: async () => [],
    writeFile: async (p: string) => { defaultWrites.push(p); },
    deleteFile: async () => undefined,
  }),
}));

import { createTopicBlobBackends } from '../storage/topicBlobBackends.js';
import { communityStoreScope, configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { submitToCommunity, listSubmissions, approveSubmission, rejectSubmission } from '../community/communitySubmissions.js';
import { getCommunityOpedShareEntry } from '../community/communityOpedShares.js';
import { mintAndProjectCommunityOpEd } from '../community/communityRead.js';
import * as userContext from '../security/userContext.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const user = { principalName: 'someone', idp: 'github', storageUserId: 'someone', isAnonymous: false };
const IDS = ['ai', 'energy', 'water'];
const energy = nonAiTopicContext({ id: 'energy' });
const water = nonAiTopicContext({ id: 'water' });
const chat = { id: 'c1', title: 'A chat', transcript: [] };
let root: string;
const topics = {
  defaultId: 'ai',
  forTopic: (id: string) => {
    if (!IDS.includes(id)) throw Object.assign(new Error('unknown_topic'), { code: 'unknown_topic' });
    return { id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') } as never;
  },
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-submit-topic-'));
  defaultWrites.length = 0;
  configureCommunityTopicStores({ defaultTopicId: 'ai', blobs: createTopicBlobBackends({ topics, env: 'prod' }) });
});
afterEach(() => { configureCommunityTopicStores(null); fs.rmSync(root, { recursive: true, force: true }); });

const submit = (type: 'chat' | 'oped', data: unknown): Promise<{ submissionId: string }> =>
  userContext.runWithUser(user, () => submitToCommunity(type, data, undefined, energy));
const statuses = async (topicId: string): Promise<string[]> => (await listSubmissions(undefined, topicId) as { status: string }[]).map((s) => s.status);
const item = async (topicId: string, collection: 'chats' | 'opeds', name: string): Promise<string | null> => {
  const scope = communityStoreScope(topicId, collection);
  return scope.backend.readFile(scope.file(name));
};

describe('community submissions are per topic (t/2176)', () => {
  it('submit writes only to that topic\'s queue', async () => {
    await submit('chat', chat);

    expect(await statuses('energy')).toEqual(['pending']);
    expect(await statuses('water')).toEqual([]);
    expect(await statuses('ai')).toEqual([]);
    expect(defaultWrites).toEqual([]);
  });

  it('approve publishes into that topic\'s collection and marks that queue\'s entry', async () => {
    const { submissionId } = await submit('chat', chat);

    const { communityId } = await userContext.runWithUser(user, () => approveSubmission(submissionId, undefined, energy));

    expect(await item('energy', 'chats', `chat-${communityId}.json`)).not.toBeNull();
    expect(await item('water', 'chats', `chat-${communityId}.json`)).toBeNull();
    expect(await statuses('energy')).toEqual(['approved']);
    expect(defaultWrites).toEqual([]);
  });

  it('approving an op-ed publishes the item but shares nothing publicly, and a manual share is refused (t/3087)', async () => {
    const { submissionId } = await submit('oped', { id: 's1', set_id: 's1', topic: 'Grid policy', opeds: [{ id: 'o1', title: 'T', body: 'B' }] });

    const { communityId } = await userContext.runWithUser(user, () => approveSubmission(submissionId, undefined, energy));

    expect(await item('energy', 'opeds', `oped-${communityId}.json`)).not.toBeNull();
    expect(await getCommunityOpedShareEntry(communityId, 'energy')).toBeNull();
    expect(defaultWrites).toEqual([]);
    await expect(mintAndProjectCommunityOpEd(communityId, '', 'energy')).rejects.toMatchObject({ statusCode: 409 });
  });

  it('another topic cannot approve or reject the submission: 404, and it stays pending', async () => {
    const { submissionId } = await submit('chat', chat);

    await expect(userContext.runWithUser(user, () => approveSubmission(submissionId, undefined, water))).rejects.toMatchObject({ statusCode: 404 });
    await expect(rejectSubmission(submissionId, undefined, 'water')).rejects.toMatchObject({ statusCode: 404 });
    await expect(rejectSubmission(submissionId, undefined, 'ai')).rejects.toMatchObject({ statusCode: 404 });
    expect(await statuses('energy')).toEqual(['pending']);

    await rejectSubmission(submissionId, 'no', 'energy');
    expect(await statuses('energy')).toEqual(['rejected']);
  });
});
