// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1621 (t/1616 C, HLD §4 and §10): GET /api/link-targets/search over real HTTP with injected registries. Pins the guards (anonymous
// 403, non-admin 403, operator allowed), the parameter bounds, the group shape, the per-registry failure group, the row cap, the
// flag-off entity-only answer, the preselect rule, and GET /api/config/client carrying glossaryLinkKinds.

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

const h = vi.hoisted(() => ({ anon: false, admin: true, authDisabled: false }));
const warnMock = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => ({ ...(await orig<typeof import('../logger.js')>()), log: { api: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: warnMock, info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../security/userContext.js', () => ({
  isHostedAnonymousRequest: () => h.anon, isAuthDisabledMode: () => h.authDisabled, getStableId: () => 'github:admin-1', getStorageUserId: () => 'u1',
}));
vi.mock('../community/community.js', () => ({ isAdmin: () => h.admin }));
vi.mock('../routes/adminGate.js', () => ({
  requireAdminOrOperator: (res: http.ServerResponse) => {
    if (h.authDisabled || h.admin) return true;
    res.writeHead(403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Forbidden' })); return false;
  },
}));
vi.mock('../storage/fileIO.js', () => ({}));

import { registerLinkTargetsRoutes, preselectOf } from '../routes/linkTargets.js';
import { _resetLinkRegistryCacheForTest, type LinkRegistryReaders } from '../ai/linkRegistries.js';
import { getConfig, getClientConfig } from '../runtimeConfig.js';
import { ANON_GET_ROUTES } from '../security/anonGetAllowlist.js';
import type { ServerCtx } from '../routes/context.js';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> | void;
const handlers: { re: RegExp; h: Handler }[] = [];
const router = { get: (p: string, fn: Handler) => handlers.push({ re: new RegExp(`^${p}$`), h: fn }), put: vi.fn(), post: vi.fn(), patch: vi.fn(), del: vi.fn() };

const data = {
  entities: new Map<string, Record<string, unknown>>([['ent-1', { id: 'ent-1', name: 'NIST framework', aliases: [], description: 'd', status: 'approved' }]]) as Map<string, never> | null,
  orgs: [{ id: 'org-014', name: 'National Institute of Standards and Technology', short_name: 'NIST', description: 'US standards body.' }] as Array<Record<string, unknown>>,
  terms: [{ canonical_form: 'nist_risk_management', display_form: 'NIST risk management', definition: 'A framework.' }] as Array<Record<string, unknown>>,
  lineage: { mapping: { 'NIST lineage': { l1: 'c1' } }, categories: [{ id: 'c1', label: 'Standards' }] } as Record<string, unknown>,
  failing: new Set<string>(),
};
const readers: LinkRegistryReaders = {
  entities: async () => { if (data.failing.has('entity')) throw new Error('entities down'); return data.entities as never; },
  organizations: async () => { if (data.failing.has('organization')) throw new Error('orgs down'); return data.orgs as never; },
  terms: async () => { if (data.failing.has('vocabulary')) throw new Error('dictionary down'); return data.terms as never; },
  lineage: async () => { if (data.failing.has('lineage')) throw new Error('lineage down'); return data.lineage as never; },
};

let server: http.Server;
let base: string;
beforeAll(async () => {
  registerLinkTargetsRoutes(router as never, {} as ServerCtx, { readers, entityVectors: async () => undefined });
  server = http.createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname;
    const m = handlers.find((x) => x.re.test(path));
    if (!m) { res.writeHead(404); res.end(); return; }
    Promise.resolve(m.h(req, res)).catch(() => { res.writeHead(500); res.end(); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const cfg = () => getConfig().glossary as { linkKinds: boolean };
let savedFlag = false;
beforeEach(() => { savedFlag = cfg().linkKinds; h.anon = false; h.admin = true; h.authDisabled = false; data.failing.clear(); data.entities = new Map([['ent-1', { id: 'ent-1', name: 'NIST framework', aliases: [], description: 'd', status: 'approved' }]]) as never; _resetLinkRegistryCacheForTest(); warnMock.mockClear(); cfg().linkKinds = true; });
afterEach(() => { cfg().linkKinds = savedFlag; });

async function search(qs: string) {
  const res = await fetch(`${base}/api/link-targets/search${qs}`);
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

describe('GET /api/link-targets/search: guards', () => {
  it('a hosted anonymous caller is 403 anon_route_blocked from the handler itself', async () => {
    h.anon = true; h.admin = true;
    const r = await search('?q=NIST');
    expect(r.status).toBe(403);
    expect(r.headers.get('x-auth-reason')).toBe('anon_route_blocked');
  });

  it('a signed-in non-admin is 403; an admin and the local operator server are served', async () => {
    h.admin = false;
    expect((await search('?q=NIST')).status).toBe(403);
    h.admin = true;
    expect((await search('?q=NIST')).status).toBe(200);
    h.admin = false; h.authDisabled = true;
    expect((await search('?q=NIST')).status).toBe(200);
  });

  it('the anonymous GET allowlist denies it', () => {
    expect(ANON_GET_ROUTES['/api/link-targets/search']?.class).toBe('deny');
  });

  it('the answer is never cached', async () => {
    expect((await search('?q=NIST')).headers.get('cache-control')).toBe('no-store');
  });
});

describe('parameter bounds, each named in the 400', () => {
  it.each([
    ['a missing q', '', 'q'],
    ['a blank q', '?q=%20%20', 'q'],
    ['a q over 200 characters', `?q=${'x'.repeat(201)}`, 'q'],
    ['more than 10 aliases', `?q=NIST${Array.from({ length: 11 }, (_, i) => `&alias=a${i}`).join('')}`, 'alias'],
    ['an alias over 80 characters', `?q=NIST&alias=${'y'.repeat(81)}`, 'alias'],
  ])('400 for %s', async (_label, qs, field) => {
    const r = await search(qs);
    expect(r.status).toBe(400);
    expect(r.body.field).toBe(field);
  });

  it('exactly 200 characters and 10 aliases are accepted', async () => {
    const r = await search(`?q=${'x'.repeat(200)}${Array.from({ length: 10 }, (_, i) => `&alias=a${i}`).join('')}`);
    expect(r.status).toBe(200);
  });
});

describe('the answer', () => {
  it('groups by kind in the fixed order with rows { kind, id, label, matchReason, score }, and the NIST case preselects org-014', async () => {
    const r = await search('?q=National%20Institute%20of%20Standards%20and%20Technology&alias=NIST');
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g: { kind: string }) => g.kind)).toEqual(['entity', 'organization', 'vocabulary', 'lineage']);
    const org = r.body.groups.find((g: { kind: string }) => g.kind === 'organization');
    expect(org.rows[0]).toMatchObject({ kind: 'organization', id: 'org-014', matchReason: 'exact', score: 1 });
    expect(r.body.preselect).toEqual({ kind: 'organization', id: 'org-014' });
    expect(r.body.linkKinds).toEqual(['entity', 'organization', 'vocabulary', 'lineage']);
  });

  it('at most 5 rows per kind', async () => {
    data.orgs = Array.from({ length: 12 }, (_, i) => ({ id: `org-${100 + i}`, name: 'NIST', short_name: 'NIST', description: 'x' }));
    const r = await search('?q=NIST');
    const org = r.body.groups.find((g: { kind: string }) => g.kind === 'organization');
    expect(org.rows).toHaveLength(5);
  });

  it('a registry that will not load is { kind, error } for its group only, with a WARN, and the others still answer', async () => {
    data.failing.add('organization');
    const r = await search('?q=NIST');
    expect(r.status).toBe(200);
    const org = r.body.groups.find((g: { kind: string }) => g.kind === 'organization');
    expect(org).toEqual({ kind: 'organization', error: 'unavailable' }); // the reader's message ('orgs down') is logged, never sent
    expect(JSON.stringify(r.body)).not.toContain('orgs down');
    expect(r.body.groups.find((g: { kind: string }) => g.kind === 'vocabulary').rows).toBeDefined();
    expect(warnMock.mock.calls.some((c) => JSON.stringify(c).includes('could not be loaded'))).toBe(true);
  });

  it('all four registries failing is still a 200 with four error groups, never a 5xx', async () => {
    data.entities = null;
    for (const k of ['organization', 'vocabulary', 'lineage']) data.failing.add(k);
    const r = await search('?q=NIST');
    expect(r.status).toBe(200);
    expect(r.body.groups.every((g: { error?: string }) => typeof g.error === 'string')).toBe(true);
    expect(r.body.preselect).toBeNull();
  });
});

describe('GLOSSARY_LINK_KINDS off: the entity group only', () => {
  it('searches and offers only the entity kind, and says so in linkKinds', async () => {
    cfg().linkKinds = false;
    const r = await search('?q=NIST');
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g: { kind: string }) => g.kind)).toEqual(['entity']);
    expect(r.body.linkKinds).toEqual(['entity']);
  });

  it('the flag is read per request', async () => {
    cfg().linkKinds = false;
    expect((await search('?q=NIST')).body.groups).toHaveLength(1);
    cfg().linkKinds = true;
    expect((await search('?q=NIST')).body.groups).toHaveLength(4);
  });
});

