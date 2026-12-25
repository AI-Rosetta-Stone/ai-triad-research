// @vitest-environment node
//
// t/2961 (Security p/93#744): the two Community reads of the SUBMITTER's own debate follow the request topic. A default-topic debate with the same id is never read under another topic.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const topic = vi.hoisted(() => ({ id: 'energy-policy' }));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u2' }));
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), getRequestTopicId: () => topic.id }));

import { assertNotCommunityReshare } from '../community/communityReshare.js';
import { attachPublishedLeadImage } from '../community/communityLeadImage.js';
import { configureUserStoreScopes } from '../storage/userStoreScope.js';
import { setUserContentBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { TopicContainedBackend } from '../storage/topicContainedBackend.js';
import { log } from '../logger.js';
import { saveDebateSession, debatesScopeOfUser } from '../storage/debateStore.js';
import { storeOwnDebateLeadImage } from '../storage/debateLeadImage.js';
import { communityStoreScope, configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

let root: string;
let data: FilesystemBackend;
let blobs: FilesystemBackend;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 't2961-'));
  process.env.AI_TRIAD_DATA_ROOT = path.join(root, 'data');
  data = new FilesystemBackend({ root: path.join(root, 'data') });
  blobs = new FilesystemBackend({ root: path.join(root, 'blobs') });
  setUserContentBackend(data);
  configureUserStoreScopes({ requestContext: async () => nonAiTopicContext(), defaultTopicId: 'ai-policy', topicIds: () => ['ai-policy', 'energy-policy'], blobs: { get: (id, kind) => new TopicContainedBackend(blobs, kind, id) } });
  topic.id = 'energy-policy';
  // The DEFAULT topic holds a copied debate with a lead image, and the community item it was copied from is published.
  await data.writeFile(path.join(root, 'data', 'users', 'u2', 'debates', 'debate-d1.json'), JSON.stringify({ id: 'd1', copied_from_community: 'orig1', lead_image: { source: 'x' } }));
  await data.writeFile(path.join(root, 'data', 'community', 'debates', 'debate-orig1.json'), '{"id":"orig1"}');
});
afterEach(() => {
  configureUserStoreScopes(null);
  delete process.env.AI_TRIAD_DATA_ROOT;
  resetUserContentBackendForTests();
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('Community reads of the submitter\'s debate are topic-scoped (t/2961)', () => {
  it('the re-share check ignores the default-topic debate under another topic, and reads it under the default topic', async () => {
    await expect(assertNotCommunityReshare('debate', { id: 'd1' }, 'u2', topic.id)).resolves.toBeUndefined();
    topic.id = 'ai-policy';
    await expect(assertNotCommunityReshare('debate', { id: 'd1' }, 'u2', topic.id)).rejects.toMatchObject({ code: 'already_published' });
  });

  it('under another topic the published image is written into that topic community debates, not the default topic ones', async () => {
    configureCommunityTopicStores({ defaultTopicId: 'ai-policy', blobs: { get: (id, kind) => new TopicContainedBackend(blobs, kind, id) } });
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000000000000', 'hex');
    await saveDebateSession({ id: 'd2', title: 't', transcript: [] }, 'test');
    const stored = await storeOwnDebateLeadImage('d2', { bytes: png, contentType: 'image/png', width: 1, height: 1 });
    const scope = debatesScopeOfUser('u2');
    await scope.backend.writeFile(scope.join('debate-d2.json'), JSON.stringify({ id: 'd2', lead_image: {
      source: 'openverse', openverse_id: 'ov-1', title: 'A picture', creator: 'Someone', creator_url: 'https://example.org/c', license: 'by', license_version: '4.0',
      license_url: 'https://creativecommons.org/licenses/by/4.0/', landing_url: 'https://example.org/p', query: 'q', matched_terms: ['ai'], alt: 'A picture',
      content_type: 'image/png', width: 1, height: 1, stored_at: '2026-12-14T00:00:00Z', ...stored,
    } }));
    const out: { id: string; lead_image?: { blob_key?: string } } = { id: 'pub2' };
    await attachPublishedLeadImage(out, { id: 'd2' }, 'u2', 'energy-policy');
    expect(out.lead_image?.blob_key).toBeTruthy();
    const dest = communityStoreScope('energy-policy', 'debates');
    expect(await dest.backend.readBinaryFile(`${dest.dir}/${out.lead_image?.blob_key}`)).not.toBeNull();
    expect(fs.existsSync(path.join(root, 'data', 'community', 'debates', String(out.lead_image?.blob_key)))).toBe(false);
    configureCommunityTopicStores(null);
  });

  it('the lead image comes from the topic\'s stored debate, never the default topic\'s', async () => {
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined);
    const under: { id: string; lead_image?: unknown } = { id: 'pub1' };
    await attachPublishedLeadImage(under, { id: 'd1' }, 'u2', topic.id);
    expect(under.lead_image).toBeUndefined();
    expect(warn).not.toHaveBeenCalled(); // no stored record in this topic: nothing was read from the default topic
    topic.id = 'ai-policy';
    await attachPublishedLeadImage(under, { id: 'd1' }, 'u2', topic.id);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'invalid_record' }), expect.any(String)); // the default topic's record is read
  });
});
