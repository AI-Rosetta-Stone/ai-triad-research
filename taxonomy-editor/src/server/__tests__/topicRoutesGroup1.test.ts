// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 1 (data/available, taxonomy/synthetic/:pov): each answers for the REQUEST topic. The default topic reads through fileIO as before; another topic reads its OWN
// data through its own backend; data that exists only in the default topic's pack is never served to another topic; and a failed read for another topic never reaches fileIO.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ fileIOCalls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  return {
    ...actual,
    isDataAvailable: vi.fn(async () => { h.fileIOCalls.push('isDataAvailable'); return true; }),
    loadSyntheticCorpus: vi.fn(async (p: string) => { h.fileIOCalls.push(`loadSyntheticCorpus:${p}`); return { default: true, prefix: p }; }),
  };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerEdgesRoutes } from '../routes/edges.js';
import { registerTaxonomyRoutes } from '../routes/taxonomy.js';
import type { ServerCtx } from '../routes/context.js';

interface Backend { files: Map<string, string>; listed: string[] }
function makeBackend(listing: string[], files: Map<string, string>): Backend & { readFile: (p: string) => Promise<string | null>; listDirectory: (d: string) => Promise<string[]> } {
  const b = { files, listed: [] as string[], readFile: async (p: string) => files.get(p) ?? null, listDirectory: async (d: string) => { b.listed.push(d); return listing; } };
  return b;
}

function rig(topic: TopicContext, backend?: ReturnType<typeof makeBackend>) {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: async () => topic, current: async () => { throw new Error('a converted route must not ask current()'); } },
    topicBackends: { get: async (id: string) => { if (!backend) throw new Error(`no backend for ${id}`); return { backend }; } },
    ensureSessionBranch: async () => undefined,
  } as unknown as ServerCtx;
  const router = createRouter(routes);
  registerEdgesRoutes(router, ctx); registerTaxonomyRoutes(router, ctx);
  return async (method: string, path: string, url: string): Promise<{ status: number; body: unknown }> => {
    const route = routes.find((r) => r.method === method && r.path === path)!;
    const out: { status: number; body: unknown } = { status: 0, body: undefined };
    const res = {
      writableEnded: false, headersSent: false, setHeader() { /* none */ },
      writeHead(s: number) { out.status = s; this.headersSent = true; },
      end(b?: string) { out.body = b ? JSON.parse(b) : undefined; this.writableEnded = true; },
    } as unknown as ServerResponse;
    await route.handler({ url, method, headers: {} } as IncomingMessage, res, undefined);
    return out;
  };
}

beforeEach(() => { h.fileIOCalls.length = 0; });

describe('GET /api/data/available answers for the request topic (t/2170 B2 group 1)', () => {
  it('the default topic reads through fileIO, as before', async () => {
    const out = await rig(BUILTIN_AI_CONTEXT)('GET', '/api/data/available', '/api/data/available');
    expect(out.body).toBe(true); expect(h.fileIOCalls).toEqual(['isDataAvailable']);
  });
  it('another topic reads ITS OWN taxonomy folder: data in the default pack alone makes it false, and fileIO is never asked', async () => {
    const energy = nonAiTopicContext();
    const empty = makeBackend([], new Map());
    expect((await rig(energy, empty)('GET', '/api/data/available', '/api/data/available')).body).toBe(false);
    expect(empty.listed).toEqual([energy.resolve(energy.taxonomyDir)]);
    const filled = makeBackend(['utilities.json', 'embeddings.json'], new Map());
    expect((await rig(energy, filled)('GET', '/api/data/available', '/api/data/available')).body).toBe(true);
    expect(h.fileIOCalls).toEqual([]); // the process-wide reader (and its status) is untouched
  });
  it('a failing read for another topic is an error answer and never reaches fileIO', async () => {
    const broken = { readFile: async () => null, listDirectory: async () => { throw new Error('storage down'); } };
    const out = await rig(nonAiTopicContext(), broken as never)('GET', '/api/data/available', '/api/data/available');
    expect(out.status).toBeGreaterThanOrEqual(500);
    expect(h.fileIOCalls).toEqual([]);
  });
});

describe('GET /api/taxonomy/synthetic/:pov answers for the request topic (t/2170 B2 group 1)', () => {
  it('the default topic reads through fileIO with the prefix, as before', async () => {
    const out = await rig(BUILTIN_AI_CONTEXT)('GET', '/api/taxonomy/synthetic/:pov', '/api/taxonomy/synthetic/acc');
    expect(out.body).toEqual({ default: true, prefix: 'acc' }); expect(h.fileIOCalls).toEqual(['loadSyntheticCorpus:acc']);
  });
  it('another topic gets ITS corpus for ITS camp prefix, and an AI prefix (acc) is null for it even when the default pack has one', async () => {
    const energy = nonAiTopicContext();
    const files = new Map<string, string>();
    const backend = makeBackend([], files);
    const path = energy.resolve(`${energy.taxonomyDir}/synthetic/corpus_utl.json`);
    files.set(path, JSON.stringify({ entries: [{ node_id: 'utl-beliefs-001', statement: 'x' }] }));
    const ask = rig(energy, backend);
    expect((await ask('GET', '/api/taxonomy/synthetic/:pov', '/api/taxonomy/synthetic/utl')).body).toEqual({ entries: [{ node_id: 'utl-beliefs-001', statement: 'x' }] });
    expect((await ask('GET', '/api/taxonomy/synthetic/:pov', '/api/taxonomy/synthetic/acc')).body).toBeNull();
    expect(h.fileIOCalls).toEqual([]);
  });
});
