// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3362: the community lists of debates and chats name the camps of the request's topic (the two-pack fixture's pack B), and the AI topic's lists are unchanged.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const h = vi.hoisted(() => ({ defaultFiles: new Map<string, string>() }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    backendName: 'default-user-content',
    readFile: async (p: string) => h.defaultFiles.get(path.basename(p)) ?? null,
    listDirectory: async (dir: string) => [...h.defaultFiles.keys()].filter((f) => dir.endsWith(f.startsWith('chat-') ? 'chats' : 'debates')),
    writeFile: async () => undefined,
    deleteFile: async () => undefined,
  }),
}));

import { createTopicBlobBackends } from '../storage/topicBlobBackends.js';
import { communityStoreScope, configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { listCommunityChats, listCommunityDebates } from '../community/communityRead.js';
import { createTopicContext, parseTopicManifest, BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';

const PACK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'lib', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(PACK, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: PACK });

let root: string;
const topics = {
  defaultId: BUILTIN_AI_CONTEXT.id,
  forTopic: (id: string) => ({ id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') }) as never,
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-list-camps-'));
  h.defaultFiles.clear();
  configureCommunityTopicStores({ defaultTopicId: BUILTIN_AI_CONTEXT.id, blobs: createTopicBlobBackends({ topics, env: 'prod' }) });
});
afterEach(() => { configureCommunityTopicStores(null); fs.rmSync(root, { recursive: true, force: true }); });

const debate = (speakers: string[]) => JSON.stringify({ id: 'd1', title: 'D', transcript: speakers.map((speaker, i) => ({ id: `E${i}`, type: 'statement', speaker })) });
const chat = (pover: string) => JSON.stringify({ id: 'c1', title: 'C', pover });
const put = async (collection: 'chats' | 'debates', name: string, body: string): Promise<void> => {
  const scope = communityStoreScope(orchard.id, collection);
  await scope.backend.writeFile(scope.file(name), body);
};
const rows = async (list: Promise<unknown[]>) => await list as { camps?: string[]; pover?: string }[];

describe('community list camps follow the topic (t/3362)', () => {
  it('names another topic\'s camps on its debates and chats, and not the AI camps', async () => {
    await put('debates', 'debate-d1.json', debate(['critic', 'grower', 'prometheus', 'moderator']));
    await put('chats', 'chat-c1.json', chat('broker'));

    expect((await rows(listCommunityDebates(orchard)))[0].camps).toEqual(['grw', 'crt']);
    expect((await rows(listCommunityChats(orchard)))[0].pover).toBe('broker');
  });

  it('drops a pover that is not one of the topic\'s camps', async () => {
    await put('chats', 'chat-c1.json', chat('accelerationist'));

    expect((await rows(listCommunityChats(orchard)))[0]).not.toHaveProperty('pover');
  });

  it('leaves the AI topic\'s lists as they were, legacy speaker names included', async () => {
    h.defaultFiles.set('debate-d1.json', debate(['cassandra', 'accelerationist', 'grower']));
    h.defaultFiles.set('chat-c1.json', chat('safetyist'));

    expect((await rows(listCommunityDebates(BUILTIN_AI_CONTEXT)))[0].camps).toEqual(['acc', 'skp']);
    expect((await rows(listCommunityChats(BUILTIN_AI_CONTEXT)))[0].pover).toBe('safetyist');
  });
});
