// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 3b: GET /api/source-evidence-index (cached PER topic) and GET /api/node-source-index/:nodeId answer for the request topic; the default topic reads through fileIO / its own
// cache as before, another topic through its own backend. A topic that cannot be loaded answers the resolver 503 (PA t/2170#60).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';
import { createTopicEvidenceIndexCache } from '../routes/topicEvidenceIndexCache.js';

const h = vi.hoisted(() => ({ fileIOCalls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  return { ...actual, getNodeSources: vi.fn(async () => { h.fileIOCalls.push('nodeSources'); return { sources: [], cards: {}, indexVersion: 7 }; }) };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerEdgesRoutes } from '../routes/edges.js';
import { registerSourcesRoutes } from '../routes/sources.js';
import { clearNodeSourcesCacheForTests } from '../storage/topicNodeSources.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
const water = nonAiTopicContext({ id: 'water-policy' });
type Fake = { readFile: (p: string, o?: unknown) => Promise<string | null>; readFileWithVersion: (p: string, o?: unknown) => Promise<{ content: string; version: string } | null>; reads: string[] };
function backend(body: (p: string) => string | null, fail = false): Fake {
  const reads: string[] = [];
  const get = (p: string): string | null => { reads.push(p); if (fail) throw new Error('backend down'); return body(p); };
  return { reads, readFile: async (p) => get(p), readFileWithVersion: async (p) => { const c = get(p); return c === null ? null : { content: c, version: 'own-v' }; } };
}

type Register = (r: ReturnType<typeof createRouter>, ctx: ServerCtx) => void;
function rigFor(register: Register, path: string, request: () => Promise<TopicContext>, backends: Record<string, Fake>) {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: request, current: async () => { throw new Error('must not ask current()'); } },
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
    ensureSessionBranch: async () => undefined,
    topicAllowsAnonymousReading: (id: string) => id !== 'closed-topic',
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

const evidenceBody = (tag: string) => (p: string): string | null => (/source_evidence_index/.test(p) ? JSON.stringify({ from: tag }) : null);

beforeEach(() => { h.fileIOCalls.length = 0; clearNodeSourcesCacheForTests(); });

describe('GET /api/source-evidence-index answers for the request topic, cached per topic (t/2170 B2 group 3b)', () => {
  it('two topics never share a cache entry: each gets its own file, and each file is read once', async () => {
    const a = backend(evidenceBody('energy')); const b = backend(evidenceBody('water'));
    const backends = { [energy.id]: a, [water.id]: b };
    const askEnergy = rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => energy, backends);
    const askWater = rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => water, backends);
    expect(JSON.parse((await askEnergy('/api/source-evidence-index')).text)).toEqual({ from: 'energy' });
    expect(JSON.parse((await askWater('/api/source-evidence-index')).text)).toEqual({ from: 'water' });
    expect(JSON.parse((await askEnergy('/api/source-evidence-index')).text)).toEqual({ from: 'energy' });
    expect(a.reads).toHaveLength(1);
    expect(b.reads).toHaveLength(1);
  });
  it('concurrent first requests share ONE read, the read is pinned to the base ref, and a closed topic is private, no-store (PA t/2170#63)', async () => {
    const seen: unknown[] = [];
    const own = backend(evidenceBody('energy'));
    const slow = { ...own, readFileWithVersion: async (p: string, o?: unknown) => { seen.push(o); await new Promise((r) => setTimeout(r, 20)); return own.readFileWithVersion(p, o); } };
    const ask = rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => energy, { [energy.id]: slow });
    const [x, y] = await Promise.all([ask('/api/source-evidence-index'), ask('/api/source-evidence-index')]);
    expect(JSON.parse(x.text)).toEqual({ from: 'energy' }); expect(JSON.parse(y.text)).toEqual({ from: 'energy' });
    expect(own.reads).toHaveLength(1);
    expect(seen).toEqual([{ ref: 'main' }]);
    const closed = nonAiTopicContext({ id: 'closed-topic' });
    const c = await rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => closed, { [closed.id]: backend(evidenceBody('closed')) })('/api/source-evidence-index');
    expect(c.headers['cache-control']).toBe('private, no-store');
    expect(x.headers['cache-control']).toBeUndefined();
  });
  it('a failed read for another topic is a fixed-message error and is not cached', async () => {
    const bad = backend(evidenceBody('energy'), true);
    const r = await rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => energy, { [energy.id]: bad })('/api/source-evidence-index');
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(r.text).toContain('The source evidence index could not be read');
    expect(r.text).not.toContain('backend down');
    await rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => energy, { [energy.id]: bad })('/api/source-evidence-index');
    expect(bad.reads.length).toBe(2);
  });
  it('a topic that cannot be loaded answers 503', async () => {
    const err = new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });
    expect((await rigFor(registerSourcesRoutes, '/api/source-evidence-index', async () => { throw err; }, {})('/api/source-evidence-index')).status).toBe(503);
  });
});

