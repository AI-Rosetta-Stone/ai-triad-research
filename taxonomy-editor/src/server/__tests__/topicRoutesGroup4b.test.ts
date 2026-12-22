// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 4b: GET /api/entity/:ref answers for the request topic, for every kind. The default topic reads through the process-wide readers as before; another topic reads ITS OWN
// files through ITS OWN backend (organizations and the entity registry cached PER topic), the answer is private, no-store, and data that exists only in the default pack is not found for it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  return {
    ...actual,
    readEntityRegistry: vi.fn(async () => { h.calls.push('registry'); return new Map([['ent-001', { id: 'ent-001', name: 'Default Entity', status: 'active' }]]); }),
    readTaxonomyFile: vi.fn(async () => { h.calls.push('taxonomy'); return { nodes: [{ id: 'acc-beliefs-001' }] }; }),
    readPolicyRegistry: vi.fn(async () => { h.calls.push('policy'); return { policies: [] }; }),
    loadDictionary: vi.fn(async () => { h.calls.push('dictionary'); return { standardized: [], colloquial: [], lintViolations: [] }; }),
  };
});
vi.mock('../organizations.js', async (orig) => {
  const actual = await orig<typeof import('../organizations.js')>();
  return { ...actual, getOrganizationById: vi.fn(async () => { h.calls.push('org'); return { id: 'org-default', name: 'Default Org' }; }) };
});
vi.mock('../storage/sourcesIndexReader.js', () => ({ loadSourcesIndex: vi.fn(async () => null) }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerEntityRoutes } from '../routes/entity.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
const water = nonAiTopicContext({ id: 'water-policy' });
type Fake = { readFile: (p: string, o?: unknown) => Promise<string | null>; readFileWithVersion: (p: string, o?: unknown) => Promise<{ content: string; version: string } | null>; reads: string[] };
function backend(files: (p: string) => string | null, fail = false): Fake {
  const reads: string[] = [];
  const get = (p: string): string | null => { reads.push(p); if (fail) throw new Error('backend down'); return files(p); };
  return { reads, readFile: async (p) => get(p), readFileWithVersion: async (p) => { const c = get(p); return c === null ? null : { content: c, version: 'own-v' }; } };
}
const pack = (tag: string) => (p: string): string | null => (
  /organization_edges\.json$/.test(p) ? JSON.stringify({ edges: [] })
  : /organizations\.json$/.test(p) ? JSON.stringify({ organizations: [{ id: `org-${tag}`, name: `${tag} org` }] })
  : /entities\.json$/.test(p) ? JSON.stringify({ entities: [{ id: 'ent-001', name: `${tag} entity`, status: 'active' }] })
  : /utilities\.json$/.test(p) ? JSON.stringify({ nodes: [{ id: 'utl-beliefs-001', label: `${tag} node` }] })
  : /(situations|cross-cutting)\.json$/.test(p) ? JSON.stringify({ nodes: [{ id: 'sit-001', label: `${tag} situation` }] }) : null);

function rig(request: () => Promise<TopicContext>, backends: Record<string, Fake>) {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: request, current: async () => { throw new Error('must not ask current()'); } },
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
  } as unknown as ServerCtx;
  registerEntityRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/entity/:ref')!;
  return (ref: string): Promise<{ status: number; body: Record<string, unknown>; headers: Record<string, string> }> => {
    const out = { status: 0, text: '', headers: {} as Record<string, string> };
    const res = {
      writableEnded: false, headersSent: false,
      setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; }, getHeader() { return undefined; },
      writeHead(s: number) { out.status = s; this.headersSent = true; },
      write() { return true; }, on() { return this; },
      end(b?: string | Buffer) { out.text = b === undefined ? '' : b.toString(); this.writableEnded = true; },
    } as unknown as ServerResponse;
    return route.handler({ url: `/api/entity/${ref}`, method: 'GET', headers: {} } as IncomingMessage, res, undefined).then(() => ({ status: out.status, body: JSON.parse(out.text || '{}'), headers: out.headers }));
  };
}
const unavailable = () => new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });

