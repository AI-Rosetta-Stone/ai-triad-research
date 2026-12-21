// @vitest-environment node

// Lives in scripts/__tests__, not src/server/__tests__: it spans the server and the renderer bridge, which dependency-cruiser's server-not-to-renderer rule forbids inside src/ (no exception added).
// t/1531 (TL p/10#808, #809; Quality p/8#375): the web bridge's community glossary mapping is fed the REAL loadCommunityGlossary output, wrapped the way
// routes/community.ts does ({ found: false } when null, { found: true, ...glossary } otherwise) and sent through JSON, not a hand-written stub. Pins the
// number version, found:false, the termless suppression markers passed through, and that the hidden term stays out of what a reader gets.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');
const failReads = new Set<string>();

vi.mock('../../src/server/storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: vi.fn(async (p: string) => {
      if ([...failReads].some(f => normalize(p).endsWith(f))) throw new Error('blob unreachable');
      return files.get(normalize(p)) ?? null;
    }),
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
vi.mock('../../src/server/config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../../src/server/logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import { approveSubmission, listCommunityDebates } from '../../src/server/community/community.js';
import { loadCommunityGlossary } from '../../src/server/community/communityGlossary.js';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/builtinContext.js';

const PUBLIC = ['id', 'term', 'aliases', 'kind', 'definition', 'entity_ref', 'origin', 'drafted_by_ai', 'source_turns', 'first_turn', 'updated_at'];
const ENTRY = {
  id: 'g-ladder', term: 'ladder', aliases: ['the ladder'], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'ai',
  drafted_by_ai: true, source_turns: [1, 2], first_turn: 1, updated_at: '2026-12-07T00:00:00Z',
};
const PRIVATE = { approved_by: 'admin-stable-id', model: 'm', prompt_version: 'v1', updated_by: 'admin-stable-id' };

const G = (entries: unknown[]) => ({ schema_version: 1, debate_id: 'deb-gl', entries }); // a submission's session.glossary must validate (t/1534, SO finding A)

function seed(id: string, data: Record<string, unknown>) {
  files.set(normalize(`/data/community/_submissions/sub-${id}.json`), JSON.stringify({ id, type: 'debate', status: 'pending', submittedBy: 'alice', data }));
}
function publishedKey(communityId: string): string {
  const key = [...files.keys()].find(k => k.startsWith('/data/community/') && !k.includes('_submissions') && k.endsWith(`${communityId}.json`));
  expect(key, `no community copy written for ${communityId}`).toBeDefined();
  return key!;
}
const BASE = { id: 'deb-gl', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'debate', transcript: [] };

import { fromCommunityGlossaryResponse } from '../../src/renderer/bridge/communityGlossary';

/** routes/community.ts:206-208, verbatim in effect: the route's response body for a community debate's glossary. */
async function routeBody(id: string): Promise<unknown> {
  const glossary = await loadCommunityGlossary(id, undefined, BUILTIN_AI_CONTEXT);
  return JSON.parse(JSON.stringify(glossary ? { found: true, ...glossary } : { found: false }));
}

describe('community glossary: the real server answer through the bridge mapping (t/1531)', () => {
  beforeEach(() => files.clear());

  it('maps found:true: the admin array (suppression markers untouched) as glossary, the NUMBER version as a string, the generated layer as generated', async () => {
    const other = { ...ENTRY, id: 'g-other', term: 'Other Term' };
    const third = { ...ENTRY, id: 'g-third', term: 'third', aliases: [] };
    seed('deb-gl', { ...BASE, glossary: G([ENTRY, other, third]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, BUILTIN_AI_CONTEXT);
    const key = publishedKey(communityId);
    files.set(`${key.slice(0, key.lastIndexOf('/'))}/debate-${communityId}-glossary.json`, JSON.stringify({
      schema_version: 1, debate_id: communityId, _saveVersion: 3,
      entries: [
        { ...ENTRY, id: 'g-sup', term: ' LADDER ', suppressed: true, definition: 'hidden text', ...PRIVATE },
        { ...ENTRY, id: 'g-rep', term: 'other  term', aliases: [], origin: 'admin', definition: 'replacement' },
      ],
    }));
    const body = await routeBody(communityId) as { found: boolean; version: unknown };
    expect(body.found).toBe(true);
    expect(typeof body.version).toBe('number'); // the community route's shape: a number, unlike the own-debate route's string
    const out = fromCommunityGlossaryResponse(communityId, body as never);
    expect(out.version).toBe('3');
    expect(out.glossary.debate_id).toBe(communityId);
    expect(out.glossary.entries.map(e => e.id).sort()).toEqual(['g-rep', 'g-sup']);
    expect(out.glossary.entries.find(e => e.id === 'g-sup')).toEqual({ id: 'g-sup', suppressed: true }); // termless marker, untouched
    expect(out.generated!.map(e => e.id)).toEqual(['g-third']); // the hidden and the replaced terms are not in the generated layer
    expect(JSON.stringify(out)).not.toMatch(/ladder/i);
    expect(JSON.stringify(out)).not.toContain('hidden text');
    expect(JSON.stringify(out)).not.toContain('admin-stable-id');
  });

  it('maps a debate with no admin file: version "0", the generated layer, an empty admin array', async () => {
    seed('deb-gl', { ...BASE, glossary: G([ENTRY]) });
    const { communityId } = await approveSubmission('deb-gl', undefined, BUILTIN_AI_CONTEXT);
    const out = fromCommunityGlossaryResponse(communityId, await routeBody(communityId) as never);
    expect(out.version).toBe('0');
    expect(out.glossary.entries).toEqual([]);
    expect(out.generated!.map(e => e.id)).toEqual(['g-ladder']);
  });

  it('maps found:false (HTTP 200 for a debate that is not in the community) to an empty glossary, version "", no generated layer', async () => {
    const body = await routeBody('nope');
    expect(body).toEqual({ found: false });
    expect(fromCommunityGlossaryResponse('nope', body as never)).toEqual({ glossary: { schema_version: 1, debate_id: 'nope', entries: [] }, version: '' });
  });
});
