// @vitest-environment node

// t/1534 (t/1524 H, SO t/1526#2 condition 1): `glossary` survives the community debate projection through the entry
// allowlist, `approved_by` (an admin stable id) is never served, and GET /api/community/debates/:id/glossary's loader
// returns both layers with only the public keys.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => files.get(normalize(p)) ?? null),
    writeFile: vi.fn(async (p: string, content: string) => { files.set(normalize(p), content); }),
    listDirectory: vi.fn(async (dir: string) => {
      const prefix = `${normalize(dir)}/`;
      return [...new Set([...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)))];
    }),
  }),
  assertSafeId: (id: string, label: string) => {
    if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`);
  },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { approveSubmission } from '../community/community.js';
import { loadCommunityGlossary } from '../community/communityGlossary.js';
import { projectGlossaryEntries, projectSessionGlossary } from '../community/argumentNetworkProjection.js';

const PUBLIC = ['id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'origin', 'drafted_by_ai', 'source_turns', 'first_turn', 'updated_at'];
const ENTRY = {
  id: 'g-ladder', term: 'ladder', aliases: ['the ladder'], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'ai',
  drafted_by_ai: true, source_turns: [1, 2], first_turn: 1, updated_at: '2026-12-07T00:00:00Z',
};
const PRIVATE = { approved_by: 'admin-stable-id', model: 'm', prompt_version: 'v1', updated_by: 'admin-stable-id' };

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

  it('accepts a list or { entries }, drops suppressed and malformed entries, and rejects non-lists', () => {
    expect(projectSessionGlossary({ entries: [ENTRY, { ...ENTRY, id: 'g-x', suppressed: true }, { term: 'no id' }, 'junk'], updated_by: 'a' }))
      .toEqual({ entries: [ENTRY] });
    expect(projectSessionGlossary([ENTRY])).toEqual({ entries: [ENTRY] });
    expect(projectSessionGlossary('nope')).toBeUndefined();
  });

  it('a glossary survives the community copy of a debate, without approved_by', async () => {
    seed('deb-gl', { ...BASE, glossary: { entries: [{ ...ENTRY, ...PRIVATE }], updated_by: 'admin-stable-id' } });
    const { communityId } = await approveSubmission('deb-gl');
    const stored = files.get(publishedKey(communityId))!;
    expect(stored).toContain('g-ladder');
    expect(stored).not.toContain('admin-stable-id');
    expect((JSON.parse(stored) as { glossary: { entries: unknown[] } }).glossary.entries).toEqual([ENTRY]);
  });

  it('the public loader returns the generated and admin layers, public keys only', async () => {
    seed('deb-gl', { ...BASE, glossary: { entries: [ENTRY] } });
    const { communityId } = await approveSubmission('deb-gl');
    const key = publishedKey(communityId);
    const dir = key.slice(0, key.lastIndexOf('/'));
    files.set(`${dir}/debate-${communityId}-glossary.json`, JSON.stringify({
      schema_version: 1, debate_id: communityId, _saveVersion: 3, updated_by: 'admin-stable-id',
      entries: [{ ...ENTRY, id: 'g-admin', origin: 'admin', ...PRIVATE }],
    }));
    const out = await loadCommunityGlossary(communityId);
    expect(out!.version).toBe(3);
    expect(out!.generated).toEqual([ENTRY]);
    expect(out!.admin).toEqual([{ ...ENTRY, id: 'g-admin', origin: 'admin' }]);
    expect(JSON.stringify(out)).not.toContain('admin-stable-id');
  });

  it('returns null for an unknown debate and an empty admin layer when there is no file', async () => {
    expect(await loadCommunityGlossary('nope')).toBeNull();
  });
});
