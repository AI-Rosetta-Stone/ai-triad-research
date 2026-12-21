// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 2: GET /api/conflicts, /api/conflicts/clusters, /api/cruxes and /api/policy-registry answer for the request topic. The default topic reads through fileIO as
// before (the shared conflicts cache serves it only); another topic reads ITS OWN files through ITS OWN backend, and a failed read for it never reaches fileIO.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ fileIOCalls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  const note = <T>(name: string, value: T) => vi.fn(async () => { h.fileIOCalls.push(name); return value; });
  return {
    ...actual,
    readAllConflictFilesWithVersion: note('conflicts', { conflicts: [{ id: 'default-conflict' }], version: 'dv' }),
    readConflictClustersWithVersion: note('clusters', { data: { from: 'default' }, version: 'dv' }),
    readAggregatedCruxesWithVersion: note('cruxes', { data: { from: 'default' }, version: 'dv' }),
    readPolicyRegistry: note('policy', { from: 'default' }),
  };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerConflictsRoutes, invalidateConflictsCache } from '../routes/conflicts.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
type Fake = { readFile: (p: string, o?: unknown) => Promise<string | null>; readFileWithVersion: (p: string, o?: unknown) => Promise<{ content: string; version: string } | null>; reads: string[] };
function backend(body: (p: string) => string | null, fail = false): Fake {
  const reads: string[] = [];
  const get = (p: string): string | null => { reads.push(p); if (fail) throw new Error('backend down'); return body(p); };
  return { reads, readFile: async (p) => get(p), readFileWithVersion: async (p) => { const c = get(p); return c === null ? null : { content: c, version: 'own-v' }; } };
}
const ownBody = (p: string): string | null => (/conflict-clusters/.test(p) ? JSON.stringify({ from: 'energy' }) : /conflicts/.test(p) ? JSON.stringify({ conflicts: [{ id: 'energy-conflict' }] }) : /cruxes/.test(p) ? JSON.stringify({ from: 'energy-cruxes' }) : null);

function ask(topic: TopicContext, backends: Record<string, Fake>, path: string): Promise<{ status: number; text: string; headers: Record<string, string> }> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: async () => topic, current: async () => { throw new Error('must not ask current()'); } },
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
    ensureSessionBranch: async () => undefined,
  } as unknown as ServerCtx;
  registerConflictsRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === path)!;
  const out = { status: 0, text: '', headers: {} as Record<string, string> };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; }, getHeader(k: string) { return out.headers[k.toLowerCase()]; },
    writeHead(s: number, hd?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(hd ?? {})) out.headers[k.toLowerCase()] = String(v); },
    write() { return true; }, on() { return this; },
    end(b?: string | Buffer) { out.text = b === undefined ? '' : b.toString(); this.writableEnded = true; },
  } as unknown as ServerResponse;
  return route.handler({ url: path, method: 'GET', headers: {} } as IncomingMessage, res, undefined).then(() => out);
}

beforeEach(() => { h.fileIOCalls.length = 0; invalidateConflictsCache(); });

describe('conflicts, clusters, cruxes and policy-registry answer for the request topic (t/2170 B2 group 2)', () => {
  it('the default topic reads through fileIO, as before, and the shared cache serves only it', async () => {
    const a = await ask(BUILTIN_AI_CONTEXT, {}, '/api/conflicts');
    expect(JSON.parse(a.text)).toEqual([{ id: 'default-conflict' }]);
    await ask(BUILTIN_AI_CONTEXT, {}, '/api/conflicts');
    expect(h.fileIOCalls).toEqual(['conflicts']);
    for (const p of ['/api/conflicts/clusters', '/api/cruxes', '/api/policy-registry']) expect(JSON.parse((await ask(BUILTIN_AI_CONTEXT, {}, p)).text)).toEqual({ from: 'default' });
  });

  it('another topic answers its OWN data from its own backend, never the default cache, and fileIO is not asked', async () => {
    await ask(BUILTIN_AI_CONTEXT, {}, '/api/conflicts'); // warm the shared cache with the default topic data
    h.fileIOCalls.length = 0;
    const own = backend(ownBody);
    const b = { [energy.id]: own };
    expect(JSON.parse((await ask(energy, b, '/api/conflicts')).text)).toEqual([{ id: 'energy-conflict' }]);
    expect(JSON.parse((await ask(energy, b, '/api/conflicts/clusters')).text)).toEqual({ from: 'energy' });
    expect(JSON.parse((await ask(energy, b, '/api/cruxes')).text)).toEqual({ from: 'energy-cruxes' });
    expect((await ask(energy, b, '/api/conflicts')).headers['etag']).toBe('"own-v"');
    expect((await ask(energy, b, '/api/conflicts/clusters')).headers['etag']).toBe('"own-v"');
    expect((await ask(energy, b, '/api/cruxes')).headers['etag']).toBe('"own-v"');
    expect(h.fileIOCalls).toEqual([]);
  });

  it('data that exists only in the default pack is absent for another topic (an empty list, null)', async () => {
    const b = { [energy.id]: backend(() => null) };
    expect(JSON.parse((await ask(energy, b, '/api/conflicts')).text)).toEqual([]);
    expect(JSON.parse((await ask(energy, b, '/api/conflicts/clusters')).text)).toBeNull();
    expect(JSON.parse((await ask(energy, b, '/api/cruxes')).text)).toBeNull();
    expect(h.fileIOCalls).toEqual([]);
  });

  it('the policy registry of another topic is its own (null when it has no policy module), never the default one', async () => {
    const r = await ask(energy, { [energy.id]: backend(() => null) }, '/api/policy-registry');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toBeNull();
    expect(h.fileIOCalls).toEqual([]);
  });

  it('a failed read for another topic is an error answer with a fixed message, and fileIO is never asked', async () => {
    const b = { [energy.id]: backend(ownBody, true) };
    for (const [p, what] of [['/api/conflicts', 'conflicts'], ['/api/conflicts/clusters', 'conflict clusters'], ['/api/cruxes', 'cruxes']] as const) {
      const r = await ask(energy, b, p);
      expect(r.status).toBeGreaterThanOrEqual(500);
      expect(r.text).toContain(`The ${what} could not be read`);
      expect(r.text).not.toContain('backend down');
    }
    expect(h.fileIOCalls).toEqual([]);
  });
});
