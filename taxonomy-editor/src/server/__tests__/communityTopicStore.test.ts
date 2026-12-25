// @vitest-environment node
//
// t/2176 PR 1: the topic-scoped community store. Default topic = today's backend and dirs; any other topic = its own contained blob backend, on a real tmp state root.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { userBackend } = vi.hoisted(() => ({ userBackend: { backendName: 'default-user-content' } }));
vi.mock('../storage/fileIO.js', async (orig) => ({ ...(await orig<typeof import('../storage/fileIO.js')>()), getUserContentBackend: () => userBackend }));

import { createTopicBlobBackends } from '../storage/topicBlobBackends.js';
import { UNCONFIGURED_DEFAULT_TOPIC_ID, communityStoreScope, configureCommunityTopicStores } from '../community/communityTopicStore.js';
import { communityDebatesDir, submissionsDir } from '../community/communityPaths.js';
import { TOPIC_PATH_ESCAPE } from '../storage/topicPaths.js';
import { log } from '../logger.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import { loadCommunityGlossary } from '../community/communityGlossary.js';
import { communityGlossaryScope } from '../community/communityTopicStore.js';
import { loadCommunityItem, listCommunityChats } from '../community/communityRead.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

let root: string;
const IDS = ['ai', 'energy', 'energy-policy'];
const topics = {
  defaultId: 'ai',
  forTopic: (id: string) => {
    if (!IDS.includes(id)) throw Object.assign(new Error('unknown_topic'), { code: 'unknown_topic' });
    return { id, dataRoot: path.join(root, id, 'data'), stateRoot: path.join(root, id, 'state') } as never;
  },
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'community-topic-'));
  configureCommunityTopicStores({ defaultTopicId: 'ai', blobs: createTopicBlobBackends({ topics, env: 'prod' }) });
});
afterEach(() => { configureCommunityTopicStores(null); fs.rmSync(root, { recursive: true, force: true }); });

describe('communityStoreScope', () => {
  it('the default topic keeps today\'s backend and directories', () => {
    const s = communityStoreScope('ai', 'debates');
    expect(s.isDefault).toBe(true);
    expect(s.backend).toBe(userBackend);
    expect(s.dir).toBe(communityDebatesDir());
    expect(s.file('debate-x.json')).toBe(path.join(communityDebatesDir(), 'debate-x.json'));
    expect(communityStoreScope('ai', '_submissions').dir).toBe(submissionsDir());
  });

  it('a non-default topic writes and reads its own blobs, published and moderation in different kinds', async () => {
    const pub = communityStoreScope('energy', 'debates');
    expect(pub.isDefault).toBe(false);
    expect(pub.file('debate-x.json')).toBe('community-published/energy/debates/debate-x.json');
    await pub.backend.writeFile(pub.file('debate-x.json'), '{"a":1}');
    expect(await pub.backend.readFile(pub.file('debate-x.json'))).toBe('{"a":1}');
    expect(await pub.backend.listDirectory(pub.dir)).toEqual(['debate-x.json']);
    const mod = communityStoreScope('energy', '_submissions');
    expect(mod.file('s.json')).toBe('community-moderation/energy/_submissions/s.json');
    expect(await mod.backend.listDirectory(mod.dir)).toEqual([]);
  });

  it.each([
    ['chats', 'community-published'], ['debates', 'community-published'], ['opeds', 'community-published'], ['inquiries', 'community-published'],
    ['_submissions', 'community-moderation'], ['_removals', 'community-moderation'], ['_edits', 'community-moderation'],
  ] as const)('%s lives in kind %s, in its own directory under it, on disk under that kind', async (collection, kind) => {
    const s = communityStoreScope('energy', collection);
    expect(s.dir).toBe(`${kind}/energy/${collection}`);
    expect(s.file('x.json')).toBe(`${kind}/energy/${collection}/x.json`);
    await s.backend.writeFile(s.file('x.json'), collection);
    expect(await s.backend.readFile(s.file('x.json'))).toBe(collection);
    expect(fs.existsSync(path.join(root, 'energy', 'state', 'topic-blobs', kind, 'energy', collection, 'x.json'))).toBe(true);
  });

  it('topics never see each other (an id that is a prefix of another included)', async () => {
    const a = communityStoreScope('energy', 'chats');
    const b = communityStoreScope('energy-policy', 'chats');
    await a.backend.writeFile(a.file('chat-1.json'), 'A');
    expect(await b.backend.readFile(b.file('chat-1.json'))).toBeNull();
    await expect(b.backend.readFile(a.file('chat-1.json'))).rejects.toMatchObject({ code: TOPIC_PATH_ESCAPE });
  });

  it('refuses a file name that escapes, an unknown topic, and an unconfigured module', () => {
    const s = communityStoreScope('energy', 'opeds');
    expect(() => s.file('../chats/x.json')).toThrow();
    expect(() => s.file('a\\b.json')).toThrow();
    expect(() => communityStoreScope('nope', 'opeds')).toThrow();
    configureCommunityTopicStores(null);
    expect(() => communityStoreScope('energy', 'opeds')).toThrow(/not configured/);
    expect(communityStoreScope('ai-policy', 'opeds').isDefault).toBe(true);
  });
});