describe('the per-topic evidence cache (t/2170 B2 group 3b)', () => {
  it('a read that fails is dropped from the cache at once (the next request reads again)', async () => {
    const cache = createTopicEvidenceIndexCache();
    await expect(cache.get('a', async () => { throw new Error('x'); })).rejects.toThrow();
    expect(await cache.get('a', async () => 'ok')).toBe('ok');
  });
  it('serves within the ttl, reads again after it, never caches a throw, and keeps at most maxTopics entries', async () => {
    let t = 0; const cache = createTopicEvidenceIndexCache({ ttlMs: 100, maxTopics: 2, now: () => t });
    const reads: string[] = [];
    const read = (v: string) => async () => { reads.push(v); return v; };
    expect(await cache.get('a', read('a1'))).toBe('a1'); expect(await cache.get('a', read('a2'))).toBe('a1');
    t = 101; expect(await cache.get('a', read('a3'))).toBe('a3');
    await expect(cache.get('b', async () => { throw new Error('x'); })).rejects.toThrow();
    expect(await cache.get('b', read('b1'))).toBe('b1');
    await cache.get('c', read('c1')); // evicts the oldest (a)
    expect(await cache.get('a', read('a4'))).toBe('a4');
    expect(reads).toEqual(['a1', 'a3', 'b1', 'c1', 'a4']);
  });
});

describe('GET /api/node-source-index/:nodeId answers for the request topic (t/2170 B2 group 3b)', () => {
  it('the default topic reads through fileIO, as before', async () => {
    const r = await rigFor(registerEdgesRoutes, '/api/node-source-index/:nodeId', async () => BUILTIN_AI_CONTEXT, {})('/api/node-source-index/acc-beliefs-001');
    expect(r.status).toBe(200); expect(h.fileIOCalls).toEqual(['nodeSources']);
  });
  it('another topic answers from its own files through its own backend; fileIO is never asked', async () => {
    const own = backend((p) => (/source_index\.json/.test(p) ? JSON.stringify({ nodes: { 'utl-beliefs-001': [{ source_id: 'doc-1', link_source: 'key_point', quote: 'q' }] } }) : null));
    const r = await rigFor(registerEdgesRoutes, '/api/node-source-index/:nodeId', async () => energy, { [energy.id]: own })('/api/node-source-index/utl-beliefs-001');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text).sources[0].docId).toBe('doc-1');
    expect(h.fileIOCalls).toEqual([]);
  });
  it('a failed read for another topic is a fixed-message error, and fileIO is never asked', async () => {
    const r = await rigFor(registerEdgesRoutes, '/api/node-source-index/:nodeId', async () => energy, { [energy.id]: backend(() => null, true) })('/api/node-source-index/utl-beliefs-001');
    expect(r.status).toBeGreaterThanOrEqual(500);
    expect(r.text).toContain('The node sources could not be read');
    expect(r.text).not.toContain('backend down');
    expect(h.fileIOCalls).toEqual([]);
  });
  it('a topic that cannot be loaded answers 503', async () => {
    const err = new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });
    expect((await rigFor(registerEdgesRoutes, '/api/node-source-index/:nodeId', async () => { throw err; }, {})('/api/node-source-index/x')).status).toBe(503);
    expect(h.fileIOCalls).toEqual([]);
  });
});
