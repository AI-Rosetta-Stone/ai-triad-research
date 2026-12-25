// @vitest-environment node

// t/1534 (t/1524 H, SO t/1526#2 condition 1): `glossary` survives the community debate projection through the entry
// allowlist, `approved_by` (an admin stable id) is never served, and GET /api/community/debates/:id/glossary's loader
// returns both layers with only the public keys.

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');
const failReads = new Set<string>();
/** Paths where the lenient readFile answers 'missing' (null) but readFileStrict throws: a transient storage failure. */
const transientStrictFail = new Set<string>();

/** A backend whose strict read touches a private field: calling it unbound (or on a copy) throws, so dropping the `.bind` in the
 *  loader's strictReader is caught (t/1524#34). */
class MockBackend {
  #ready = true;
  async readFile(p: string): Promise<string | null> {
    if ([...failReads].some(f => normalize(p).endsWith(f))) throw new Error('blob unreachable');
    return files.get(normalize(p)) ?? null;
  }
  async readFileStrict(p: string): Promise<string | null> {
    if (!this.#ready) throw new Error('unreachable');
    if ([...failReads].some(f => normalize(p).endsWith(f))) throw new Error('blob unreachable');
    if ([...transientStrictFail].some(f => normalize(p).endsWith(f))) throw new Error('transient storage failure');
    return files.get(normalize(p)) ?? null;
  }
  async writeFile(p: string, content: string): Promise<void> { files.set(normalize(p), content); }
  async listDirectory(dir: string): Promise<string[]> {
    const prefix = `${normalize(dir)}/`;
    return [...new Set([...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)))];
  }
}

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => new MockBackend(),
  assertSafeId: (id: string, label: string) => {
    if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`);
  },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { approveSubmission, listCommunityDebates } from '../community/community.js';
import { loadCommunityGlossary } from '../community/communityGlossary.js';
import { projectGlossaryEntries, projectSessionGlossary } from '../community/argumentNetworkProjection.js';
import { aiTopic } from './communityTopics.js';

const PUBLIC = ['id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'origin', 'drafted_by_ai', 'source_turns', 'first_turn', 'updated_at'];
const ENTRY = {
  id: 'g-ladder', term: 'ladder', aliases: ['the ladder'], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'ai',
  drafted_by_ai: true, source_turns: [1, 2], first_turn: 1, updated_at: '2026-12-07T00:00:00Z',
};
const PRIVATE = { approved_by: 'admin-stable-id', model: 'm', prompt_version: 'v1', updated_by: 'admin-stable-id' };

const G = (entries: unknown[]) => ({ schema_version: 1, debate_id: 'deb-gl', entries });

function seed(id: string, data: Record<string, unknown>) {
  files.set(normalize(`/data/community/_submissions/sub-${id}.json`), JSON.stringify({ id, type: 'debate', status: 'pending', submittedBy: 'alice', data }));
}
function publishedKey(communityId: string): string {
  const key = [...files.keys()].find(k => k.startsWith('/data/community/') && !k.includes('_submissions') && k.endsWith(`${communityId}.json`));
  expect(key, `no community copy written for ${communityId}`).toBeDefined();
  return key!;
}
const BASE = { id: 'deb-gl', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'debate', transcript: [] };

describe('glossary projection (t/1534)', () => {
  beforeEach(() => files.clear());

  it('keeps exactly the public entry keys and drops approved_by and the engine keys', () => {
    const out = projectGlossaryEntries([{ ...ENTRY, ...PRIVATE, extra: 'x' }])!;
    expect(Object.keys(out[0]).sort()).toEqual([...PUBLIC].filter(k => k in ENTRY).sort());
    expect(JSON.stringify(out)).not.toContain('admin-stable-id');
  });

  it('projects a valid session glossary to { entries }, dropping suppressed and keys outside the allowlist', () => {
    expect(projectSessionGlossary({ ...G([ENTRY, { ...ENTRY, id: 'g-x', term: 'x', aliases: [], origin: 'admin', source_turns: [], suppressed: true }]), updated_by: 'a' }))
      .toEqual({ schema_version: 1, debate_id: 'deb-gl', entries: [ENTRY] });
    expect(projectSessionGlossary('nope')).toBeUndefined();
    expect(projectSessionGlossary(undefined)).toBeUndefined();
  });

  it('a glossary that fails the shared validator is dropped whole, never published partially (SO finding A)', async () => {
    for (const bad of [
      G([ENTRY, { ...ENTRY, id: 'g-spam', term: 'spam', aliases: [], definition: 'Buy now at https://spam.example/x' }]),
      [ENTRY], // a bare list has no schema_version or debate_id
      { ...G([ENTRY]), schema_version: 2 },
    ]) {
      expect(projectSessionGlossary(bad)).toBeUndefined();
    }
    seed('deb-gl', { ...BASE, glossary: G([ENTRY, { ...ENTRY, id: 'g-spam', term: 'spam', aliases: [], definition: 'Buy now at https://spam.example/x' }]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const stored = files.get(publishedKey(communityId))!;
    expect(stored).not.toContain('spam.example');
    expect(stored).not.toContain('g-ladder'); // the valid entry beside the bad one is not published either
    expect(JSON.parse(stored)).not.toHaveProperty('glossary');
  });

  it('a glossary survives the community copy of a debate, without approved_by', async () => {
    seed('deb-gl', { ...BASE, glossary: G([{ ...ENTRY, ...PRIVATE }]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const stored = files.get(publishedKey(communityId))!;
    expect(stored).toContain('g-ladder');
    expect(stored).not.toContain('admin-stable-id');
    expect((JSON.parse(stored) as { glossary: { entries: unknown[] } }).glossary.entries).toEqual([ENTRY]);
  });

  it('the public loader returns the generated and admin layers, public keys only', async () => {
    seed('deb-gl', { ...BASE, glossary: G([ENTRY]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const key = publishedKey(communityId);
    const dir = key.slice(0, key.lastIndexOf('/'));
    files.set(`${dir}/debate-${communityId}-glossary.json`, JSON.stringify({
      schema_version: 1, debate_id: communityId, _saveVersion: 3, updated_by: 'admin-stable-id',
      entries: [{ ...ENTRY, id: 'g-admin', term: 'rung', aliases: [], origin: 'admin', ...PRIVATE }],
    }));
    const out = await loadCommunityGlossary(communityId, undefined, aiTopic);
    expect(out!.version).toBe(3);
    expect(out!.generated).toEqual([ENTRY]);
    expect(out!.admin).toEqual([{ ...ENTRY, id: 'g-admin', term: 'rung', aliases: [], origin: 'admin' }]);
    expect(JSON.stringify(out)).not.toContain('admin-stable-id');
  });

  it('applies an admin suppression and a replacement server-side, serving a reduced marker for the suppressed term', async () => {
    const other = { ...ENTRY, id: 'g-other', term: 'Other Term' };
    const third = { ...ENTRY, id: 'g-third', term: 'third', aliases: [] };
    const viaAlias = { ...ENTRY, id: 'g-alias', term: 'different', aliases: ['Ladder'] };
    seed('deb-gl', { ...BASE, glossary: G([ENTRY, other, third, viaAlias]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const key = publishedKey(communityId);
    files.set(`${key.slice(0, key.lastIndexOf('/'))}/debate-${communityId}-glossary.json`, JSON.stringify({
      schema_version: 1, debate_id: communityId, _saveVersion: 1,
      entries: [
        { ...ENTRY, id: 'g-sup', term: ' LADDER ', suppressed: true, definition: 'hidden text', ...PRIVATE },
        { ...ENTRY, id: 'g-rep', term: 'other  term', aliases: [], origin: 'admin', definition: 'replacement' },
      ],
    }));
    const out = await loadCommunityGlossary(communityId, undefined, aiTopic);
    // lib mergeGlossaryLayers: a claimed TERM drops the entry; a claimed ALIAS is stripped and the entry kept (SO p/59#318).
    expect((out!.generated as { id: string }[]).map(e => e.id)).toEqual(['g-third', 'g-alias']);
    expect((out!.generated as { id: string; aliases: string[] }[]).find(e => e.id === 'g-alias')!.aliases).toEqual([]);
    const admin = out!.admin as Record<string, unknown>[];
    expect(admin.find(e => e.id === 'g-rep')!.definition).toBe('replacement');
    expect(admin.find(e => e.id === 'g-sup')).toEqual({ id: 'g-sup', suppressed: true });
    expect(JSON.stringify(out)).not.toMatch(/ladder/i); // the hidden term and its alias appear nowhere in the public JSON
    expect(JSON.stringify(out)).not.toContain('hidden text');
    expect(JSON.stringify(out)).not.toContain('admin-stable-id');
  });

  it('the admin glossary file beside the items is not listed as a debate (Security t/1534)', async () => {
    seed('deb-gl', { ...BASE, glossary: G([ENTRY]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const key = publishedKey(communityId);
    files.set(`${key.slice(0, key.lastIndexOf('/'))}/debate-${communityId}-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: communityId, entries: [] }));
    const rows = await listCommunityDebates(BUILTIN_AI_CONTEXT) as { id?: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(communityId);
  });

  it('fails closed with a 503 when the admin file cannot be read, never serving the generated layer alone', async () => {
    seed('deb-gl', { ...BASE, glossary: G([ENTRY]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    failReads.add(`debate-${communityId}-glossary.json`);
    await expect(loadCommunityGlossary(communityId, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 503, code: 'glossary_unavailable' });
    failReads.clear();
  });

  it('refuses a TRANSIENT read failure of the admin file: lenient read says missing, strict read throws, GET loader answers 503 (t/1524#34)', async () => {
    seed('deb-gl', { ...BASE, glossary: G([ENTRY]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const key = publishedKey(communityId);
    const adminPath = `${key.slice(0, key.lastIndexOf('/'))}/debate-${communityId}-glossary.json`;
    // The admin file exists and suppresses the generated entry; only the strict read can see the failure.
    files.set(adminPath, JSON.stringify({ schema_version: 1, debate_id: communityId, entries: [{ ...ENTRY, id: 'g-sup', origin: 'admin', suppressed: true }] }));
    transientStrictFail.add(`debate-${communityId}-glossary.json`);
    try {
      await expect(loadCommunityGlossary(communityId, undefined, aiTopic)).rejects.toMatchObject({ statusCode: 503, code: 'glossary_unavailable' });
    } finally {
      transientStrictFail.clear();
    }
    // Control: once the strict read works, the suppression applies and nothing of the term is served.
    const ok = await loadCommunityGlossary(communityId, undefined, aiTopic);
    expect(ok!.generated).toEqual([]);
    expect(JSON.stringify(ok)).not.toMatch(/ladder/i);
  });

  it('the admin editor read returns both layers unmerged and the admin file as stored, so suppressions can be re-saved (t/1563)', async () => {
    seed('deb-gl', { ...BASE, glossary: G([ENTRY]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, aiTopic);
    const key = publishedKey(communityId);
    const sup = { ...ENTRY, id: 'g-sup', term: 'ladder', origin: 'admin', source_turns: [], suppressed: true, approved_by: 'admin-stable-id' };
    files.set(`${key.slice(0, key.lastIndexOf('/'))}/debate-${communityId}-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: communityId, _saveVersion: 2, entries: [sup] }));
    const pub = await loadCommunityGlossary(communityId, undefined, aiTopic);
    expect(pub!.generated).toEqual([]); // merged: the suppressed term hides its generated twin
    expect(pub!.admin).toEqual([{ id: 'g-sup', suppressed: true }]);
    const admin = await loadCommunityGlossary(communityId, { forAdmin: true }, aiTopic);
    expect((admin!.generated as { id: string }[]).map(e => e.id)).toEqual(['g-ladder']); // unmerged
    expect(admin!.admin).toEqual([sup]); // the suppressed entry with its term and approved_by
    expect(admin!.version).toBe(2);
  });

  it('returns null for an unknown debate and an empty admin layer when there is no file', async () => {
    expect(await loadCommunityGlossary('nope', undefined, aiTopic)).toBeNull();
  });
});
