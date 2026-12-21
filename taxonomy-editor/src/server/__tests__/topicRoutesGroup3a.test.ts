// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2170 step B2, group 3a: GET /api/lineage-categories, /api/lineage-info and /api/container-mentions/:containerId answer for the request topic (the default through fileIO as
// before, another topic through its own backend), and EVERY converted GET of groups 2 and 3a answers the resolver's 503 for a topic that cannot be loaded (PA t/2170#60 item 1).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

const h = vi.hoisted(() => ({ fileIOCalls: [] as string[] }));
vi.mock('../storage/fileIO.js', async (orig) => {
  const actual = await orig<typeof import('../storage/fileIO.js')>();
  const note = <T>(name: string, value: T) => vi.fn(async () => { h.fileIOCalls.push(name); return value; });
  return {
    ...actual,
    readLineageCategories: note('categories', { from: 'default' }),
    readLineageEnrichments: note('enrichments', { 'acc-beliefs-001': { category: 'default' } }),
    readContainerMentions: note('mentions', { from: 'default' }),
    readAllConflictFilesWithVersion: note('conflicts', { conflicts: [], version: '' }),
    readConflictClustersWithVersion: note('clusters', null),
    readAggregatedCruxesWithVersion: note('cruxes', null),
    readPolicyRegistry: note('policy', null),
  };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerEdgesRoutes } from '../routes/edges.js';
import { registerMentionsRoutes } from '../routes/mentions.js';
import { registerConflictsRoutes } from '../routes/conflicts.js';
import type { ServerCtx } from '../routes/context.js';

const energy = nonAiTopicContext();
type Fake = { readFile: (p: string, o?: unknown) => Promise<string | null>; readFileWithVersion: (p: string, o?: unknown) => Promise<{ content: string; version: string } | null>; reads: string[] };
function backend(body: (p: string) => string | null, fail = false): Fake {
  const reads: string[] = [];
  const get = (p: string): string | null => { reads.push(p); if (fail) throw new Error('backend down'); return body(p); };
  return { reads, readFile: async (p) => get(p), readFileWithVersion: async (p) => { const c = get(p); return c === null ? null : { content: c, version: 'own-v' }; } };
}

type Register = (r: ReturnType<typeof createRouter>, ctx: ServerCtx) => void;
function ask(register: Register, request: () => Promise<TopicContext>, backends: Record<string, Fake>, path: string, url = path): Promise<{ status: number; text: string }> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: request, current: async () => { throw new Error('must not ask current()'); } },
    topicBackends: { get: async (id: string) => { const b = backends[id]; if (!b) throw new Error(`no backend for ${id}`); return { backend: b }; } },
    ensureSessionBranch: async () => undefined,
  } as unknown as ServerCtx;
  register(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === path)!;
  const out = { status: 0, text: '' };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader() { /* not needed */ }, getHeader() { return undefined; },
    writeHead(s: number) { out.status = s; this.headersSent = true; },
    write() { return true; }, on() { return this; },
    end(b?: string | Buffer) { out.text = b === undefined ? '' : b.toString(); this.writableEnded = true; },
  } as unknown as ServerResponse;
  return route.handler({ url, method: 'GET', headers: {} } as IncomingMessage, res, undefined).then(() => out);
}

const ownBody = (p: string): string | null => (/lineage_categories/.test(p) ? JSON.stringify({ from: 'energy' }) : /lineage_enrichments|lineage-enrich/.test(p) ? JSON.stringify({ 'utl-beliefs-001': { category: 'energy' } }) : /entity_mentions/.test(p) ? JSON.stringify({ containers: { 'chat:1': { from: 'energy' } } }) : null);

beforeEach(() => { h.fileIOCalls.length = 0; });