describe('loadCommunityItem reads the request topic own store (t/2176 PR 2)', () => {
  it('serves a chat from the topic blob and null for an id only another topic has', async () => {
    const energy = nonAiTopicContext({ id: 'energy' });
    const other = nonAiTopicContext({ id: 'energy-policy' });
    const s = communityStoreScope('energy', 'chats');
    await s.backend.writeFile(s.file('chat-c1.json'), JSON.stringify({ id: 'c1', title: 'Energy chat', community_metadata: null }));
    expect(await loadCommunityItem('chats', 'c1', energy)).toMatchObject({ id: 'c1', title: 'Energy chat' });
    expect(await loadCommunityItem('chats', 'c1', other)).toBeNull();
  });
});

describe('the listing and its _index.json are per topic (t/2176 PR 2)', () => {
  it('lists one topic chats, builds the index inside that topic only, and an id-prefix topic sees none', async () => {
    const s = communityStoreScope('energy', 'chats');
    await s.backend.writeFile(s.file('chat-c1.json'), JSON.stringify({ id: 'c1', title: 'One', created_at: '2026-01-01', community_metadata: null }));
    const rows = await listCommunityChats(nonAiTopicContext({ id: 'energy' })) as { id: string }[];
    expect(rows.map(r => r.id)).toEqual(['c1']);
    expect(await s.backend.readFile(s.file('_index.json'))).toContain('chat-v');
    expect(await listCommunityChats(nonAiTopicContext({ id: 'energy-policy' }))).toEqual([]);
  });
});

describe('the unconfigured fallback (TL #8303 review)', () => {
  it('serves only the built-in AI id, WARNs once, and refuses any other topic', () => {
    expect(UNCONFIGURED_DEFAULT_TOPIC_ID).toBe(BUILTIN_AI_MANIFEST.topic.id);
    configureCommunityTopicStores(null);
    const warn = vi.spyOn(log.server, 'warn').mockImplementation(() => undefined);
    expect(communityStoreScope(BUILTIN_AI_MANIFEST.topic.id, 'chats').isDefault).toBe(true);
    communityStoreScope(BUILTIN_AI_MANIFEST.topic.id, 'debates');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(() => communityStoreScope('energy', 'chats')).toThrow(/not configured/);
    warn.mockRestore();
  });
});

describe('the admin glossary file is per topic and private (t/2176 PR 2)', () => {
  it('a topic reads its own admin file from community-glossary, not the published kind and not another topic', async () => {
    const energy = nonAiTopicContext({ id: 'energy' });
    const items = communityStoreScope('energy', 'debates');
    await items.backend.writeFile(items.file('debate-d1.json'), JSON.stringify({ id: 'd1', transcript: [], community_metadata: null }));
    const g = communityGlossaryScope('energy');
    expect(g.dir).toBe('community-glossary/energy/debates');
    await g.backend.writeFile(`${g.dir}/debate-d1-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: 'd1', _saveVersion: 3, entries: [{ id: 'g1', term: 'grid', definition: 'x', aliases: [] }] }));
    const body = await loadCommunityGlossary('d1', { forAdmin: true }, energy);
    expect(body).toMatchObject({ version: 3, admin: [{ id: 'g1', term: 'grid' }] });
    expect(await communityGlossaryScope('energy-policy').backend.listDirectory('community-glossary/energy-policy/debates')).toEqual([]);
    expect(await items.backend.listDirectory(items.dir)).toEqual(['debate-d1.json']);
  });
});