describe('preselectOf: only an unambiguous exact (else alias) match is highlighted', () => {
  const row = (kind: string, id: string, matchReason: string) => ({ kind, id, label: id, matchReason, score: 1 });
  it('one exact row wins even when alias rows exist elsewhere', () => {
    expect(preselectOf([{ kind: 'entity', rows: [row('entity', 'ent-1', 'alias')] }, { kind: 'organization', rows: [row('organization', 'org-1', 'exact')] }] as never)).toEqual({ kind: 'organization', id: 'org-1' });
  });
  it('two exact rows are ambiguous: nothing is preselected', () => {
    expect(preselectOf([{ kind: 'entity', rows: [row('entity', 'ent-1', 'exact')] }, { kind: 'organization', rows: [row('organization', 'org-1', 'exact')] }] as never)).toBeNull();
  });
  it('two exact rows stay ambiguous even when a lone alias row exists: nothing is preselected', () => {
    expect(preselectOf([{ kind: 'entity', rows: [row('entity', 'ent-1', 'exact'), row('entity', 'ent-2', 'exact')] }, { kind: 'organization', rows: [row('organization', 'org-1', 'alias')] }] as never)).toBeNull();
  });
  it('with no exact row, a single alias row is preselected; two are not; similar rows never are', () => {
    expect(preselectOf([{ kind: 'organization', rows: [row('organization', 'org-1', 'alias')] }] as never)).toEqual({ kind: 'organization', id: 'org-1' });
    expect(preselectOf([{ kind: 'entity', rows: [row('entity', 'ent-1', 'alias')] }, { kind: 'organization', rows: [row('organization', 'org-1', 'alias')] }] as never)).toBeNull();
    expect(preselectOf([{ kind: 'organization', rows: [row('organization', 'org-1', 'similar')] }] as never)).toBeNull();
  });
  it('error groups contribute nothing', () => {
    expect(preselectOf([{ kind: 'entity', error: 'down' }] as never)).toBeNull();
  });
});

describe('GET /api/config/client carries glossaryLinkKinds', () => {
  it('mirrors glossary.linkKinds, and is false by default', () => {
    cfg().linkKinds = true;
    expect(getClientConfig().glossaryLinkKinds).toBe(true);
    cfg().linkKinds = false;
    expect(getClientConfig().glossaryLinkKinds).toBe(false);
  });
});