describe('lineage and container mentions answer for the request topic (t/2170 B2 group 3a)', () => {
  it('the default topic reads through fileIO, as before', async () => {
    expect(JSON.parse((await ask(registerEdgesRoutes, async () => BUILTIN_AI_CONTEXT, {}, '/api/lineage-categories')).text)).toEqual({ from: 'default' });
    expect(JSON.parse((await ask(registerEdgesRoutes, async () => BUILTIN_AI_CONTEXT, {}, '/api/lineage-info')).text)).toEqual({ 'acc-beliefs-001': { category: 'default' } });
    expect(JSON.parse((await ask(registerMentionsRoutes, async () => BUILTIN_AI_CONTEXT, {}, '/api/container-mentions/:containerId', '/api/container-mentions/chat%3A1')).text)).toEqual({ from: 'default' });
    expect(h.fileIOCalls).toEqual(['categories', 'enrichments', 'mentions']);
  });

  it('another topic answers its own files from its own backend; fileIO is never asked', async () => {
    const b = { [energy.id]: backend(ownBody) };
    const cats = await ask(registerEdgesRoutes, async () => energy, b, '/api/lineage-categories');
    expect(cats.status).toBe(200);
    expect(JSON.parse(cats.text)).toEqual({ from: 'energy' });
    expect(JSON.parse((await ask(registerMentionsRoutes, async () => energy, b, '/api/container-mentions/:containerId', '/api/container-mentions/chat%3A1')).text)).toEqual({ from: 'energy' });
    expect(b[energy.id].reads.length).toBeGreaterThan(0);
    expect(h.fileIOCalls).toEqual([]);
  });

  it('data that exists only in the default pack is absent for another topic', async () => {
    const b = { [energy.id]: backend(() => null) };
    expect(JSON.parse((await ask(registerEdgesRoutes, async () => energy, b, '/api/lineage-categories')).text)).toBeNull();
    expect(JSON.parse((await ask(registerMentionsRoutes, async () => energy, b, '/api/container-mentions/:containerId', '/api/container-mentions/chat%3A1')).text)).toBeNull();
    expect(h.fileIOCalls).toEqual([]);
  });

  it('a failed read for another topic is an error answer with a fixed message, and fileIO is never asked', async () => {
    const b = { [energy.id]: backend(ownBody, true) };
    for (const [register, path, url, what] of [
      [registerEdgesRoutes, '/api/lineage-categories', '/api/lineage-categories', 'lineage categories'],
      [registerEdgesRoutes, '/api/lineage-info', '/api/lineage-info', 'lineage info'],
      [registerMentionsRoutes, '/api/container-mentions/:containerId', '/api/container-mentions/chat%3A1', 'container mentions'],
    ] as const) {
      const r = await ask(register, async () => energy, b, path, url);
      expect(r.status).toBeGreaterThanOrEqual(500);
      expect(r.text).toContain(`The ${what} could not be read`);
      expect(r.text).not.toContain('backend down');
    }
    expect(h.fileIOCalls).toEqual([]);
  });
});

describe('a topic that cannot be loaded answers the resolver 503 on every converted GET of groups 2 and 3a (PA t/2170#60)', () => {
  const unavailable = () => new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });
  const routes: Array<[string, Register, string, string]> = [
    ['/api/conflicts', registerConflictsRoutes, '/api/conflicts', '/api/conflicts'],
    ['/api/conflicts/clusters', registerConflictsRoutes, '/api/conflicts/clusters', '/api/conflicts/clusters'],
    ['/api/cruxes', registerConflictsRoutes, '/api/cruxes', '/api/cruxes'],
    ['/api/policy-registry', registerConflictsRoutes, '/api/policy-registry', '/api/policy-registry'],
    ['/api/lineage-categories', registerEdgesRoutes, '/api/lineage-categories', '/api/lineage-categories'],
    ['/api/lineage-info', registerEdgesRoutes, '/api/lineage-info', '/api/lineage-info'],
    ['/api/container-mentions/:containerId', registerMentionsRoutes, '/api/container-mentions/:containerId', '/api/container-mentions/chat%3A1'],
  ];
  it.each(routes)('%s: 503, no fileIO, no body from another topic', async (_n, register, path, url) => {
    const r = await ask(register, async () => { throw unavailable(); }, {}, path, url);
    expect(r.status).toBe(503);
    expect(h.fileIOCalls).toEqual([]);
    expect(r.text).not.toContain('"from"');
  });
});
