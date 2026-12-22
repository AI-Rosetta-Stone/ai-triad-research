// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 4: GET /api/edges, /api/edges/:index, /api/organizations/by-topic/:topicRef and /api/organizations/:id/edges answer for the request topic. The default topic reads through
// fileIO / organizations.ts as before; another topic reads ITS OWN files through ITS OWN backend, its organizations indexes are cached PER topic, and a failed read for it never reaches
// fileIO, never sets the process-wide organizations status and never touches the default topic's edges write baseline.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  return { ...actual, readEdgesFileWithVersion: vi.fn(async () => { h.calls.push('edges'); return { data: { edges: [{ id: 'default-edge' }] }, version: 'dv' }; }) };
});
vi.mock('../organizations.js', async (orig) => {
  const actual = await orig<typeof import('../organizations.js')>();
  return {
    ...actual,
    organizationsByTopic: vi.fn(async () => { h.calls.push('orgByTopic'); return [{ id: 'org-default' }]; }),
    organizationEdges: vi.fn(async () => { h.calls.push('orgEdges'); return [{ source: 'org-default', target: 'x' }]; }),
  };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerEdgesRoutes } from '../routes/edges.js';
import { registerOrganizationsRoutes } from '../routes/organizations.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
const water = nonAiTopicContext({ id: 'water-policy' });
type Fake = { readFile: (p: string, o?: unknown) => Promise<string | null>; readFileWithVersion: (p: string, o?: unknown) => Promise<{ content: string; version: string } | null>; reads: string[] };
function backend(files: (p: string) => string | null, fail = false): Fake {
  const reads: string[] = [];
  const get = (p: string): string | null => { reads.push(p); if (fail) throw new Error('backend down'); return files(p); };
  return { reads, readFile: async (p) => get(p), readFileWithVersion: async (p) => { const c = get(p); return c === null ? null : { content: c, version: 'own-v' }; } };
}
const files = (tag: string) => (p: string): string | null => (
  /organization_edges\.json$/.test(p) ? JSON.stringify({ edges: [{ source: `org-${tag}`, target: 'org-b', type: 'ALLIED_WITH' }] })
  : /organizations\.json$/.test(p) ? JSON.stringify({ organizations: [{ id: `org-${tag}`, topic_engagement: [{ topic_ref: 'sit-1' }] }] })
  : /\/edges\.json$/.test(p) ? JSON.stringify({ edges: [{ id: `${tag}-edge` }] }) : null);

type Register = (r: ReturnType<typeof createRouter>, ctx: ServerCtx) => void;
function rigFor(register: Register, path: string, request: () => Promise<TopicContext>, backends: Record<string, Fake>) {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: request, current: async () => { throw new Error('must not ask current()'); } },
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
    ensureSessionBranch: async () => undefined,
  } as unknown as ServerCtx;
  register(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === path)!;
  return (url: string): Promise<{ status: number; text: string; headers: Record<string, string> }> => {
    const out = { status: 0, text: '', headers: {} as Record<string, string> };
    const res = {
      writableEnded: false, headersSent: false,
      setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; }, getHeader() { return undefined; },
      writeHead(s: number) { out.status = s; this.headersSent = true; },
      write() { return true; }, on() { return this; },
      end(b?: string | Buffer) { out.text = b === undefined ? '' : b.toString(); this.writableEnded = true; },
    } as unknown as ServerResponse;
    return route.handler({ url, method: 'GET', headers: {} } as IncomingMessage, res, undefined).then(() => out);
  };
}
const unavailable = () => new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });

beforeEach(() => { h.calls.length = 0; });

