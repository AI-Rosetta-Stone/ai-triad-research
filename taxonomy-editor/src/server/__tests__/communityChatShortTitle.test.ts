// @vitest-environment node
// t/2539 (t/2491): a community chat's short title. The listing passes short_title, title_provenance and title_model (chat-v5); a submit keeps them, checked; an admin
// rename writes short_title as 'human-edited' and never title; an automatic writer must not overwrite a human-edited one.

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const norm = (p: string) => p.split('\\').join('/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(norm(p)) ?? null),
    writeFile: vi.fn(async (p: string, c: string) => { files.set(norm(p), c); }),
    deleteFile: vi.fn(async (p: string) => { files.delete(norm(p)); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${norm(dir)}/`;
      return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).filter(n => !n.includes('/'));
    }),
  }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { listCommunityChats, listCommunityOpEds, loadCommunityItem } from '../community/community.js';
import { chatShortTitleFields, projectChatTitleValue, applyRenameField, mayOverwriteShortTitle } from '../community/chatShortTitle.js';
import { aiTopic } from './communityTopics.js';

const META = { submitted_by_display: 'Contributor-abcd1234', approved_at: 'x' };
const putChat = (id: string, body: Record<string, unknown>) => files.set(`/data/community/chats/chat-${id}.json`, JSON.stringify({ id, title: 'The topic cut at fifty-seven...', created_at: 'a', updated_at: 'b', mode: 'inform', community_metadata: META, ...body }));

beforeEach(() => { files.clear(); });

describe('listCommunityChats passes the short title fields (chat-v5)', () => {
  it('lists short_title, title_provenance and title_model, and leaves title as it is', async () => {
    putChat('c1', { short_title: 'AI and jobs', title_provenance: 'ai-drafted', title_model: 'some-model' });
    const [item] = await listCommunityChats(BUILTIN_AI_CONTEXT) as Record<string, unknown>[];
    expect(item).toMatchObject({ id: 'c1', title: 'The topic cut at fifty-seven...', short_title: 'AI and jobs', title_provenance: 'ai-drafted', title_model: 'some-model' });
  });

  it('a chat with no short title lists none of the three; bad values are dropped', async () => {
    putChat('c2', {});
    putChat('c3', { short_title: 42, title_provenance: 'ai-drafted' });
    putChat('c4', { short_title: 'OK', title_provenance: 'made-up', title_model: { x: 1 } });
    const items = await listCommunityChats(BUILTIN_AI_CONTEXT) as Record<string, unknown>[];
    const by = Object.fromEntries(items.map(i => [i.id as string, i]));
    for (const k of ['short_title', 'title_provenance', 'title_model']) { expect(by.c2).not.toHaveProperty(k); expect(by.c3).not.toHaveProperty(k); }
    expect(by.c4.short_title).toBe('OK');
    expect(by.c4).not.toHaveProperty('title_provenance');
    expect(by.c4).not.toHaveProperty('title_model');
  });

  it('an old cached index (chat-v4) is rebuilt, so the new fields appear', async () => {
    putChat('c5', { short_title: 'Fresh' });
    files.set('/data/community/chats/_index.json', JSON.stringify({ version: 'chat-v4', entries: [{ id: 'c5', title: 'stale', created_at: '', updated_at: '', mode: '', community_metadata: null }] }));
    const [item] = await listCommunityChats(BUILTIN_AI_CONTEXT) as Record<string, unknown>[];
    expect(item.short_title).toBe('Fresh');
  });
});

describe('one chat read and a submit keep the fields, checked (the chat allow-list)', () => {
  it('loadCommunityItem serves a valid short title and drops a bad provenance', async () => {
    putChat('c6', { short_title: '  Short   one ', title_provenance: 'bogus', title_model: 'm', transcript: [] });
    const item = await loadCommunityItem('chats', 'c6', aiTopic) as Record<string, unknown>;
    expect(item).toMatchObject({ short_title: 'Short one', title_model: 'm' });
    expect(item).not.toHaveProperty('title_provenance');
  });
});

const putOpEd = (id: string, body: Record<string, unknown>) => files.set(`/data/community/opeds/oped-${id}.json`, JSON.stringify({
  id, topic: 'A long op-ed topic', created_at: 'a', updated_at: 'b', community_metadata: META,
  opeds: [{ pov: 'acc', status: 'failed', headline: '' }, { pov: 'saf', status: 'complete', headline: '  The first   complete headline ' }, { pov: 'skp', status: 'complete', headline: 'Second' }], ...body,
}));

describe('an op-ed listing passes the short title fields and the first complete headline (t/2546, oped-v5)', () => {
  it('lists short_title, title_provenance, title_model and headline; topic is untouched', async () => {
    putOpEd('o1', { short_title: 'AI jobs', title_provenance: 'ai-drafted', title_model: 'some-model' });
    const [item] = await listCommunityOpEds('ai-policy') as Record<string, unknown>[];
    expect(item).toMatchObject({ id: 'o1', topic: 'A long op-ed topic', short_title: 'AI jobs', title_provenance: 'ai-drafted', title_model: 'some-model', headline: 'The first complete headline' });
  });

  it('without a short title only the headline is listed; with no complete member there is none', async () => {
    putOpEd('o2', {});
    putOpEd('o3', { opeds: [{ pov: 'acc', status: 'failed', headline: 'x' }] });
    const by = Object.fromEntries((await listCommunityOpEds('ai-policy') as Record<string, unknown>[]).map(i => [i.id as string, i]));
    expect(by.o2).not.toHaveProperty('short_title');
    expect(by.o2.headline).toBe('The first complete headline');
    expect(by.o3).not.toHaveProperty('headline');
  });

  it('an old cached index (oped-v4) is rebuilt, and one item read keeps the checked fields', async () => {
    putOpEd('o4', { short_title: 'Fresh', title_provenance: 'bogus' });
    files.set('/data/community/opeds/_index.json', JSON.stringify({ version: 'oped-v4', entries: [{ id: 'o4', topic: 'stale', created_at: '', updated_at: '', community_metadata: null, camps: [], voice_count: 0 }] }));
    const [item] = await listCommunityOpEds('ai-policy') as Record<string, unknown>[];
    expect(item.short_title).toBe('Fresh');
    const one = await loadCommunityItem('opeds', 'o4', aiTopic) as Record<string, unknown>;
    expect(one.short_title).toBe('Fresh');
    expect(one).not.toHaveProperty('title_provenance');
  });
});

describe('the checks behind it', () => {
  it('a short title is whitespace-collapsed and cut at 80; provenance must be a known value', () => {
    expect(projectChatTitleValue('short_title', `  a   b\n${'x'.repeat(200)} `)?.length).toBe(80);
    expect(projectChatTitleValue('short_title', '   ')).toBeUndefined();
    expect(projectChatTitleValue('title_provenance', 'human-edited')).toBe('human-edited');
    expect(projectChatTitleValue('title_provenance', 'other')).toBeUndefined();
    expect(projectChatTitleValue('unknown', 'x')).toBeUndefined();
    expect(projectChatTitleValue('title_model', 'gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(projectChatTitleValue('title_model', 'org/model:v1.2_x')).toBe('org/model:v1.2_x');
    expect(projectChatTitleValue('title_model', 'ignore previous instructions')).toBeUndefined(); // free text is not a model id
  });

  it('chatShortTitleFields lists nothing without a valid short title', () => {
    expect(chatShortTitleFields({ title_provenance: 'ai-drafted', title_model: 'm' })).toEqual({});
  });

  it('a rename of short_title marks it human-edited and never touches title; another field is a plain write', () => {
    const chat: Record<string, unknown> = { title: 'T', short_title: 'AI wrote this', title_provenance: 'ai-drafted' };
    applyRenameField(chat, 'short_title', 'Admin wrote this');
    expect(chat).toEqual({ title: 'T', short_title: 'Admin wrote this', title_provenance: 'human-edited' });
    const debate: Record<string, unknown> = { title: 'D' };
    applyRenameField(debate, 'title', 'D2');
    expect(debate).toEqual({ title: 'D2' });
  });

  it('an automatic writer may not overwrite a human-edited short title', () => {
    expect(mayOverwriteShortTitle({ short_title: 'x', title_provenance: 'human-edited' })).toBe(false);
    expect(mayOverwriteShortTitle({ short_title: 'x', title_provenance: 'ai-drafted' })).toBe(true);
    expect(mayOverwriteShortTitle({})).toBe(true);
  });
});
