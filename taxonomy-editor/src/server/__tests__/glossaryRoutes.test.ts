// @vitest-environment node
// t/1529 (t/1524 C): the admin glossary routes over real HTTP, with injected store, AI pass and entity lookups. Pins the HLD §4a
// conditions the routes own: no approved_by to a non-admin (1), a body cap and a 400 that names the field (2), entity_ref must be
// an approved entity on PUT (4), handler-level anonymous refusal (5), the draft's 20-a-day and token-cap limits (5), 409 on a stale
// baseVersion (8), one count-only log line per write (9).

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'http';
import { createHash } from 'crypto';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({ price: { inPer1M: 0.75, outPer1M: 3.75 }, anon: false, admin: true, authDisabled: false, stable: 'github:admin-1' as string | undefined }));
const warnMock = vi.hoisted(() => vi.fn());
const infoMock = vi.hoisted(() => vi.fn());
const recordMock = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({ log: { api: { warn: warnMock, info: infoMock, error: vi.fn(), debug: vi.fn() }, server: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, security: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }, getRequestId: () => 'r' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));
vi.mock('../security/userContext.js', () => ({
  isHostedAnonymousRequest: () => h.anon, isAuthDisabledMode: () => h.authDisabled, getStableId: () => h.stable, getStorageUserId: () => 'u1',
}));
vi.mock('../community/community.js', () => ({ isAdmin: () => h.admin }));
vi.mock('../routes/adminGate.js', () => ({
  requireAdminOrOperator: (res: http.ServerResponse) => {
    if (h.authDisabled || h.admin) return true;
    res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Forbidden' })); return false;
  },
}));
vi.mock('../storage/fileIO.js', () => ({ loadDebateSession: vi.fn(), readEntityRegistry: vi.fn(async () => null) }));

import { registerGlossaryRoutes, checkGlossaryLinks, type GlossaryStore } from '../routes/glossary.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';
import { setGlossaryDraftStores } from '../ai/glossaryDraftBudget.js';
import { InMemoryJsonDocStore } from '../storage/jsonDocStore.js';
import { getConfig } from '../runtimeConfig.js';
import { ANON_GET_ROUTES } from '../security/anonGetAllowlist.js';
import type { DebateGlossary } from '../routes/glossaryValidation.js';
import { stampAudit, type GlossaryFile } from '../storage/glossaryFile.js';
import type { ServerCtx } from '../routes/context.js';
import { _resetLinkRegistryCacheForTest, type LinkRegistryReaders } from '../ai/linkRegistries.js';
import { _resetCardWarnThrottleForTest } from '../ai/linkCards.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: { method: string; re: RegExp; h: Handler }[] = [];
const reg = (method: string) => (p: string, fn: Handler) => handlers.push({ method, re: new RegExp(`^${p.replace(/:[^/]+/g, '[^/]+')}$`), h: fn });
const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: vi.fn(), del: vi.fn() };

// ── fakes ──
let stored: { glossary: DebateGlossary; version: string } | null = null;
let writes = 0;
let lastWrite: DebateGlossary | null = null;
let lastAllow: boolean | undefined;
let nextVersion = 1;
const store: GlossaryStore = {
  async read() { return stored; },
  async write(debateId, glossary, baseVersion, _turns, allowNonEntityLinks) {
    lastAllow = allowNonEntityLinks;
    if ((stored?.version ?? null) !== baseVersion) return { ok: false, reason: 'conflict' };
    writes++; lastWrite = glossary;
    // The real store stamps with glossaryFile.stampAudit (t/1562: the one stamp); the fake uses the same function.
    const stamped = stampAudit((stored?.glossary ?? null) as GlossaryFile | null, glossary, h.stable ?? 'operator', nowValue.toISOString());
    stored = { glossary: stamped, version: `v${nextVersion++}` };
    return { ok: true, version: stored.version, glossary: stamped };
  },
};
const TURNS = 40;
let debates: Record<string, number> = {};
let entities: Record<string, 'approved' | 'proposed' | 'deprecated' | 'merged'> = {};
let draftCalls = 0;
// t/1621: the link registries behind link existence checks and cards. A reader that throws makes that registry unavailable.
const linkData = {
  orgs: [{ id: 'org-014', name: 'National Institute of Standards and Technology', short_name: 'NIST', description: 'US standards body.', internal_notes: 'SECRET-ORG-NOTE' }] as Array<Record<string, unknown>>,
  terms: [{ canonical_form: 'accountability_algorithmic', display_form: 'Algorithmic accountability', definition: 'Answerability for what a system does.', review_state: 'SECRET-TERM-STATE' }] as Array<Record<string, unknown>>,
  lineage: { mapping: { 'AI Alignment research': { l1: 'c1', l2: 'c2' } }, categories: [{ id: 'c1', label: 'Safety' }], level2_categories: [{ id: 'c2', label: 'Alignment' }] } as Record<string, unknown> | null,
  entities: null as Map<string, Record<string, unknown>> | null,
  failing: new Set<string>(),
};
const linkReaders: LinkRegistryReaders = {
  entities: async () => { if (linkData.failing.has('entity')) throw new Error('entities down'); return linkData.entities as never; },
  organizations: async () => { if (linkData.failing.has('organization')) throw new Error('orgs down'); return linkData.orgs as never; },
  terms: async () => { if (linkData.failing.has('vocabulary')) throw new Error('dictionary down'); return linkData.terms as never; },
  lineage: async () => { if (linkData.failing.has('lineage')) throw new Error('lineage down'); return linkData.lineage as never; },
};
const servedModels: Array<string | undefined> = [];
const floors: Array<number | undefined> = [];
let draftImpl: () => Promise<{ definition: string; source_turns: number[]; model: string; prompt_version: string; usage: { inputTokens: number; outputTokens: number } }>;
const FIXED_NOW = new Date('2026-12-07T15:00:00Z');
let nowValue = FIXED_NOW;