describe('edges answer for the request topic (t/2170 B2 group 4)', () => {
  it('the default topic reads through fileIO, as before', async () => {
    const r = await rigFor(registerEdgesRoutes, '/api/edges', async () => BUILTIN_AI_CONTEXT, {})('/api/edges');
    expect(r.status).toBe(200); expect(h.calls).toEqual(['edges']);
    expect((await rigFor(registerEdgesRoutes, '/api/edges/:index', async () => BUILTIN_AI_CONTEXT, {})('/api/edges/0')).text).toContain('default-edge');
  });
  it('another topic answers its OWN edges from its own backend, privately, and fileIO is never asked', async () => {
    const b = { [energy.id]: backend(files('energy')) };
    const all = await rigFor(registerEdgesRoutes, '/api/edges', async () => energy, b)('/api/edges?include=rationale');
    expect(JSON.parse(all.text).edges[0].id).toBe('energy-edge');
    expect(all.headers['etag']).toBe('"own-v"'); expect(all.headers['cache-control']).toBe('private, no-store');
    expect(JSON.parse((await rigFor(registerEdgesRoutes, '/api/edges/:index', async () => energy, b)('/api/edges/0')).text).id).toBe('energy-edge');
    expect(h.calls).toEqual([]);
  });
  it('data that exists only in the default pack is absent for another topic (null, private no-store, and a 404 for an index)', async () => {
    const b = { [energy.id]: backend(() => null) };
    const absent = await rigFor(registerEdgesRoutes, '/api/edges', async () => energy, b)('/api/edges');
    expect(absent.headers['cache-control']).toBe('private, no-store');
    expect(JSON.parse((await rigFor(registerEdgesRoutes, '/api/edges', async () => energy, b)('/api/edges')).text)).toBeNull();
    expect((await rigFor(registerEdgesRoutes, '/api/edges/:index', async () => energy, b)('/api/edges/0')).status).toBe(404);
    expect(h.calls).toEqual([]);
  });
  it('a read of another topic leaves the default topic edges write baseline alone: the default index lookup still reads fileIO once', async () => {
    const ask = rigFor(registerEdgesRoutes, '/api/edges/:index', async () => BUILTIN_AI_CONTEXT, {});
    await ask('/api/edges/0'); await ask('/api/edges/0');
    expect(h.calls).toEqual(['edges']);
  });
  it('a failed read for another topic is the error status with a fixed message, never "no file" (t/2738), reaches no fileIO and leaks nothing', async () => {
    const b = { [energy.id]: backend(files('energy'), true) };
    for (const [p, u] of [['/api/edges', '/api/edges'], ['/api/edges/:index', '/api/edges/0']] as const) {
      const r = await rigFor(registerEdgesRoutes, p, async () => energy, b)(u);
      expect(r.status).toBeGreaterThanOrEqual(500); expect(r.text).toContain('The edges could not be read'); expect(r.text).not.toContain('backend down');
    }
    expect(h.calls).toEqual([]);
  });
  it('an edges file that does not parse for another topic is a 500, not an empty answer (t/2738)', async () => {
    const b = { [energy.id]: backend(() => '{ not json') };
    const r = await rigFor(registerEdgesRoutes, '/api/edges', async () => energy, b)('/api/edges');
    expect(r.status).toBeGreaterThanOrEqual(500); expect(r.text).toContain('The edges could not be read');
  });
  it.each([['/api/edges', '/api/edges'], ['/api/edges/:index', '/api/edges/0']])('%s: a topic that cannot be loaded answers 503', async (p, u) => {
    expect((await rigFor(registerEdgesRoutes, p, async () => { throw unavailable(); }, {})(u)).status).toBe(503);
    expect(h.calls).toEqual([]);
  });
});

