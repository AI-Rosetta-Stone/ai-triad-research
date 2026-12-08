// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1531 (HLD 3.6): the web bridge's glossary methods call the routes the HLD names, with the verbs and bodies the desktop shape implies:
// own debates GET/PUT /api/debates/:id/glossary (PUT carries baseVersion), community debates read the public route, the draft is a POST
// that keeps debateId in the path and out of the body, and entity search is GET /api/entities/similar?q=.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';
import type { DebateGlossary } from './debateGlossaryTypes';

function stubFetch(payload: unknown = {}) {
  const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  const calls = () => fetchMock.mock.calls.filter(c => /\/api\/(debates|community|entities)\//.test(String(c[0])))
    .map(c => ({ url: String(c[0]), method: ((c[1] as RequestInit | undefined)?.method ?? 'GET'), body: (c[1] as RequestInit | undefined)?.body as string | undefined }));
  return calls;
}

const glossary: DebateGlossary = { schema_version: 1, debate_id: 'd/1', entries: [] };

afterEach(() => vi.unstubAllGlobals());

describe('web-bridge glossary methods (t/1531)', () => {
  it('loadDebateGlossary reads the own-debate route, URL-encoding the id', async () => {
    const calls = stubFetch({ glossary, version: 'v1' });
    expect(await api.loadDebateGlossary('d/1')).toEqual({ glossary, version: 'v1' });
    expect(calls()).toHaveLength(1);
    expect(calls()[0]).toMatchObject({ method: 'GET' });
    expect(calls()[0].url).toMatch(/\/api\/debates\/d%2F1\/glossary$/);
  });

  it('loadDebateGlossary turns a null answer (no admin file yet) into an empty glossary with an empty version', async () => {
    stubFetch({ glossary: null, version: null });
    expect(await api.loadDebateGlossary('d9')).toEqual({ glossary: { schema_version: 1, debate_id: 'd9', entries: [] }, version: '' });
  });

  it('saveDebateGlossary sends a null baseVersion when there is no file yet', async () => {
    const calls = stubFetch({ version: 'v1' });
    await api.saveDebateGlossary('d1', glossary, '');
    expect(JSON.parse(calls()[0].body!).baseVersion).toBeNull();
  });

  // The body is the community route's own shape (routes/community.ts); the real loadCommunityGlossary output is pinned in
  // server/__tests__/communityGlossaryBridgeContract.test.ts. This one checks the web bridge routes it through the mapping.
  it('loadDebateGlossary with community:true reads the public community route and maps its own shape', async () => {
    const calls = stubFetch({ found: true, debate_id: 'c1', version: 4, generated: [{ id: 'g-a', term: 'a' }], admin: [{ id: 'g-sup', suppressed: true }] });
    const out = await api.loadDebateGlossary('c1', { community: true });
    expect(calls()[0].url).toMatch(/\/api\/community\/debates\/c1\/glossary$/);
    expect(out).toEqual({ glossary: { schema_version: 1, debate_id: 'c1', entries: [{ id: 'g-sup', suppressed: true }] }, version: '4', generated: [{ id: 'g-a', term: 'a' }] });
  });

  it('loadDebateGlossary with community:true treats found:false (HTTP 200) as an empty glossary', async () => {
    stubFetch({ found: false });
    expect(await api.loadDebateGlossary('gone', { community: true })).toEqual({ glossary: { schema_version: 1, debate_id: 'gone', entries: [] }, version: '' });
  });

  it('saveDebateGlossary PUTs the glossary with baseVersion and returns the new version', async () => {
    const calls = stubFetch({ version: 'v2' });
    expect(await api.saveDebateGlossary('d1', glossary, 'v1')).toEqual({ version: 'v2' });
    expect(calls()[0]).toMatchObject({ method: 'PUT' });
    expect(calls()[0].url).toMatch(/\/api\/debates\/d1\/glossary$/);
    expect(JSON.parse(calls()[0].body!)).toEqual({ baseVersion: 'v1', entries: [] }); // the route's body shape, not the whole glossary
  });

  it('saveDebateGlossary with community:true PUTs the admin entries to the community route (t/1563)', async () => {
    const calls = stubFetch({ ok: true, version: '5', glossary });
    const entries = [{ id: 'g-sup', term: 'ladder', suppressed: true, aliases: [], kind: 'text', definition: 'd', origin: 'admin', source_turns: [], updated_at: 'x' }];
    expect(await api.saveDebateGlossary('c1', { ...glossary, entries } as never, '4', { community: true })).toEqual({ version: '5' });
    expect(calls()[0]).toMatchObject({ method: 'PUT' });
    expect(calls()[0].url).toMatch(/\/api\/community\/debates\/c1\/glossary$/);
    expect(JSON.parse(calls()[0].body!)).toEqual({ baseVersion: '4', entries }); // the loaded admin entries, a suppression as a full entry
  });

  it('saveDebateGlossary encodes the debate id in both routes (t/1504)', async () => {
    const calls = stubFetch({ version: '1' });
    await api.saveDebateGlossary('a/b c', glossary, '1', { community: true });
    await api.saveDebateGlossary('a/b c', glossary, '1', { community: false });
    expect(calls()[0].url).toMatch(/\/api\/community\/debates\/a%2Fb%20c\/glossary$/);
    expect(calls()[1].url).toMatch(/\/api\/debates\/a%2Fb%20c\/glossary$/);
  });

  it('saveDebateGlossary without the community option still uses the own-debate route, and sends null when nothing was loaded', async () => {
    const calls = stubFetch({ version: '1' });
    await api.saveDebateGlossary('d1', glossary, '', { community: false });
    expect(calls()[0].url).toMatch(/\/api\/debates\/d1\/glossary$/);
    expect(JSON.parse(calls()[0].body!).baseVersion).toBeNull();
  });

  it('a community answer for an admin reader (unmerged generated, the admin file as stored) maps through unchanged (Community p/239#9)', async () => {
    stubFetch({ found: true, debate_id: 'c1', version: 2, generated: [{ id: 'g-a', term: 'a' }], admin: [{ id: 'g-sup', term: 'ladder', suppressed: true, approved_by: 'admin-id' }] });
    const out = await api.loadDebateGlossary('c1', { community: true });
    expect(out.glossary.entries).toEqual([{ id: 'g-sup', term: 'ladder', suppressed: true, approved_by: 'admin-id' }]);
    expect(out.generated).toEqual([{ id: 'g-a', term: 'a' }]);
    expect(out.version).toBe('2');
  });

  it('draftGlossaryTerm POSTs to the draft route with the debate id in the path, not the body', async () => {
    const calls = stubFetch({ definition: 'd', source_turns: [3], model: 'm', prompt_version: 'p' });
    await api.draftGlossaryTerm({ debateId: 'd1', term: 'the merged design', turns: [3] });
    expect(calls()[0]).toMatchObject({ method: 'POST' });
    expect(calls()[0].url).toMatch(/\/api\/debates\/d1\/glossary\/draft$/);
    expect(JSON.parse(calls()[0].body!)).toEqual({ term: 'the merged design', turns: [3] });
  });

  it('findSimilarEntities GETs /api/entities/similar with the term URL-encoded', async () => {
    const calls = stubFetch({ candidates: [], preselect: false });
    expect(await api.findSimilarEntities('California Privacy & Protection')).toEqual({ candidates: [], preselect: false });
    expect(calls()[0].url).toMatch(/\/api\/entities\/similar\?q=California%20Privacy%20%26%20Protection$/);
  });
});