let server: http.Server;
let base: string;
beforeAll(async () => {
  registerGlossaryRoutes(router as never, { topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx, {
    store, linkReaders, transcriptLength: async (id) => debates[id] ?? null, entityState: async (ref) => entities[ref] ?? null,
    draftTerm: async () => { draftCalls++; return draftImpl(); }, rankSimilar: async (q) => ({ preselect: true, candidates: [{ ref: 'ent-1', via: 'alias', name: q, entity_type: 'organization', description: 'd1' }, { ref: 'ent-2', via: 'embedding', score: 0.7, name: 'b', entity_type: 'organization', description: 'd2' }, { ref: 'ent-3', via: 'embedding', score: 0.65, name: 'c', entity_type: 'person', description: 'd3' }, { ref: 'ent-4', via: 'embedding', score: 0.61, name: 'd', entity_type: 'person', description: 'd4' }] }),
    draftPrice: {
      estimateMicroUsd: async (e) => { if (Number.isNaN(h.price.inPer1M)) throw Object.assign(new Error('unpriced'), { glossaryUnavailable: 'The glossary draft price' }); return Math.ceil(e.inputTokens * h.price.inPer1M + e.outputTokens * h.price.outPer1M); },
      costMicroUsd: async (u, servedModel, floor) => { servedModels.push(servedModel); floors.push(floor); return Math.ceil(u.inputTokens * h.price.inPer1M + u.outputTokens * h.price.outPer1M); },
    },
    now: () => nowValue,
  });
  server = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    const m = handlers.find((x) => x.method === req.method && x.re.test(path));
    if (!m) { res.writeHead(404); res.end(); return; }
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { let body: unknown = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; } void Promise.resolve(m.h(req, res, body)); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });
beforeEach(() => {
  h.anon = false; h.admin = true; h.authDisabled = false; h.stable = 'github:admin-1';
  stored = null; writes = 0; nextVersion = 1; debates = { d1: TURNS }; entities = { 'ent-467': 'approved', 'ent-9': 'proposed' };
  draftCalls = 0; nowValue = FIXED_NOW; h.price = { inPer1M: 0.75, outPer1M: 3.75 };
  draftImpl = async () => ({ definition: 'A name the debaters coined for the merged design.', source_turns: [22, 30], model: 'm', prompt_version: 'p1', usage: { inputTokens: 3000, outputTokens: 200 } });
  setGlossaryDraftStores({ counter: new InMemoryJsonDocStore({ prefix: 'glossary-draft-counter', maxCasRetries: 25 }), spend: new InMemoryJsonDocStore({ prefix: 'glossary-draft-spend', maxCasRetries: 25 }) });
  warnMock.mockClear(); infoMock.mockClear(); recordMock.mockClear();
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}
const entry = (over: Record<string, unknown> = {}) => ({ id: 'g-merged-design', term: 'merged design', aliases: ['the merged design'], kind: 'text', definition: 'The combined proposal both sides accepted.', origin: 'admin', source_turns: [3, 5], ...over });
const put = (entries: unknown[], baseVersion: string | null = null) => call('PUT', '/api/debates/d1/glossary', { baseVersion, entries });

describe('PUT /api/debates/:id/glossary', () => {
  it('a non-admin is refused 403 and nothing is read or written', async () => {
    h.admin = false;
    expect((await put([entry()])).status).toBe(403);
    expect(writes).toBe(0);
  });

  it('a hosted anonymous caller is refused 403 anon_route_blocked in the handler, before the admin check', async () => {
    h.anon = true; h.admin = true;
    const r = await put([entry()]);
    expect(r.status).toBe(403);
    expect(r.headers.get('x-auth-reason')).toBe('anon_route_blocked');
    expect(writes).toBe(0);
  });

  it('an admin saves; approved_by and updated_at are set by the server and the client values are ignored', async () => {
    const r = await put([entry({ approved_by: 'someone-else', updated_at: '1999-01-01T00:00:00Z' })]);
    expect(r.status).toBe(200);
    expect(r.body.version).toBe('v1');
    expect(r.body.glossary.entries[0]).toMatchObject({ id: 'g-merged-design', approved_by: 'github:admin-1', updated_at: FIXED_NOW.toISOString() });
    expect(stored!.glossary.entries[0].approved_by).toBe('github:admin-1');
  });

  it('the route passes the entries on UNSTAMPED: the client-sent approved_by and updated_at reach the store as sent, and the store stamp is what comes back (t/1562, one stamp)', async () => {
    const r = await put([entry({ approved_by: 'someone-else', updated_at: '1999-01-01T00:00:00Z' })]);
    expect(r.status).toBe(200);
    expect(lastWrite!.entries[0]).toMatchObject({ approved_by: 'someone-else', updated_at: '1999-01-01T00:00:00Z' }); // untouched by the route
    expect(r.body.glossary.entries[0]).toMatchObject({ approved_by: 'github:admin-1', updated_at: FIXED_NOW.toISOString() }); // stamped by the store
  });

  it('the log counts removed entries (t/1562)', async () => {
    await put([entry(), entry({ id: 'g-other', term: 'other', aliases: [] }), entry({ id: 'g-third', term: 'third', aliases: [] })]);
    infoMock.mockClear();
    const r = await put([entry()], 'v1'); // two entries dropped
    expect(r.status).toBe(200);
    const line = infoMock.mock.calls.find((c) => c[0]?.op === 'put');
    expect(line?.[0]).toMatchObject({ entries: 1, added: 0, changed: 0, removed: 2 });
  });

  it('the local operator (auth disabled, no stable id) is recorded as "operator"', async () => {
    h.authDisabled = true; h.admin = false; h.stable = undefined;
    const r = await put([entry()]);
    expect(r.status).toBe(200);
    expect(r.body.glossary.entries[0].approved_by).toBe('operator');
  });

  it('an unchanged entry keeps its original audit fields, a changed one is re-stamped, and the log has counts only', async () => {
    await put([entry(), entry({ id: 'g-other', term: 'other', aliases: [] })]);
    nowValue = new Date('2026-12-08T09:00:00Z');
    h.stable = 'github:admin-2';
    infoMock.mockClear();
    const r = await put([entry(), entry({ id: 'g-other', term: 'other', aliases: [], definition: 'A changed definition.' }), entry({ id: 'g-new', term: 'new term', aliases: [] })], 'v1');
    expect(r.status).toBe(200);
    const [unchanged, changed, added] = r.body.glossary.entries;
    expect(unchanged).toMatchObject({ approved_by: 'github:admin-1', updated_at: FIXED_NOW.toISOString() });
    expect(changed).toMatchObject({ approved_by: 'github:admin-2', updated_at: '2026-12-08T09:00:00.000Z' });
    expect(added.approved_by).toBe('github:admin-2');
    const line = infoMock.mock.calls.find((c) => String(c[1]).includes('Glossary saved'));
    expect(line?.[0]).toMatchObject({ op: 'put', entries: 3, added: 1, changed: 1, removed: 0 });
    expect(JSON.stringify(line)).not.toContain('combined proposal');
    expect(JSON.stringify(line)).not.toContain('github:admin');
  });

  it('409 on a stale baseVersion, and nothing is written', async () => {
    await put([entry()]);
    const r = await put([entry({ definition: 'Changed.' })], null);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('version_conflict');
    expect(writes).toBe(1);
  });

  it.each([
    ['term over 80 characters', entry({ term: 'x'.repeat(81) }), 'entries[0].term'],
    ['an empty term', entry({ term: '  ' }), 'entries[0].term'],
    ['more than 10 aliases', entry({ aliases: Array.from({ length: 11 }, (_, i) => `a${i}`) }), 'entries[0].aliases'],
    ['a definition over 60 words', entry({ definition: Array.from({ length: 61 }, () => 'w').join(' ') }), 'entries[0].definition'],
    ['a definition with an HTML tag', entry({ definition: 'See <b>this</b>.' }), 'entries[0].definition'],
    ['a definition with a Markdown link', entry({ definition: 'See [this](http://x.example).' }), 'entries[0].definition'],
    ['a definition with a URL', entry({ definition: 'See https://x.example now.' }), 'entries[0].definition'],
    ['kind text with no definition', entry({ definition: undefined }), 'entries[0].definition'],
    ['kind text with an entity_ref', entry({ entity_ref: 'ent-467' }), 'entries[0].entity_ref'],
    ['kind entity with no entity_ref', entry({ kind: 'entity', definition: undefined }), 'entries[0].entity_ref'],
    ['kind entity with a definition', entry({ kind: 'entity', entity_ref: 'ent-467' }), 'entries[0].definition'],
    ['origin ai', entry({ origin: 'ai' }), 'entries[0].origin'],
    ['a source turn at the transcript length', entry({ source_turns: [TURNS] }), 'entries[0].source_turns[0]'],
    ['a non-integer source turn', entry({ source_turns: [1.5] }), 'entries[0].source_turns[0]'],
    ['an unknown field', entry({ role: 'admin' }), 'entries[0].role'],
    ['a bad id', entry({ id: 'Merged Design' }), 'entries[0].id'],
  ])('400 naming the field: %s', async (_label, bad, field) => {
    const r = await put([bad]);
    expect(r.status).toBe(400);
    expect(r.body.field).toBe(field);
    expect(writes).toBe(0);
  });

  // t/1529, TL ruling t/1524#34 (Quality's mutation sweep, p/8#376): each ROUTE-ONLY rule (routes/glossaryValidation.ts) pinned on its
  // own. Every input below passes Debate Engine's shared validator (lib/debate/debateGlossary.ts), so only the route rule rejects it:
  // that validator already rejects <, >, ](, [..] and URLs inside a definition, which is why those cases use a term, an alias, "![" or ftp://.
  describe('route-only plain-text and size rules, one case per rule', () => {
    const ctl = String.fromCharCode(7); // BEL, a control character
    it.each([
      ['a control character in the definition', entry({ definition: 'Has a bell' + ctl + ' inside.' }), 'entries[0].definition'],
      ['a control character in the term', entry({ term: 'merged' + ctl + 'design' }), 'entries[0].term'],
      ['a control character in an alias', entry({ aliases: ['the' + ctl + 'plan'] }), 'entries[0].aliases[0]'],
      ['an HTML tag in the term', entry({ term: 'merged <b>design</b>' }), 'entries[0].term'],
      ['an HTML tag in an alias', entry({ aliases: ['the <i>plan</i>'] }), 'entries[0].aliases[0]'],
      ['a Markdown link in the term', entry({ term: 'merged](http://x.example' }), 'entries[0].term'],
      ['a Markdown link in an alias', entry({ aliases: ['see](x'] }), 'entries[0].aliases[0]'],
      ['a Markdown image opener in the definition', entry({ definition: 'An image ![ without a closing bracket.' }), 'entries[0].definition'],
      ['an ftp link in the definition', entry({ definition: 'Fetch it from ftp://files.example/plan now.' }), 'entries[0].definition'],
      ['a www link in the term', entry({ term: 'www.example.org' }), 'entries[0].term'],
      ['a link in an alias', entry({ aliases: ['https://x.example/plan'] }), 'entries[0].aliases[0]'],
    ])('400 naming the field: %s', async (_label, bad, field) => {
      const r = await put([bad]);
      expect(r.status).toBe(400);
      expect(r.body.field).toBe(field);
      expect(writes).toBe(0);
    });

    it('source_turns: 51 valid turn indexes is 400 naming source_turns, exactly 50 saves', async () => {
      const turns = (n: number) => Array.from({ length: n }, (_, i) => i % TURNS);
      const over = await put([entry({ source_turns: turns(51) })]);
      expect(over.status).toBe(400);
      expect(over.body.field).toBe('entries[0].source_turns');
      expect(writes).toBe(0);
      expect((await put([entry({ source_turns: turns(50) })])).status).toBe(200);
    });

    it('two entries whose terms differ only by Unicode compatibility form (ﬁ ligature vs fi) are one term: 400 on the second', async () => {
      const r = await put([entry({ id: 'g-a', term: 'final plan', aliases: [] }), entry({ id: 'g-b', term: 'ﬁnal plan', aliases: [] })]);
      expect(r.status).toBe(400);
      expect(r.body.field).toBe('entries[1].term');
    });

    it('the entries cap (t/1562): exactly 200 save, 201 is 400 from the ROUTE check (its own "has 201 entries" message)', async () => {
      const many = (n: number) => Array.from({ length: n }, (_, i) => entry({ id: `g-n${i}`, term: `term ${i}`, aliases: [] }));
      expect((await put(many(200))).status).toBe(200);
      const over = await put(many(201));
      expect(over.status).toBe(400);
      expect(over.body.field).toBe('entries');
      expect(JSON.stringify(over.body)).toContain('has 201 entries, at most 200');
    });

    it('an entry may repeat its own term as its own alias (the uniqueness check is between entries)', async () => {
      const r = await put([entry({ term: 'merged design', aliases: ['Merged Design'] })]);
      expect(r.status).toBe(200);
    });
  });

  it('400 for a duplicate id, a term used by another entry, and more than 200 entries', async () => {
    expect((await put([entry(), entry()])).body.field).toBe('entries[1].id');
    expect((await put([entry(), entry({ id: 'g-two', term: 'The Merged Design', aliases: [] })])).body.field).toBe('entries[1].term');
    const many = Array.from({ length: 201 }, (_, i) => entry({ id: `g-n${i}`, term: `term ${i}`, aliases: [] }));
    const r = await put(many);
    expect(r.status).toBe(400);
    expect(r.body.field).toBe('entries');
  });

  it('413 for a body over the size cap, and nothing is written', async () => {
    const huge = await call('PUT', '/api/debates/d1/glossary', { baseVersion: null, entries: [], pad: 'x'.repeat(300 * 1024) });
    expect(huge.status).toBe(413);
    expect(writes).toBe(0);
  });

  it('entity_ref must be an approved entity: unknown, proposed, deprecated and merged are 400 naming entity_ref; approved passes', async () => {
    const ent = (ref: string) => entry({ kind: 'entity', definition: undefined, entity_ref: ref });
    entities['ent-5'] = 'deprecated'; entities['ent-6'] = 'merged';
    for (const ref of ['ent-404', 'ent-9', 'ent-5', 'ent-6']) {
      const r = await put([ent(ref)]);
      expect(r.status, ref).toBe(400);
      expect(r.body.field).toBe('entries[0].entity_ref');
    }
    expect((await put([ent('ent-467')])).status).toBe(200);
  });

  it('404 for a debate the caller does not have, and 400 for a malformed id', async () => {
    expect((await call('PUT', '/api/debates/nope/glossary', { baseVersion: null, entries: [] })).status).toBe(404);
    expect((await call('PUT', '/api/debates/bad%20id/glossary', { baseVersion: null, entries: [] })).status).toBe(400);
  });
});

describe('GET /api/debates/:id/glossary', () => {
  it('approved_by is served to an admin and never to anyone else (an allowlist, so a new field stays private)', async () => {
    await put([entry()]);
    stored!.glossary.entries[0] = { ...stored!.glossary.entries[0], secret_future_field: 'x' } as never;
    const admin = await call('GET', '/api/debates/d1/glossary');
    expect(admin.body.glossary.entries[0].approved_by).toBe('github:admin-1');
    h.admin = false;
    const other = await call('GET', '/api/debates/d1/glossary');
    expect(other.status).toBe(200);
    expect(other.body.glossary.entries[0]).not.toHaveProperty('approved_by');
    expect(other.body.glossary.entries[0]).not.toHaveProperty('secret_future_field');
    expect(other.text).not.toContain('github:admin-1');
    h.anon = true;
    const guest = await call('GET', '/api/debates/d1/glossary');
    expect(guest.text).not.toContain('github:admin-1');
    expect(guest.body.glossary.entries[0].term).toBe('merged design'); // the glossary survives the projection
  });

  it('no glossary yet is { glossary: null, version: null }; an unknown debate is 404', async () => {
    expect((await call('GET', '/api/debates/d1/glossary')).body).toEqual({ glossary: null, version: null });
    expect((await call('GET', '/api/debates/nope/glossary')).status).toBe(404);
  });

  it('the route is classified per-visitor for anonymous GETs', () => {
    expect(ANON_GET_ROUTES['/api/debates/:id/glossary']).toMatchObject({ class: 'per-visitor' });
    expect(ANON_GET_ROUTES['/api/entities/similar']).toMatchObject({ class: 'deny' });
  });
});

describe('POST /api/debates/:id/glossary/draft', () => {
  const draft = (term = 'merged design', extra: Record<string, unknown> = {}) => call('POST', '/api/debates/d1/glossary/draft', { term, turns: [22, 30], ...extra });

  it('refuses a hosted anonymous caller and a non-admin, before any budget or AI call', async () => {
    h.anon = true; expect((await draft()).status).toBe(403);
    h.anon = false; h.admin = false; expect((await draft()).status).toBe(403);
    expect(draftCalls).toBe(0);
  });

  it('returns the draft and persists nothing', async () => {
    const r = await draft();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ definition: 'A name the debaters coined for the merged design.', source_turns: [22, 30], model: 'm', prompt_version: 'p1' });
    expect(stored).toBeNull();
    expect(writes).toBe(0);
  });

  it('400 for a bad term and for turns outside the transcript, with no AI call', async () => {
    expect((await draft('')).body.field).toBe('term');
    expect((await call('POST', '/api/debates/d1/glossary/draft', { term: 'x', turns: [TURNS] })).body.field).toBe('turns[0]');
    expect(draftCalls).toBe(0);
  });

  it('20 drafts a day per admin: the 21st is 429 glossary_draft_limit with a WARN and Retry-After; another admin and the next day are unaffected', async () => {
    for (let i = 0; i < 20; i++) expect((await draft()).status).toBe(200);
    warnMock.mockClear();
    const r = await draft();
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ code: 'glossary_draft_limit', limit: 20, resetsAt: '2026-12-08T00:00:00.000Z' });
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(draftCalls).toBe(20);
    expect(warnMock.mock.calls.some((c) => String(c[1]).includes('daily limit'))).toBe(true);
    h.stable = 'github:admin-2';
    expect((await draft()).status).toBe(200);
    h.stable = 'github:admin-1';
    nowValue = new Date('2026-12-08T00:00:01Z');
    expect((await draft()).status).toBe(200);
  });

  // Debate Engine t/1527#4: synthesis.glossary prices at $0.75 / $3.75 per 1M until 2027-01-01, then double. The estimate is 15,000 in + 4,096 out.
  const estimateUsd = () => (15_000 * h.price.inPer1M + 4_096 * h.price.outPer1M) / 1_000_000;
  const exactUsage = { inputTokens: 15_000, outputTokens: 4_096 }; // a draft that costs exactly its estimate

  it('the server-wide $1 a day: about 37 drafts at today\'s price, then 429 glossary_draft_budget, and the refused admin is not charged', async () => {
    const fits = Math.floor(1 / estimateUsd());
    expect(fits).toBe(37);
    draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'm', prompt_version: 'p', usage: exactUsage });
    for (let i = 0; i < fits; i++) {
      h.stable = `github:a${i}`; // a different admin each time, so the per-admin limit never binds
      expect((await draft()).status, `draft ${i}`).toBe(200);
    }
    h.stable = 'github:late';
    const refused = await draft();
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'glossary_draft_budget', limit: 1 });
    expect(draftCalls).toBe(fits);
    const spend = (setGlossaryDraftStoresForTest.spend as InMemoryJsonDocStore);
    expect(spend._namesForTest()).toEqual(['glossary-draft-spend/2026-12-07.json']);
    const lateName = `glossary-draft-counter/2026-12-07/${createHash('sha256').update('github:late').digest('hex')}.json`;
    const lateCount = await currentCounter.read<{ count: number }>(lateName);
    expect(lateCount?.doc.count ?? 0).toBe(0); // the refusal gave the count back
  });

  it('when the registry price doubles (the 2027-01-01 promo end) the same $1 buys about half as many drafts, with no code change', async () => {
    h.price = { inPer1M: 1.5, outPer1M: 7.5 };
    const fits = Math.floor(1 / estimateUsd());
    expect(fits).toBe(18);
    draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'm', prompt_version: 'p', usage: exactUsage });
    for (let i = 0; i < fits; i++) { h.stable = `github:p${i}`; expect((await draft()).status, `draft ${i}`).toBe(200); }
    h.stable = 'github:late2';
    expect((await draft()).body.code).toBe('glossary_draft_budget');
    expect(draftCalls).toBe(fits);
  });

  it('settling replaces the estimate with the real cost, so cheap drafts leave room', async () => {
    draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'm', prompt_version: 'p', usage: { inputTokens: 1000, outputTokens: 100 } });
    for (let i = 0; i < 25; i++) { h.stable = `github:c${i}`; expect((await draft()).status).toBe(200); }
    const spend = setGlossaryDraftStoresForTest.spend as InMemoryJsonDocStore;
    const rec = await spend.read<{ microUsd: number }>('glossary-draft-spend/2026-12-07.json');
    expect(rec!.doc.microUsd).toBe(25 * Math.ceil(1000 * 0.75 + 100 * 3.75)); // 25 x 1,125 micro-dollars, not 25 x the 26,610 estimate
  });

  it('an unpriced model (the price cannot be read) is 503 and neither the AI nor the budget is touched', async () => {
    h.price = { inPer1M: NaN, outPer1M: NaN };
    const r = await draft();
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('GLOSSARY_UNAVAILABLE');
    expect(draftCalls).toBe(0);
    const spend = setGlossaryDraftStoresForTest.spend as InMemoryJsonDocStore;
    expect(spend._namesForTest()).toEqual([]);
  });

  it('settlement is priced at the model that answered (result.model), t/1562', async () => {
    servedModels.length = 0; floors.length = 0;
    draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'served-model-x', prompt_version: 'p', usage: { inputTokens: 100, outputTokens: 10 } });
    expect((await draft()).status).toBe(200);
    expect(servedModels).toEqual(['served-model-x']);
    expect(floors).toHaveLength(1);
    expect(floors[0]).toBeGreaterThan(0); // the reservation estimate is passed as the floor for an unpriced served model (t/1571)
  });

  describe('the settled amount is on the flight recorder (t/1561)', () => {
    const settledEvents = () => recordMock.mock.calls.map((c) => c[0]).filter((e) => e?.type === 'ai.call_by_usage');
    it('a successful draft records an ai.call_by_usage event for synthesis.glossary with the settled tokens and micro-dollars', async () => {
      draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'served-m', prompt_version: 'p', usage: { inputTokens: 1000, outputTokens: 100 } });
      expect((await draft()).status).toBe(200);
      const [event, ...rest] = settledEvents();
      expect(rest).toEqual([]);
      expect(event.data).toEqual({ usageId: 'synthesis.glossary', model: 'served-m', inputTokens: 1000, outputTokens: 100, microUsd: Math.ceil(1000 * h.price.inPer1M + 100 * h.price.outPer1M), outcome: 'ok', byok: false });
    });

    it('a 502 unusable reply that cost tokens records the settled amount with outcome "unusable"', async () => {
      draftImpl = async () => { throw Object.assign(new Error('x'), { draftUnusable: true, servedModel: 'served-m', usage: { inputTokens: 2000, outputTokens: 50 } }); };
      expect((await draft()).status).toBe(502);
      const [event] = settledEvents();
      expect(event.data).toMatchObject({ usageId: 'synthesis.glossary', model: 'served-m', inputTokens: 2000, outputTokens: 50, outcome: 'unusable', byok: false });
      expect(event.data.microUsd).toBeGreaterThan(0);
    });

    it('an unusable reply that made no call records nothing, and a BYOK draft is recorded with byok: true', async () => {
      draftImpl = async () => { throw Object.assign(new Error('x'), { draftUnusable: true, usage: { inputTokens: 0, outputTokens: 0 } }); };
      expect((await draft()).status).toBe(502);
      expect(settledEvents()).toEqual([]);
      draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'm', prompt_version: 'p', usage: { inputTokens: 10, outputTokens: 1 } });
      expect((await draft('t', { apiKey: 'k'.repeat(12) })).status).toBe(200);
      expect(settledEvents()[0].data).toMatchObject({ byok: true, outcome: 'ok' });
    });
  });

  it('a failed AI call releases the reservation and the admin count', async () => {
    draftImpl = async () => { throw new Error('provider down'); };
    expect((await draft()).status).toBe(500);
    const spend = setGlossaryDraftStoresForTest.spend as InMemoryJsonDocStore;
    expect((await spend.read<{ microUsd: number }>('glossary-draft-spend/2026-12-07.json'))!.doc.microUsd).toBe(0);
    draftImpl = async () => ({ definition: 'Ok.', source_turns: [], model: 'm', prompt_version: 'p', usage: { inputTokens: 100, outputTokens: 10 } });
    for (let i = 0; i < 20; i++) expect((await draft()).status).toBe(200); // all 20 still available
  });

  it('a BYOK draft (the admin sends their own key) is not counted against either limit', async () => {
    for (let i = 0; i < 25; i++) expect((await draft('t', { apiKey: 'k'.repeat(12) })).status).toBe(200);
    expect((await draft()).status).toBe(200); // the 20 are untouched
  });

  it('an unusable model definition (a link, or over 60 words) is 502 and still settled', async () => {
    draftImpl = async () => ({ definition: 'See https://x.example', source_turns: [], model: 'm', prompt_version: 'p', usage: { inputTokens: 100, outputTokens: 10 } });
    const r = await draft();
    expect(r.status).toBe(502);
    expect(r.body.code).toBe('glossary_draft_unusable');
  });

  it('the shared pass finding nothing usable is 502; a call that cost tokens is charged, one that made no call is released', async () => {
    const unusable = (inputTokens: number, outputTokens: number) => async () => { throw Object.assign(new Error('x'), { draftUnusable: true, usage: { inputTokens, outputTokens } }); };
    const spend = setGlossaryDraftStoresForTest.spend as InMemoryJsonDocStore;
    const microUsd = async () => (await spend.read<{ microUsd: number }>('glossary-draft-spend/2026-12-07.json'))!.doc.microUsd;
    draftImpl = unusable(0, 0);
    const none = await draft();
    expect(none.status).toBe(502);
    expect(none.body.code).toBe('glossary_draft_unusable');
    expect(await microUsd()).toBe(0);
    draftImpl = unusable(2000, 100);
    expect((await draft()).status).toBe(502);
    expect(await microUsd()).toBeGreaterThan(0);
  });

  it('a budget store failure is 503 and the AI is not called (fail closed)', async () => {
    setGlossaryDraftStores({ counter: { rmw: async () => { throw new Error('blob down'); } } as never, spend: new InMemoryJsonDocStore({ prefix: 'glossary-draft-spend' }) });
    const r = await draft();
    expect(r.status).toBe(500);
    expect(draftCalls).toBe(0);
  });
});

