// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 1b: GET /api/taxonomy/:pov answers for the request topic. The default topic reads through fileIO as before; another topic reads ITS camp file (or situations)
// through ITS OWN backend (the registry is keyed by topic id here, so a handler that used the default's, or another topic's, backend reads the wrong file: Quality p/17#449), and the
// response cache is keyed per topic.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { gunzipSync } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ fileIOReads: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  return { ...actual, readTaxonomyFileRawWithVersion: vi.fn(async (pov: string) => { h.fileIOReads.push(pov); return { content: JSON.stringify({ nodes: [{ id: 'acc-beliefs-001' }], from: 'default', pov }), version: `default-${pov}` }; }) };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerTaxonomyRoutes, __resetTaxonomyGetCacheForTest } from '../routes/taxonomy.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
const other = nonAiTopicContext({ id: 'water-policy' });
type Fake = { readFile: (p: string) => Promise<string | null>; readFileWithVersion: (p: string) => Promise<{ content: string; version: string } | null>; reads: string[] };
function backend(files: Record<string, string>): Fake {
  const reads: string[] = [];
  return {
    reads,
    readFile: async (p) => { reads.push(p); return files[p] ?? null; },
    readFileWithVersion: async (p) => { reads.push(p); return p in files ? { content: files[p], version: `v-${p.length}-${files[p].length}` } : null; },
  };
}

function ask(topic: TopicContext, backends: Record<string, Fake>, pov: string, reqHeaders: Record<string, string> = {}): Promise<{ status: number; text: string; raw: Buffer; headers: Record<string, string> }> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: async () => topic, current: async () => { throw new Error('must not ask current()'); } },
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
    ensureSessionBranch: async () => undefined,
  } as unknown as ServerCtx;
  registerTaxonomyRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/taxonomy/:pov')!;
  const out = { status: 0, text: '', raw: Buffer.alloc(0), headers: {} as Record<string, string> };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; }, getHeader(k: string) { return out.headers[k.toLowerCase()]; },
    writeHead(s: number, hd?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(hd ?? {})) out.headers[k.toLowerCase()] = String(v); },
    write() { return true; }, on() { return this; },
    end(b?: string | Buffer) { out.text = b === undefined ? '' : b.toString(); out.raw = b === undefined ? Buffer.alloc(0) : Buffer.from(b); this.writableEnded = true; },
  } as unknown as ServerResponse;
  return route.handler({ url: `/api/taxonomy/${pov}`, method: 'GET', headers: reqHeaders } as IncomingMessage, res, undefined).then(() => out);
}

beforeEach(() => { h.fileIOReads.length = 0; __resetTaxonomyGetCacheForTest(); });

describe('GET /api/taxonomy/:pov answers for the request topic (t/2170 B2 group 1b)', () => {
  it('the default topic reads through fileIO, as before', async () => {
    const out = await ask(BUILTIN_AI_CONTEXT, {}, 'accelerationist');
    expect(out.status).toBe(200); expect(JSON.parse(out.text).from).toBe('default'); expect(h.fileIOReads).toEqual(['accelerationist']);
  });

  it('another topic reads ITS camp file through ITS backend, never fileIO and never another topic\'s backend', async () => {
    const mine = backend({ [energy.resolve(`${energy.taxonomyDir}/utilities.json`)]: JSON.stringify({ nodes: [{ id: 'utl-beliefs-001' }], from: 'energy' }) });
    const theirs = backend({});
    const out = await ask(energy, { 'energy-policy': mine, 'water-policy': theirs, [BUILTIN_AI_CONTEXT.id]: backend({}) }, 'utilities');
    expect(out.status).toBe(200); expect(JSON.parse(out.text).from).toBe('energy');
    expect(mine.reads.length).toBeGreaterThan(0); expect(theirs.reads).toEqual([]); expect(h.fileIOReads).toEqual([]);
  });

  it('situations is the topic\'s own file, and an AI camp key is an unknown file (404) for it, whatever the default pack holds', async () => {
    const files = { [energy.resolve(`${energy.taxonomyDir}/${energy.manifest.situations.file}`)]: JSON.stringify({ nodes: [{ id: 'sit-001' }] }) };
    const mine = backend(files);
    expect((await ask(energy, { 'energy-policy': mine }, 'situations')).status).toBe(200);
    const stranger = await ask(energy, { 'energy-policy': mine }, 'accelerationist');
    expect(stranger.status).toBe(404); expect(stranger.text).toMatch(/Unknown taxonomy file/); expect(h.fileIOReads).toEqual([]);
  });

  it('a camp file that is absent in that pack is the same fixed 404', async () => {
    const out = await ask(energy, { 'energy-policy': backend({}) }, 'regulators');
    expect(out.status).toBe(404); expect(out.text).toMatch(/Unknown taxonomy file/); expect(out.text).not.toMatch(/\.json/);
  });

  it.each(['nul', 'con', 'a'.repeat(129)])('a Windows device name or an over-long name (%s) under another topic is the same fixed 404, not a 500 (PA t/2170#58)', async (name) => {
    const out = await ask(energy, { 'energy-policy': backend({}) }, name);
    expect(out.status).toBe(404); expect(out.text).toMatch(/Unknown taxonomy file/);
  });

  it('the gzip cache is keyed per topic too: two topics whose files have the SAME version each get their own compressed bytes (Quality p/17#455)', async () => {
    const pathOf = (t: TopicContext) => t.resolve(`${t.taxonomyDir}/${t.manifest.situations.file}`);
    const filler = 'x'.repeat(70000);
    const a = backend({ [pathOf(energy)]: JSON.stringify({ nodes: [{ id: 'sit-A' }], filler }) });
    const b = backend({ [pathOf(other)]: JSON.stringify({ nodes: [{ id: 'sit-B' }], filler }) });
    const backends = { 'energy-policy': a, 'water-policy': b };
    const gz = { 'accept-encoding': 'gzip' };
    const first = await ask(energy, backends, 'situations', gz);
    const second = await ask(other, backends, 'situations', gz);
    expect(first.headers['content-encoding']).toBe('gzip');
    expect(first.headers['etag']).toBe(second.headers['etag']); // same version on purpose
    expect(JSON.parse(gunzipSync(first.raw).toString()).nodes[0].id).toBe('sit-A');
    expect(JSON.parse(gunzipSync(second.raw).toString()).nodes[0].id).toBe('sit-B');
  });

  it('the response cache is keyed per topic: two topics with a `situations` file never serve each other\'s bytes', async () => {
    const pathOf = (t: TopicContext) => t.resolve(`${t.taxonomyDir}/${t.manifest.situations.file}`);
    const a = backend({ [pathOf(energy)]: JSON.stringify({ nodes: [{ id: 'sit-A' }] }) });
    const b = backend({ [pathOf(other)]: JSON.stringify({ nodes: [{ id: 'sit-B' }] }) });
    const backends = { 'energy-policy': a, 'water-policy': b };
    expect(JSON.parse((await ask(energy, backends, 'situations')).text).nodes[0].id).toBe('sit-A');
    expect(JSON.parse((await ask(other, backends, 'situations')).text).nodes[0].id).toBe('sit-B');
    expect(JSON.parse((await ask(energy, backends, 'situations')).text).nodes[0].id).toBe('sit-A');
  });
});
