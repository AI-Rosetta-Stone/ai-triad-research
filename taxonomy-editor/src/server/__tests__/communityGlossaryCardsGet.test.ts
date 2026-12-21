// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1624 (t/1616 F; TL p/77#312, Debate Engine p/340#22, Security p/435#2): the LEAK test for the public community glossary GET, through
// TaxonomyServer's cardsFor and Debate Engine's resolveLinkCard. The four registries return records STUFFED with internal fields; every
// card must hold only keys from the closed set, its `fields` only keys from LINK_CARD_FIELDS[kind], and no planted 'leak-N' value may appear
// anywhere in the response body (anonymous reader, and the admin editor read). A deprecated or merged entity is found:false. A registry
// that throws is a 200 with found:false cards, never a 5xx; an unreadable ADMIN glossary file is still the 503 (covered elsewhere).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { LINK_CARD_FIELDS } from '../../../../lib/debate/glossaryLinks.js';
import { _resetLinkRegistryCacheForTest } from '../ai/linkRegistries.js';

const h = vi.hoisted(() => ({ admin: false, readers: {} as Record<string, () => Promise<unknown>> }));
const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');
const COMMUNITY_DIR = '/data/community/debates';

const STUFF = {
  SECRET_INTERNAL: 'leak-1', notes: 'leak-2', approved_by: 'leak-3', source_refs: ['leak-4'], provenance: { who: 'leak-5' },
  rationale_for_coinage: 'leak-6', pov_alignment: { a: 'leak-7' }, url: 'https://leak-8.example', headquarters: 'leak-9',
  review_state: 'leak-10', coined_by: 'leak-11', see_also: ['leak-12'], embedding: [0.1, 0.2], external_refs: ['leak-13'],
  'extra key': 'leak-14', l1: 'leak-15', l2: 'leak-16',
};
const NOW = '2026-12-08T00:00:00Z';
const entry = (id: string, term: string, link: { kind: string; id: string }, extra: Record<string, unknown> = {}) =>
  ({ id, term, aliases: [], kind: 'entity', link, origin: 'admin', source_turns: [], updated_at: NOW, ...extra });

const ADMIN_FILE = {
  schema_version: 1, debate_id: 'deb-1', _saveVersion: 4,
  entries: [
    entry('g-ent', 'e', { kind: 'entity', id: 'ent-1' }, { entity_ref: 'ent-1' }),
    entry('g-org', 'o', { kind: 'organization', id: 'org-014' }),
    entry('g-voc', 'v', { kind: 'vocabulary', id: 'alignment' }),
    entry('g-lin', 'l', { kind: 'lineage', id: 'Scaling hypothesis' }),
    entry('g-dep', 'dep', { kind: 'entity', id: 'ent-2' }, { entity_ref: 'ent-2' }),
    entry('g-mrg', 'mrg', { kind: 'entity', id: 'ent-3' }, { entity_ref: 'ent-3' }),
    entry('g-gone', 'gone', { kind: 'organization', id: 'org-999' }),
    { id: 'g-text', term: 'plain', aliases: [], kind: 'text', definition: 'No link here.', origin: 'admin', source_turns: [], updated_at: NOW },
    { id: 'g-sup', term: 'hidden', aliases: [], kind: 'text', definition: 'x', origin: 'admin', source_turns: [], updated_at: NOW, suppressed: true },
  ],
};
const GENERATED = {
  schema_version: 1, debate_id: 'deb-1',
  entries: [{ id: 'g-gen', term: 'gen', aliases: [], kind: 'entity', entity_ref: 'ent-1', origin: 'ai', source_turns: [0], updated_at: NOW }],
};

const goodReaders = () => ({
  entities: async () => new Map<string, unknown>([
    ['ent-1', { ...STUFF, id: 'ent-1', name: 'E', entity_type: 'event', description: 'd', status: 'approved' }],
    ['ent-2', { ...STUFF, id: 'ent-2', name: 'Dep', entity_type: 'event', description: 'd', status: 'deprecated' }],
    ['ent-3', { ...STUFF, id: 'ent-3', name: 'Mrg', entity_type: 'event', description: 'd', status: 'approved', merged_into: 'ent-1' }],
  ]),
  organizations: async () => [{ ...STUFF, id: 'org-014', name: 'O', short_name: 'o', type: 'corporate', description: 'd', status: 'active' }],
  terms: async () => [{ ...STUFF, canonical_form: 'alignment', display_form: 'V', definition: 'd' }],
  lineage: async () => ({ mapping: { 'Scaling hypothesis': { ...STUFF, l1: 'a', l2: 'b' } }, categories: [{ id: 'a', label: 'A' }], level2_categories: [{ id: 'b', label: 'B' }] }),
});