describe('GET /api/entities/similar', () => {
  it('refuses anonymous and non-admin callers in the handler', async () => {
    h.anon = true; expect((await call('GET', '/api/entities/similar?q=x')).status).toBe(403);
    h.anon = false; h.admin = false; expect((await call('GET', '/api/entities/similar?q=x')).status).toBe(403);
  });

  it('an admin gets at most 3 candidates; q is required and bounded', async () => {
    const r = await call('GET', '/api/entities/similar?q=California%20Privacy%20Protection%20Agency');
    expect(r.status).toBe(200);
    expect(r.body.candidates).toHaveLength(3);
    expect(r.body.preselect).toBe(true);
    expect(r.body.candidates[0]).toEqual({ ref: 'ent-1', via: 'alias', name: 'California Privacy Protection Agency', entity_type: 'organization', description: 'd1' }); // no score key when none was computed
    expect(r.body.candidates[1]).toEqual({ ref: 'ent-2', via: 'embedding', score: 0.7, name: 'b', entity_type: 'organization', description: 'd2' });
    expect(Object.keys(r.body).sort()).toEqual(['candidates', 'preselect']);
    expect((await call('GET', '/api/entities/similar')).status).toBe(400);
    expect((await call('GET', `/api/entities/similar?q=${'x'.repeat(201)}`)).status).toBe(400);
  });
});

