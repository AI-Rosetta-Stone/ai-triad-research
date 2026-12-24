// @vitest-environment node
//
// t/2176 removal slice (t/3071): remove, rename and the op-ed share registry work inside one topic's own stores, on a real tmp state root.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { defaultDeletes, userBackend } = vi.hoisted(() => {
  const deletes: string[] = [];
  return {
    defaultDeletes: deletes,
    userBackend: {
      backendName: 'default-user-content',
      readFile: async () => null,
      writeFile: async () => { throw new Error('a non-default topic wrote the default store'); },
      deleteFile: async (p: string) => { deletes.push(p); },
    },
  };
});
vi.mock('../storage/fileIO.js', async (orig) => ({ ...(await orig<typeof import('../storage/fileIO.js')>()), getUserContentBackend: () => userBackend }));

import { createTopicBlobBackends } from '../storage/topicBlobBackends.js';
import { communityStoreScope, communityGlossaryScope, communityShareRegistryScope, configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { removeCommunityItem } from '../community/communityRemoval.js';
import { renameCommunityItem } from '../community/communityRename.js';
import { getCommunityOpedShareEntry, mintCommunityOpedShare } from '../community/communityOpedShares.js';
import * as userContext from '../security/userContext.js';

const admin = { principalName: 'admin', idp: 'github', storageUserId: 'admin', isAnonymous: false };
const IDS = ['ai', 'energy', 'water'];
let root: string;
const topics = {
  defaultId: 'ai',
  forTopic: (id: string) => {
    if (!IDS.includes(id)) throw Object.assign(new Error('unknown_topic'), { code: 'unknown_topic' });
    return { id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') } as never;
  },
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-removal-topic-'));
  defaultDeletes.length = 0;
  configureCommunityTopicStores({ defaultTopicId: 'ai', blobs: createTopicBlobBackends({ topics, env: 'prod' }) });
});
afterEach(() => { configureCommunityTopicStores(null); fs.rmSync(root, { recursive: true, force: true }); });

async function seedDebate(topicId: string): Promise<string[]> {
  const scope = communityStoreScope(topicId, 'debates');
  const glossary = communityGlossaryScope(topicId);
  const names = [scope.file('debate-d1.json'), scope.file('debate-d1-diagnostics.json')];
  for (const n of names) await scope.backend.writeFile(n, JSON.stringify({ id: 'd1', title: 'Old' }));
  await glossary.backend.writeFile(`${glossary.dir}/debate-d1-glossary.json`, '{"entries":[]}');
  return names;
}
const present = async (topicId: string): Promise<boolean[]> => {
  const scope = communityStoreScope(topicId, 'debates');
  const glossary = communityGlossaryScope(topicId);
  return [
    (await scope.backend.readFile(scope.file('debate-d1.json'))) !== null,
    (await scope.backend.readFile(scope.file('debate-d1-diagnostics.json'))) !== null,
    (await glossary.backend.readFile(`${glossary.dir}/debate-d1-glossary.json`)) !== null,
  ];
};

describe('community removal and rename are per topic (t/2176, t/3071)', () => {
  it('removes the item, its diagnostics and its admin glossary from that topic only, and audits it there', async () => {
    await seedDebate('energy');
    await seedDebate('water');

    await userContext.runWithUser(admin, () => removeCommunityItem('debates', 'd1', 'test', 'energy'));

    expect(await present('energy')).toEqual([false, false, false]);
    expect(await present('water')).toEqual([true, true, true]);
    const audit = communityStoreScope('energy', '_removals');
    expect(await audit.backend.listDirectory(audit.dir)).toHaveLength(1);
  });

  it('an item that only another topic has is not found', async () => {
    await seedDebate('water');
    await expect(userContext.runWithUser(admin, () => removeCommunityItem('debates', 'd1', undefined, 'energy'))).rejects.toMatchObject({ statusCode: 404 });
    expect(await present('water')).toEqual([true, true, true]);
  });

  it('renames in the topic\'s store, with the audit record in the same topic', async () => {
    await seedDebate('energy');

    await userContext.runWithUser(admin, () => renameCommunityItem('debates', 'd1', 'New', { by: 'github:admin', topicId: 'energy' }));

    const scope = communityStoreScope('energy', 'debates');
    expect(JSON.parse((await scope.backend.readFile(scope.file('debate-d1.json')))!).title).toBe('New');
    const edits = communityStoreScope('energy', '_edits');
    expect(await edits.backend.listDirectory(edits.dir)).toHaveLength(1);
  });

  it('each topic has its own share registry, in the private moderation kind', async () => {
    const shareId = await mintCommunityOpedShare('o1', 'owner', 'energy');

    expect((await getCommunityOpedShareEntry('o1', 'energy'))?.shareId).toBe(shareId);
    expect(await getCommunityOpedShareEntry('o1', 'water')).toBeNull();
    expect(communityShareRegistryScope('energy').name).toBe('community-moderation/energy/oped-shares.json');
  });
});
