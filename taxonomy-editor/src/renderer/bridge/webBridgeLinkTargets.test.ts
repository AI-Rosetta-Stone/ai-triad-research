// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1623 (t/1616 E): the web bridge's link-target search and registry-add guards. Search is GET /api/link-targets/search with the term and
// each alias in the query (the route's limits applied first); registry-add is refused on web BEFORE any request; a save answer's
// created/refused and a load answer's cards pass through untouched.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

const cfg = vi.hoisted(() => ({ flag: undefined as boolean | undefined }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));
vi.mock('../lib/clientConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/clientConfig')>();
  return { ...actual, getClientConfig: () => ({ ...actual.getClientConfig(), glossaryLinkKinds: cfg.flag }) };
});

import { api } from './web-bridge';
import type { DebateGlossary, RegistryAddRequest } from './debateGlossaryTypes';

function stubFetch(payload: unknown = {}, status = 200) {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const urls = (m: ReturnType<typeof vi.fn>) => m.mock.calls.map(c => String(c[0])).filter(u => u.includes('/api/'));
const glossary: DebateGlossary = { schema_version: 1, debate_id: 'd1', entries: [] };
const orgAdd = (entryId: string): RegistryAddRequest => ({ entryId, kind: 'organization', fields: { type: 'standards_body' } });

beforeEach(() => { cfg.flag = undefined; });
afterEach(() => vi.unstubAllGlobals());

describe('searchLinkTargets (web)', () => {
  it('GETs the route with the term and one alias parameter each, URL-encoded', async () => {
    const m = stubFetch({ groups: [], preselect: null, linkKinds: ['entity'] });
    await api.searchLinkTargets({ term: 'National Institute of Standards & Technology', aliases: ['NIST', 'N.I.S.T'] });
    expect(urls(m)).toHaveLength(1);
    expect(urls(m)[0]).toMatch(/\/api\/link-targets\/search\?q=National%20Institute%20of%20Standards%20%26%20Technology&alias=NIST&alias=N\.I\.S\.T$/);
  });

  it('applies the route limits first: trims, drops blanks, duplicates of the term or of each other, over-long aliases, and keeps at most 10', async () => {
    const m = stubFetch({ groups: [] });
    const aliases = ['  ', 'nist', 'NIST', 'Nist ', 'x'.repeat(81), ...Array.from({ length: 14 }, (_, i) => `a${i}`)];
    await api.searchLinkTargets({ term: ' NIST ', aliases, limit: 3.7 });
    const u = urls(m)[0];
    expect(u).toMatch(/q=NIST&/);
    expect((u.match(/alias=/g) ?? []).length).toBe(10);
    expect(u).not.toMatch(/alias=nist/i); // the same as the term
    expect(u).not.toContain('x'.repeat(81));
    expect(u).toMatch(/limit=3$/);
  });

  it('refuses an empty or over-long term before any request, with a stable code', async () => {
    const m = stubFetch({ groups: [] });
    await expect(api.searchLinkTargets({ term: '   ' })).rejects.toHaveProperty('code', 'link_search_term_invalid');
    await expect(api.searchLinkTargets({ term: 'y'.repeat(201) })).rejects.toHaveProperty('code', 'link_search_term_invalid');
    expect(urls(m)).toHaveLength(0);
  });

  it('hands back the answer untouched: per-group errors, preselect, linkKinds and the optional row fields', async () => {
    const answer = {
      groups: [
        { kind: 'organization', rows: [{ kind: 'organization', id: 'org-014', label: 'NIST', matchReason: 'exact', score: 1, description: 'US standards body' }] },
        { kind: 'vocabulary', error: 'dictionary unavailable' },
      ],
      preselect: { kind: 'organization', id: 'org-014' }, linkKinds: ['entity', 'organization'],
    };
    stubFetch(answer);
    expect(await api.searchLinkTargets({ term: 'NIST' })).toEqual(answer);
  });

  it('passes a 403 (non-admin) through as the bridge error with its status', async () => {
    stubFetch({ error: 'forbidden' }, 403);
    await expect(api.searchLinkTargets({ term: 'NIST' })).rejects.toHaveProperty('httpStatus', 403);
  });
});

describe('saveDebateGlossary registry-add guards (web)', () => {
  it('refuses a registry-add before any request: nothing is sent, the text term is not saved instead', async () => {
    const m = stubFetch({ version: '2' });
    await expect(api.saveDebateGlossary('d1', glossary, '1', { registryAdd: [orgAdd('g-a')] })).rejects.toHaveProperty('code', 'registry_add_unsupported');
    expect(urls(m)).toHaveLength(0);
  });

  it('refuses two registry-adds in one save with its own code, before any request', async () => {
    const m = stubFetch({ version: '2' });
    await expect(api.saveDebateGlossary('d1', glossary, '1', { registryAdd: [orgAdd('g-a'), orgAdd('g-b')] })).rejects.toHaveProperty('code', 'registry_add_limit');
    expect(urls(m)).toHaveLength(0);
  });

  it('an empty registryAdd list saves normally', async () => {
    const m = stubFetch({ version: '2' });
    expect(await api.saveDebateGlossary('d1', glossary, '1', { registryAdd: [] })).toEqual({ version: '2' });
    expect(urls(m)).toHaveLength(1);
  });

  it('a save answer keeps created and refused as sent', async () => {
    const created = [{ entryId: 'g-a', link: { kind: 'organization', id: 'org-099' }, status: 'approved' }];
    const refused = [{ entryId: 'g-b', kind: 'entity', reason: 'duplicate', message: 'exists', existing: { kind: 'entity', id: 'ent-1', label: 'X' } }];
    stubFetch({ version: '3', created, refused });
    expect(await api.saveDebateGlossary('d1', glossary, '2')).toEqual({ version: '3', created, refused });
  });
});

describe('loads carry cards, and capabilities (web)', () => {
  const cards = { 'g-a': { kind: 'organization', id: 'org-014', label: 'NIST', summary: 's', found: true } };
  it('an own-debate load and a community load both keep cards; an answer without cards has none', async () => {
    stubFetch({ glossary, version: 'v1', cards });
    expect((await api.loadDebateGlossary('d1')).cards).toEqual(cards);
    stubFetch({ found: true, debate_id: 'd1', version: 4, generated: [], admin: [], cards });
    expect((await api.loadDebateGlossary('d1', { community: true })).cards).toEqual(cards);
    stubFetch({ glossary, version: 'v1' });
    expect('cards' in (await api.loadDebateGlossary('d1'))).toBe(false);
  });

  it('capabilities: no registry-add on web (with the reason); non-entity links follow the client-config flag', async () => {
    expect(await api.getGlossaryLinkCapabilities()).toMatchObject({ nonEntityLinks: false, registryAdd: false, registryAddReason: expect.stringContaining('desktop app') });
    cfg.flag = true;
    expect((await api.getGlossaryLinkCapabilities()).nonEntityLinks).toBe(true);
  });
});