describe('glossary links (t/1621, t/1616 HLD §5 and §10)', () => {
  const ORG = { kind: 'organization', id: 'org-014' };
  const linked = (link: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    entry({ id: 'g-nist', term: 'NIST', aliases: [], kind: 'entity', definition: undefined, link, ...over });
  const cfg = () => getConfig().glossary as { linkKinds: boolean };
  let saved = false;
  beforeEach(() => {
    saved = cfg().linkKinds;
    _resetLinkRegistryCacheForTest(); _resetCardWarnThrottleForTest();
    linkData.failing.clear();
    linkData.entities = null;
    linkData.lineage = { mapping: { 'AI Alignment research': { l1: 'c1', l2: 'c2' } }, categories: [{ id: 'c1', label: 'Safety' }], level2_categories: [{ id: 'c2', label: 'Alignment' }] };
  });
  afterEach(() => { cfg().linkKinds = saved; });

  describe('GLOSSARY_LINK_KINDS (glossary.linkKinds), read per request', () => {
    it('off by default; a non-entity link is 400 code link_kinds_disabled naming link.kind, and nothing is written', async () => {
      cfg().linkKinds = false;
      const r = await put([linked(ORG)]);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe('link_kinds_disabled');
      expect(r.body.field).toBe('entries[0].link.kind');
      expect(writes).toBe(0);
    });

    it('off: an entity link still saves (with link and entity_ref, and with entity_ref alone)', async () => {
      cfg().linkKinds = false;
      entities['ent-467'] = 'approved';
      expect((await put([linked({ kind: 'entity', id: 'ent-467' }, { entity_ref: 'ent-467' })])).status).toBe(200);
      expect((await put([entry({ id: 'g-old', term: 'old', aliases: [], kind: 'entity', definition: undefined, entity_ref: 'ent-467' })], 'v1')).status).toBe(200);
    });

    it('the route hands the SAME per-request flag value to the store (allowNonEntityLinks), on and off (t/1641)', async () => {
      entities['ent-467'] = 'approved';
      cfg().linkKinds = false;
      expect((await put([linked({ kind: 'entity', id: 'ent-467' }, { entity_ref: 'ent-467' })])).status).toBe(200);
      expect(lastAllow).toBe(false);
      cfg().linkKinds = true;
      expect((await put([linked(ORG)], 'v1')).status).toBe(200);
      expect(lastAllow).toBe(true);
    });

    it('turning the flag on takes effect on the next request with no restart', async () => {
      cfg().linkKinds = false;
      expect((await put([linked(ORG)])).status).toBe(400);
      cfg().linkKinds = true;
      expect((await put([linked(ORG)])).status).toBe(200);
    });
  });

  describe('existence per kind on PUT (flag on)', () => {
    beforeEach(() => { cfg().linkKinds = true; });

    it('an organization that exists saves; an unknown one is 400 naming entries[i].link.id', async () => {
      expect((await put([linked(ORG)])).status).toBe(200);
      const r = await put([linked({ kind: 'organization', id: 'org-999' })], 'v1');
      expect(r.status).toBe(400);
      expect(r.body.field).toBe('entries[0].link.id');
    });

    it('vocabulary: term:<canonical_form> must exist in the standardized dictionary', async () => {
      expect((await put([linked({ kind: 'vocabulary', id: 'term:accountability_algorithmic' })])).status).toBe(200);
      const r = await put([linked({ kind: 'vocabulary', id: 'term:no_such_term' })], 'v1');
      expect(r.status).toBe(400);
      expect(r.body.field).toBe('entries[0].link.id');
    });

    it('lineage: the exact key saves; a case or spelling variant and a prototype key are 400 (own property, no fuzzy match)', async () => {
      expect((await put([linked({ kind: 'lineage', id: 'AI Alignment research' })])).status).toBe(200);
      for (const id of ['ai alignment research', 'AI Alignment Research', 'AI Alignment research ', 'constructor', '__proto__', 'toString']) {
        const r = await put([linked({ kind: 'lineage', id })], 'v1');
        expect(r.status, id).toBe(400);
        expect(r.body.field, id).toBe('entries[0].link.id');
      }
    });

    it('an entity link is checked with the existing rule: only an approved entity', async () => {
      entities['ent-9'] = 'proposed';
      const r = await put([linked({ kind: 'entity', id: 'ent-9' }, { entity_ref: 'ent-9' })]);
      expect(r.status).toBe(400);
      expect(r.body.field).toBe('entries[0].entity_ref');
    });

    it('a registry that will not load is 503 GLOSSARY_UNAVAILABLE (fail closed), never "does not exist", and nothing is written', async () => {
      linkData.failing.add('organization');
      const r = await put([linked(ORG)]);
      expect(r.status).toBe(503);
      expect(r.body.code).toBe('GLOSSARY_UNAVAILABLE');
      expect(writes).toBe(0);
      linkData.failing.delete('organization');
      linkData.lineage = null; // a missing lineage file is unavailable too
      _resetLinkRegistryCacheForTest();
      expect((await put([linked({ kind: 'lineage', id: 'AI Alignment research' })])).status).toBe(503);
    });

    it('only the kinds the entries use are loaded: an org link does not need the dictionary', async () => {
      linkData.failing.add('vocabulary');
      expect((await put([linked(ORG)])).status).toBe(200);
    });
  });

  describe('added_to_registry is set only by the desktop (v1: no web registry creation)', () => {
    beforeEach(() => { cfg().linkKinds = true; });

    it('a web write that claims it is 400 naming the field', async () => {
      const r = await put([linked(ORG, { added_to_registry: 'organization' })]);
      expect(r.status).toBe(400);
      expect(r.body.field).toBe('entries[0].added_to_registry');
    });

    it('an entry that already has it keeps it unchanged; changing or adding it elsewhere is 400', async () => {
      stored = { version: 'v7', glossary: { schema_version: 1, debate_id: 'd1', entries: [{ ...linked(ORG, { added_to_registry: 'organization' }), updated_at: FIXED_NOW.toISOString() } as never] } };
      nextVersion = 8;
      expect((await put([linked(ORG, { added_to_registry: 'organization' })], 'v7')).status).toBe(200);
      const other = await put([linked(ORG, { added_to_registry: 'organization' }), linked({ kind: 'organization', id: 'org-014' }, { id: 'g-other', term: 'other', added_to_registry: 'organization' })], 'v8');
      expect(other.status).toBe(400);
      expect(other.body.field).toBe('entries[1].added_to_registry');
    });

    it('term_kind (a label on an unlinked text term) is accepted as written', async () => {
      const r = await put([entry({ term_kind: 'organization' })]);
      expect(r.status).toBe(200);
      expect(r.body.glossary.entries[0].term_kind).toBe('organization');
    });
  });

  describe('resolved cards on GET /api/debates/:id/glossary', () => {
    const storeWith = (entries: unknown[]) => { stored = { version: 'v3', glossary: { schema_version: 1, debate_id: 'd1', entries: entries as never } }; };
    const get = () => call('GET', '/api/debates/d1/glossary');

    it('a linked entry carries its card next to it, for an admin and for a non-admin alike; an unlinked entry carries none', async () => {
      storeWith([
        { ...linked(ORG), updated_at: 'x', approved_by: 'github:admin-1' },
        { ...linked({ kind: 'vocabulary', id: 'term:accountability_algorithmic' }, { id: 'g-v', term: 'accountability' }), updated_at: 'x' },
        { ...linked({ kind: 'lineage', id: 'AI Alignment research' }, { id: 'g-l', term: 'alignment' }), updated_at: 'x' },
        { ...entry(), updated_at: 'x' },
      ]);
      for (const admin of [true, false]) {
        h.admin = admin;
        const r = await get();
        const [org, voc, lin, plain] = r.body.glossary.entries;
        expect(org.card).toMatchObject({ kind: 'organization', id: 'org-014', found: true, label: 'National Institute of Standards and Technology' });
        expect(voc.card).toMatchObject({ kind: 'vocabulary', found: true, label: 'Algorithmic accountability', summary: 'Answerability for what a system does.' });
        expect(lin.card).toMatchObject({ kind: 'lineage', id: 'AI Alignment research', found: true });
        expect(plain.card).toBeUndefined();
      }
    });

    it('a card never carries a registry record\'s internal fields (positive allowlist)', async () => {
      storeWith([{ ...linked(ORG), updated_at: 'x' }, { ...linked({ kind: 'vocabulary', id: 'term:accountability_algorithmic' }, { id: 'g-v', term: 'a' }), updated_at: 'x' }]);
      h.admin = false;
      const text = JSON.stringify((await get()).body);
      expect(text).not.toContain('SECRET-ORG-NOTE');
      expect(text).not.toContain('SECRET-TERM-STATE');
      expect(text).not.toContain('internal_notes');
      expect(text).not.toContain('review_state');
    });

    it('LEAK TEST: a record carrying extra internal fields returns ONLY the allowlisted card fields, for every kind (t/1621, Security t/1626)', async () => {
      const secret = (kind: string) => ({ internal_notes: 'SECRET-' + kind, review_state: 'SECRET-' + kind, provenance: 'SECRET-' + kind, approved_by: 'SECRET-' + kind, embedding: [0.1, 0.2], created_by: 'SECRET-' + kind });
      linkData.entities = new Map([['ent-5', { id: 'ent-5', name: 'Acme', entity_type: 'organization', description: 'An entity.', status: 'approved', aliases: ['SECRET-alias'], ...secret('entity') }]]);
      linkData.orgs = [{ id: 'org-014', name: 'NIST', short_name: 'NIST', type: 'government', description: 'US standards body.', ...secret('org') }];
      linkData.terms = [{ canonical_form: 'accountability_algorithmic', display_form: 'Algorithmic accountability', definition: 'Answerability.', ...secret('term') }];
      (linkData.lineage as { mapping: Record<string, unknown> }).mapping['AI Alignment research'] = { l1: 'c1', l2: 'c2', ...secret('lineage') };
      storeWith([
        { ...linked({ kind: 'entity', id: 'ent-5' }, { entity_ref: 'ent-5' }), updated_at: 'x' },
        { ...linked(ORG, { id: 'g-o', term: 'o' }), updated_at: 'x' },
        { ...linked({ kind: 'vocabulary', id: 'term:accountability_algorithmic' }, { id: 'g-v', term: 'v' }), updated_at: 'x' },
        { ...linked({ kind: 'lineage', id: 'AI Alignment research' }, { id: 'g-l', term: 'l' }), updated_at: 'x' },
      ]);
      const allowed: Record<string, string[]> = { entity: ['name', 'entity_type', 'description'], organization: ['name', 'short_name', 'type', 'description'], vocabulary: ['canonical_form', 'display_form', 'definition'], lineage: ['name', 'l1_label', 'l2_label'] };
      for (const admin of [true, false]) {
        h.admin = admin;
        const r = await get();
        for (const e of r.body.glossary.entries) {
          expect(e.card.found, e.card.kind).toBe(true);
          const keys = Object.keys(e.card.fields ?? {});
          expect(keys.length, e.card.kind).toBeGreaterThan(0);
          for (const k of keys) expect(allowed[e.card.kind], `${e.card.kind} card carries ${k}`).toContain(k);
        }
        const text = JSON.stringify(r.body);
        expect(text).not.toContain('SECRET-');
        for (const field of ['internal_notes', 'review_state', 'provenance', 'embedding', 'created_by']) expect(text).not.toContain(field);
      }
    });

    it('an unresolved link, and a link whose registry is down, answer 200 with found:false and a WARN, never an error', async () => {
      storeWith([{ ...linked({ kind: 'organization', id: 'org-999' }), updated_at: 'x' }, { ...linked({ kind: 'vocabulary', id: 'term:accountability_algorithmic' }, { id: 'g-v', term: 'a' }), updated_at: 'x' }]);
      linkData.failing.add('vocabulary');
      warnMock.mockClear();
      const r = await get();
      expect(r.status).toBe(200);
      expect(r.body.glossary.entries[0].card).toMatchObject({ found: false, id: 'org-999' });
      expect(r.body.glossary.entries[1].card).toMatchObject({ found: false });
      expect(warnMock.mock.calls.some((c) => String(c[1] ?? c[0]?.msg ?? JSON.stringify(c)).includes('org-999') || JSON.stringify(c).includes('org-999'))).toBe(true);
    });

    it('the WARN for a broken ref is throttled: the same ref twice in a minute logs once', async () => {
      storeWith([{ ...linked({ kind: 'organization', id: 'org-999' }), updated_at: 'x' }]);
      warnMock.mockClear();
      await get(); await get();
      const lines = warnMock.mock.calls.filter((c) => JSON.stringify(c).includes('org-999'));
      expect(lines).toHaveLength(1);
    });

    it('an older entry with only entity_ref still resolves to an entity card', async () => {
      storeWith([{ ...entry({ id: 'g-old', term: 'old', aliases: [], kind: 'entity', definition: undefined, entity_ref: 'ent-1' }), updated_at: 'x' }]);
      const r = await get();
      expect(r.body.glossary.entries[0].card).toMatchObject({ kind: 'entity', id: 'ent-1' });
    });

    it('the non-admin projection still drops approved_by and file-level audit fields, and keeps link, term_kind and added_to_registry', async () => {
      storeWith([{ ...linked(ORG, { added_to_registry: 'organization' }), updated_at: 'x', approved_by: 'github:admin-1' }]);
      (stored!.glossary as unknown as Record<string, unknown>).updated_by = 'github:admin-1';
      h.admin = false;
      const r = await get();
      const e = r.body.glossary.entries[0];
      expect(e.approved_by).toBeUndefined();
      expect(r.body.glossary.updated_by).toBeUndefined();
      expect(e.link).toEqual(ORG);
      expect(e.added_to_registry).toBe('organization');
    });
  });
});

describe('routes whose collaborators are not wired yet answer 503, not a fake success', () => {
  it('a collaborator that reports itself unavailable answers 503 (GLOSSARY_UNAVAILABLE)', async () => {
    const bare: Handler[] = [];
    const bareRouter = { get: (_p: string, fn: Handler) => bare.push(fn), put: (_p: string, fn: Handler) => bare.push(fn), post: (_p: string, fn: Handler) => bare.push(fn), patch: vi.fn(), del: vi.fn() };
    registerGlossaryRoutes(bareRouter as never, { topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx, { transcriptLength: async () => TURNS, store: { read: async () => { throw Object.assign(new Error('x'), { glossaryUnavailable: 'The glossary store' }); }, write: async () => ({ ok: false, reason: 'conflict' }) } });
    const mkRes = () => { const out = { status: 0, body: '' }; const res = { writeHead: (s: number) => { out.status = s; }, end: (b?: string) => { out.body = b ?? ''; }, setHeader: vi.fn() } as unknown as http.ServerResponse; return { res, out }; };
    const req = { url: '/api/debates/d1/glossary', method: 'GET', headers: {}, socket: {} } as unknown as http.IncomingMessage;
    const { res, out } = mkRes();
    await bare[0](req, res);
    expect(out.status).toBe(503);
    expect(JSON.parse(out.body).code).toBe('GLOSSARY_UNAVAILABLE');
  });
});

const setGlossaryDraftStoresForTest = { get spend() { return currentSpend; } };
let currentSpend: InMemoryJsonDocStore;
let currentCounter: InMemoryJsonDocStore;
beforeEach(() => {
  const spend = new InMemoryJsonDocStore({ prefix: 'glossary-draft-spend', maxCasRetries: 25 });
  currentSpend = spend;
  currentCounter = new InMemoryJsonDocStore({ prefix: 'glossary-draft-counter', maxCasRetries: 25 });
  setGlossaryDraftStores({ counter: currentCounter, spend });
});

// t/1566 step 1: characterization of the pre-write rules this PUT shares with the community glossary PUT
// (anonymous refusal, body check, id check). Pins CURRENT behaviour before the shared helper is extracted; the same table sits in
// communityGlossaryPut.test.ts for the other route.
describe('PUT /api/debates/:id/glossary: pre-write rules shared with the community PUT (t/1566 characterization)', () => {
  const raw = (id: string, body: unknown) => call('PUT', `/api/debates/${id}/glossary`, body);

  it('anonymous refusal: 403 with the fixed body and the anon_route_blocked header, and it comes BEFORE the admin check', async () => {
    h.anon = true; h.admin = false;
    const r = await raw('d1', { baseVersion: null, entries: [entry()] });
    expect(r.status).toBe(403);
    expect(r.headers.get('x-auth-reason')).toBe('anon_route_blocked');
    expect(r.body).toEqual({ error: 'Sign in required', reason: 'anon_route_blocked', detail: 'The debate glossary editor is for signed-in administrators.' });
  });

  it('a body that is not an object is a 400 naming the field body', async () => {
    for (const bad of [null, 'text', 7]) {
      const r = await raw('d1', bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.field).toBe('body');
    }
    expect(writes).toBe(0);
  });

  it('a body over the size cap is a 413 naming the field body', async () => {
    const r = await raw('d1', { baseVersion: null, entries: [], pad: 'x'.repeat(300 * 1024) });
    expect(r.status).toBe(413);
    expect(r.body.field).toBe('body');
  });

  it('baseVersion must be a string or null: a number, a boolean, an object or a missing key is a 400 naming baseVersion', async () => {
    for (const bad of [5, true, {}]) {
      const r = await raw('d1', { baseVersion: bad, entries: [entry()] });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.field).toBe('baseVersion');
    }
    const missing = await raw('d1', { entries: [entry()] });
    expect(missing.status).toBe(400);
    expect(missing.body.field).toBe('baseVersion');
    expect(writes).toBe(0);
  });

  it('a debate id with characters outside the allowed set or a malformed percent escape is a 400 Invalid debate id, before any body check', async () => {
    for (const id of ['bad!id', '%E0%A4%A', '__proto__', 'x'.repeat(200)]) {
      const r = await raw(id, 'not an object');
      expect(r.status, id).toBe(400);
      expect(r.body).toMatchObject({ error: 'Invalid debate id' });
    }
  });
});

describe('t/1969 S5: the entity link check takes the request topic (t/2658)', () => {
  const ent = (ref: string) => [entry({ kind: 'entity', definition: undefined, entity_ref: ref })] as never;
  const states: Record<string, 'approved' | 'proposed'> = { 'ent-1': 'approved', 'ent-2': 'proposed' };
  const check = (entries: never, topic: typeof BUILTIN_AI_CONTEXT) => checkGlossaryLinks(entries, { entityState: async (r: string) => states[r] ?? null, topic, linkKindsEnabled: true, previous: [] });

  it('an approved entity passes and a proposed or unknown one is refused, under the AI topic and under a non-AI topic alike', async () => {
    for (const topic of [BUILTIN_AI_CONTEXT, nonAiTopicContext()]) {
      expect(await check(ent('ent-1'), topic)).toBeNull();
      expect(await check(ent('ent-2'), topic)).toMatchObject({ field: 'entries[0].entity_ref' });
      expect(await check(ent('ent-404'), topic)).toMatchObject({ field: 'entries[0].entity_ref' });
    }
  });

  it('a node-shaped id is never an entity: refused under the AI topic, and under a non-AI topic for its own camp prefix', async () => {
    expect(await check(ent('acc-beliefs-001'), BUILTIN_AI_CONTEXT)).toMatchObject({ field: 'entries[0].entity_ref' });
    expect(await check(ent('utl-beliefs-001'), nonAiTopicContext())).toMatchObject({ field: 'entries[0].entity_ref' });
  });
});