beforeEach(() => { h.calls.length = 0; });

describe('GET /api/entity/:ref answers for the request topic (t/2170 B2 group 4b)', () => {
  it('the default topic reads through the process-wide readers, as before, with no private header', async () => {
    const ask = rig(async () => BUILTIN_AI_CONTEXT, {});
    expect((await ask('org-default')).body).toMatchObject({ kind: 'organization' });
    expect((await ask('ent-001')).body).toMatchObject({ kind: 'entity' });
    expect((await ask('acc-beliefs-001')).body).toMatchObject({ kind: 'node' });
    const r = await ask('org-default');
    expect(r.headers['cache-control']).toBeUndefined();
    expect(h.calls).toEqual(['org', 'registry', 'taxonomy', 'org']);
  });
  it('another topic answers each kind from ITS OWN files, privately, and the process-wide readers are never asked', async () => {
    const b = { [energy.id]: backend(pack('energy')) };
    const ask = rig(async () => energy, b);
    const org = await ask('org-energy');
    expect(org.body).toMatchObject({ kind: 'organization', record: { name: 'energy org' } });
    expect(org.headers['cache-control']).toBe('private, no-store');
    expect((await ask('ent-001')).body).toMatchObject({ kind: 'entity', record: { name: 'energy entity' } });
    expect((await ask('utl-beliefs-001')).body).toMatchObject({ kind: 'node', record: { label: 'energy node' } });
    expect((await ask('sit-001')).body).toMatchObject({ kind: 'situation', record: { label: 'energy situation' } });
    expect(h.calls).toEqual([]);
  });
  it('data that exists only in the default pack is not found for another topic', async () => {
    const ask = rig(async () => energy, { [energy.id]: backend(() => null) });
    for (const ref of ['org-default', 'ent-001', 'utl-beliefs-001', 'sit-001']) expect((await ask(ref)).body, ref).toMatchObject({ kind: 'not_found' });
    expect(h.calls).toEqual([]);
  });
  it('two topics never share a cache entry: the organization of each is its own, and each file is read once per topic', async () => {
    const e = backend(pack('energy')); const w = backend(pack('water'));
    const backends = { [energy.id]: e, [water.id]: w };
    const askE = rig(async () => energy, backends); const askW = rig(async () => water, backends);
    expect((await askE('org-energy')).body).toMatchObject({ kind: 'organization' });
    expect((await askW('org-water')).body).toMatchObject({ kind: 'organization' });
    expect((await askE('org-water')).body).toMatchObject({ kind: 'not_found' });
    expect((await askE('org-energy')).body).toMatchObject({ kind: 'organization' });
    expect(e.reads.length).toBe(2); expect(w.reads.length).toBe(2); // organizations.json and organization_edges.json, once each per topic
    expect((await askE('ent-001')).body).toMatchObject({ record: { name: 'energy entity' } });
    expect((await askW('ent-001')).body).toMatchObject({ record: { name: 'water entity' } });
  });
  it('a failed read for another topic is the error status with a fixed message, never not_found, and no process-wide reader is asked', async () => {
    const ask = rig(async () => energy, { [energy.id]: backend(pack('energy'), true) });
    for (const ref of ['org-energy', 'ent-001', 'utl-beliefs-001', 'sit-001']) {
      const r = await ask(ref);
      expect(r.status, ref).toBeGreaterThanOrEqual(500);
      expect(r.body.error).toBe('The entity could not be resolved');
    }
    expect(h.calls).toEqual([]);
  });
  it('a topic that cannot be loaded answers 503 and reads nothing', async () => {
    expect((await rig(async () => { throw unavailable(); }, {})('org-x')).status).toBe(503);
    expect(h.calls).toEqual([]);
  });
});
