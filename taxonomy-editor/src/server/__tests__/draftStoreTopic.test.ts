// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2176 drafts slice: a draft keeps the topic it was created under, and finalizing it writes that topic's review queue.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { files, userBackend } = vi.hoisted(() => {
  const store = new Map<string, string>();
  // As the real backends do: a data-root path and its root-relative form name the same file.
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^.*?(?=community\/)/, '');
  return {
    files: store,
    userBackend: {
      backendName: 'default-user-content',
      readFile: async (p: string) => store.get(norm(p)) ?? null,
      writeFile: async (p: string, c: string) => { store.set(norm(p), c); },
      writeFileIfAbsent: async (p: string, c: string) => { if (store.has(norm(p))) return 'exists' as const; store.set(norm(p), c); return 'created' as const; },
      deleteFile: async (p: string) => { store.delete(norm(p)); },
      listDirectory: async (d: string) => [...store.keys()].filter(k => k.startsWith(`${norm(d)}/`)).map(k => k.slice(norm(d).length + 1).split('/')[0]),
    },
  };
});
vi.mock('../storage/fileIO.js', async (orig) => ({ ...(await orig<typeof import('../storage/fileIO.js')>()), getUserContentBackend: () => userBackend }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false }));

import { createTopicBlobBackends } from '../storage/topicBlobBackends.js';
import { communityStoreScope, configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { createDraftStore } from '../community/draftStore.js';
import { makeValidResult } from '../../../../lib/inquiry/__fixtures__/validResult.js';
import type { InquiryPayload } from '../../../../lib/inquiry/index.js';
import { aiTopic } from './communityTopics.js';

let root: string;
const IDS = [aiTopic.id, 'energy', 'water'];
const topics = {
  defaultId: aiTopic.id,
  forTopic: (id: string) => {
    if (!IDS.includes(id)) throw Object.assign(new Error('unknown_topic'), { code: 'unknown_topic' });
    return { id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') } as never;
  },
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-draft-topic-'));
  files.clear();
  configureCommunityTopicStores({ defaultTopicId: aiTopic.id, blobs: createTopicBlobBackends({ topics, env: 'prod' }) });
});
afterEach(() => { configureCommunityTopicStores(null); fs.rmSync(root, { recursive: true, force: true }); });

function payload(): InquiryPayload {
  const result = makeValidResult() as Record<string, unknown> & { questionDrift?: Record<string, unknown> };
  if (result.questionDrift) delete result.questionDrift.warning;
  return { result, note: 'Please review.' } as unknown as InquiryPayload;
}
const nodesById = new Map([
  ['skp-beliefs-029', { label: 'Precaution under uncertainty', camp: 'skp' }],
  ['acc-beliefs-004', { label: 'Regulatory process', camp: 'acc' }],
]);
const principal = { storageUserId: 'someone', displayName: 'Someone' };

async function makeDraft(topicId: string): Promise<string> {
  const created = await createDraftStore().createDraft(payload(), { topic: { ...aiTopic, id: topicId }, nodesById, clientId: 'c1' });
  if (!created.ok) throw new Error(`createDraft refused: ${created.reason}`);
  return created.draftId;
}
const queued = async (topicId: string): Promise<string[]> => {
  const q = communityStoreScope(topicId, '_submissions');
  return (await q.backend.listDirectory(q.dir)).filter(f => f.startsWith('sub-'));
};

describe('community drafts are finalized into their own topic (t/2176)', () => {
  it('writes the submission into the draft topic queue, and no other', async () => {
    const id = await makeDraft('energy');
    expect((await createDraftStore().finalizeDraft(id, principal)).ok).toBe(true);
    expect(await queued('energy')).toEqual([`sub-${id}.json`]);
    expect(await queued('water')).toEqual([]);
    expect(await queued(aiTopic.id)).toEqual([]);
  });

  it('a default-topic draft, and a record with no topic, go to the default queue', async () => {
    const first = await makeDraft(aiTopic.id);
    const second = await makeDraft('energy');
    const recordPath = `community/_drafts/${second}.json`;
    const record = JSON.parse(files.get(recordPath)!) as Record<string, unknown>;
    delete record.topicId;
    files.set(recordPath, JSON.stringify(record));
    for (const id of [first, second]) await createDraftStore().finalizeDraft(id, principal);
    expect((await queued(aiTopic.id)).sort()).toEqual([`sub-${first}.json`, `sub-${second}.json`].sort());
    expect(await queued('energy')).toEqual([]);
  });

  it('a body left behind after finalize reads as claimed, and finalizing again writes nothing new', async () => {
    const id = await makeDraft('energy');
    const recordPath = `community/_drafts/${id}.json`;
    const body = files.get(recordPath)!;
    await createDraftStore().finalizeDraft(id, principal);
    files.delete(`community/_drafts/claims/${id}.json`); // the marker write failed
    files.set(recordPath, body); // and so did the body delete

    expect(await createDraftStore().getDraft(id)).toEqual({ ok: false, reason: 'already_claimed' });
    expect(await createDraftStore().finalizeDraft(id, principal)).toEqual({ ok: false, reason: 'already_claimed' });
    expect(await queued('energy')).toEqual([`sub-${id}.json`]);
  });
});