describe('organizations by-topic and edges answer for the request topic (t/2170 B2 group 4)', () => {
  const BYTOPIC = '/api/organizations/by-topic/:topicRef';
  const EDGES = '/api/organizations/:id/edges';
  it('the default topic reads through organizations.ts, as before', async () => {
    expect(JSON.parse((await rigFor(registerOrganizationsRoutes, BYTOPIC, async () => BUILTIN_AI_CONTEXT, {})('/api/organizations/by-topic/sit-1')).text)).toEqual([{ id: 'org-default' }]);
    expect(JSON.parse((await rigFor(registerOrganizationsRoutes, EDGES, async () => BUILTIN_AI_CONTEXT, {})('/api/organizations/org-default/edges')).text)).toHaveLength(1);
    expect(h.calls).toEqual(['orgByTopic', 'orgEdges']);
  });
  it('another topic answers from ITS OWN organizations and edge files, not the default index; each file is read once', async () => {
    const e = backend(files('energy')); const w = backend(files('water'));
    const backends = { [energy.id]: e, [water.id]: w };
    const askE = rigFor(registerOrganizationsRoutes, BYTOPIC, async () => energy, backends);
    const askW = rigFor(registerOrganizationsRoutes, BYTOPIC, async () => water, backends);
    expect(JSON.parse((await askE('/api/organizations/by-topic/sit-1')).text)[0].id).toBe('org-energy');
    expect(JSON.parse((await askW('/api/organizations/by-topic/sit-1')).text)[0].id).toBe('org-water');
    expect(JSON.parse((await askE('/api/organizations/by-topic/sit-1')).text)[0].id).toBe('org-energy');
    expect(e.reads.length).toBe(2); expect(w.reads.length).toBe(2); // organizations.json and organization_edges.json, once each per topic: the third energy call came from the per-topic cache
    const edges = await rigFor(registerOrganizationsRoutes, EDGES, async () => energy, backends)('/api/organizations/org-energy/edges');
    expect(JSON.parse(edges.text)).toHaveLength(1);
    expect(h.calls).toEqual([]);
  });
  it('the answers for another topic are private, no-store, and the default topic answers carry no such header (SO p/252#357, Security p/93#633)', async () => {
    const b = { [energy.id]: backend(files('energy')) };
    for (const [p, u] of [[BYTOPIC, '/api/organizations/by-topic/sit-1'], [EDGES, '/api/organizations/org-energy/edges']] as const) {
      expect((await rigFor(registerOrganizationsRoutes, p, async () => energy, b)(u)).headers['cache-control']).toBe('private, no-store');
      expect((await rigFor(registerOrganizationsRoutes, p, async () => BUILTIN_AI_CONTEXT, {})(u)).headers['cache-control']).toBeUndefined();
    }
  });
  it('data that exists only in the default pack is absent for another topic (an empty list)', async () => {
    const b = { [energy.id]: backend(() => null) };
    expect(JSON.parse((await rigFor(registerOrganizationsRoutes, BYTOPIC, async () => energy, b)('/api/organizations/by-topic/sit-1')).text)).toEqual([]);
    expect(JSON.parse((await rigFor(registerOrganizationsRoutes, EDGES, async () => energy, b)('/api/organizations/org-default/edges')).text)).toEqual([]);
    expect(h.calls).toEqual([]);
  });
  it('a failed read for another topic is a fixed-message error, is not cached, and fileIO is never asked', async () => {
    const bad = backend(files('energy'), true);
    for (const [p, u, what] of [[BYTOPIC, '/api/organizations/by-topic/sit-1', 'The organizations could not be read'], [EDGES, '/api/organizations/org-energy/edges', 'The organization edges could not be read']] as const) {
      const r = await rigFor(registerOrganizationsRoutes, p, async () => energy, { [energy.id]: bad })(u);
      expect(r.status).toBeGreaterThanOrEqual(500); expect(r.text).toContain(what); expect(r.text).not.toContain('backend down');
    }
    expect(h.calls).toEqual([]);
  });
  it.each([[BYTOPIC, '/api/organizations/by-topic/sit-1'], [EDGES, '/api/organizations/org-x/edges']])('%s: a topic that cannot be loaded answers 503', async (p, u) => {
    expect((await rigFor(registerOrganizationsRoutes, p, async () => { throw unavailable(); }, {})(u)).status).toBe(503);
    expect(h.calls).toEqual([]);
  });
});