vi.mock('../ai/linkRegistries.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/linkRegistries.js')>()),
  productionLinkRegistryReaders: () => h.readers,
}));
vi.mock('../community/community.js', () => ({
  isAdmin: () => h.admin,
  loadCommunityItem: async (_t: string, id: string) => (id === 'deb-1' ? { id, glossary: GENERATED } : null),
  communityDirAndPrefix: () => ({ dir: COMMUNITY_DIR, prefix: 'debate-' }),
}));
vi.mock('../community/communityOpedShares.js', () => ({ revokeCommunityOpedShare: vi.fn(), getCommunityOpedShareEntry: vi.fn() }));
vi.mock('../storage/communityOpedShareStore.js', () => ({ deletePublicCommunityOpEd: vi.fn() }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: vi.fn(() => ({ allowed: true, retryAfterMs: 0 })) }));
vi.mock('../security/userContext.js', () => ({
  getStorageUserId: () => 'user-1', isAnonymousUser: () => false, getStableId: () => 'github:someone', isAuthDisabledMode: () => false,
}));
vi.mock('../security/rateLimitResponse.js', () => ({ rateLimitResponseBody: () => ({ error: 'rate_limited', retryAfter: 1 }) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../logger.js', () => ({
  log: { api: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
  getRequestId: () => 'test-req', getRequestContext: () => undefined,
}));
vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({ readFile: async (p: string) => files.get(normalize(p)) ?? null }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
}));

import { registerCommunityRoutes } from '../routes/community.js';
import type { ServerCtx } from '../routes/context.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
function getHandler(): Handler {
  const handlers: Record<string, Handler> = {};
  const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
  registerCommunityRoutes({ get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') } as never, { getGithubBackend: () => null, topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
  return handlers['GET /api/community/debates/:id/glossary'];
}
function fakeRes() {
  const res: Record<string, unknown> = {
    writableEnded: false, headersSent: false, _status: 200, _text: '',
    writeHead: vi.fn((c: number) => { res._status = c; res.headersSent = true; }),
    end: vi.fn((b?: string) => { res._text = b ?? ''; res.writableEnded = true; }),
    setHeader: vi.fn(),
  };
  return res as unknown as ServerResponse & { _status: number; _text: string };
}
type Card = { kind: string; id: string; label?: string; summary?: string; found: boolean; fields?: Record<string, string> };
type Served = { id: string; card?: Card };
async function get() {
  const res = fakeRes();
  await getHandler()({ url: '/api/community/debates/deb-1/glossary', method: 'GET' } as unknown as IncomingMessage, res);
  const body = JSON.parse(res._text) as { generated: Served[]; admin: Served[] };
  return { status: res._status, text: res._text, body, all: [...body.generated, ...body.admin] };
}

beforeEach(() => {
  _resetLinkRegistryCacheForTest(); // the loader caches the registries for a short TTL; each test brings its own
  files.clear();
  h.admin = false;
  h.readers = goodReaders();
  files.set(`${COMMUNITY_DIR}/debate-deb-1-glossary.json`, JSON.stringify(ADMIN_FILE));
});

const CARD_KEYS = new Set(['kind', 'id', 'label', 'summary', 'found', 'fields']);

describe('community glossary GET: cards from cardsFor, and the leak test (t/1624)', () => {
  for (const who of ['an anonymous or non-admin reader', 'the admin editor read'] as const) {
    it(`${who}: every card holds only closed-set keys, its fields only LINK_CARD_FIELDS[kind], and no planted internal value reaches the body`, async () => {
      h.admin = who === 'the admin editor read';
      const r = await get();
      expect(r.status).toBe(200);
      const cards = r.all.filter(e => e.card).map(e => e.card as Card);
      expect(cards.length).toBeGreaterThanOrEqual(7);
      for (const c of cards) {
        expect(Object.keys(c).every(k => CARD_KEYS.has(k))).toBe(true);
        if (c.fields) expect(Object.keys(c.fields).every(k => (LINK_CARD_FIELDS as Record<string, readonly string[]>)[c.kind].includes(k))).toBe(true);
      }
      expect(r.text).not.toMatch(/leak-\\d+|SECRET_INTERNAL|extra key|leak-8\\.example/);
    });
  }

  it('resolves the four approved kinds and the generated entity_ref entry (back-compat through entryLink), with found:true', async () => {
    const r = await get();
    const byId = (id: string) => r.all.find(e => e.id === id)?.card;
    for (const [id, kind] of [['g-ent', 'entity'], ['g-org', 'organization'], ['g-voc', 'vocabulary'], ['g-lin', 'lineage'], ['g-gen', 'entity']] as const) {
      expect(byId(id), id).toMatchObject({ kind, found: true });
    }
  });

  it('a deprecated entity, a merged entity and an id that is not in the registry all come back found:false', async () => {
    const r = await get();
    for (const id of ['g-dep', 'g-mrg', 'g-gone']) expect(r.all.find(e => e.id === id)?.card?.found, id).toBe(false);
  });

  it('an entry without a link, and a suppressed marker, carry no card', async () => {
    const r = await get();
    expect(r.all.find(e => e.id === 'g-text')).toBeDefined();
    expect(r.all.find(e => e.id === 'g-text')?.card).toBeUndefined();
    const marker = r.body.admin.find(e => e.id === 'g-sup') as Record<string, unknown>;
    expect(marker).toEqual({ id: 'g-sup', suppressed: true });
  });

  it('a registry that throws is a 200 with found:false cards for that kind, never a 5xx, and the others still resolve', async () => {
    h.readers = { ...goodReaders(), organizations: async () => { throw new Error('registry down'); } };
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.all.find(e => e.id === 'g-org')?.card?.found).toBe(false);
    expect(r.all.find(e => e.id === 'g-voc')?.card?.found).toBe(true);
    expect(r.text).not.toContain('registry down');
  });
});
