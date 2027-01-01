// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2603 (TL ruling t/2603#3): GET /api/topic answers the request topic's allow-listed manifest through ctx.topic.forRequest().

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { createRouter, type Handler } from '../httpKit.js';
import { registerTopicRoutes } from '../routes/topic.js';
import { PublicTopicSchema, toPublicTopic } from '../../../../lib/topic/pageContext.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { nonAiTopicContext } from './nonAiTopicContext.js';

interface Out { status: number; headers: Record<string, string>; body: unknown }

async function call(opts: { request: () => Promise<TopicContext>; open?: boolean; defaultId?: string }): Promise<Out> {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: opts.defaultId ?? BUILTIN_AI_CONTEXT.id,
    topic: { forRequest: opts.request, current: async () => { throw new Error('GET /api/topic must read forRequest(), never current()'); }, registry: { has: () => true, forTopic: () => ({ anonymousReading: opts.open === true }) } },
    topicTools: () => 'all',
  } as unknown as ServerCtx;
  registerTopicRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/topic')!;
  const out: Out = { status: 200, headers: {}, body: undefined };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    writeHead(s: number, h?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(h ?? {})) out.headers[k.toLowerCase()] = v; },
    end(b?: string) { out.body = b ? JSON.parse(b) : undefined; this.writableEnded = true; },
  } as unknown as ServerResponse;
  await route.handler({ url: '/api/topic', method: 'GET', headers: {} } as IncomingMessage, res, undefined);
  return out;
}

const KEYS = ['id', 'isDefault', 'manifest', 'tools'];
const MANIFEST_KEYS = ['camps', 'domainPhrase', 'issue', 'modules', 'name', 'subtopics'];
// t/2771 (Shared Lib p/76#99): the public form may also carry `compat` (the manifest) and `slot` (each camp), optional keys of lib/topic's PublicTopicSchema; valid before and after that change. t/3965: a camp may also carry `wants`, optional too.
const OPTIONAL_MANIFEST_KEYS = ['compat'];
const CAMP_KEYS = ['color', 'description', 'glyph', 'key', 'label', 'prefix', 'role', 'shortLabel', 'slot', 'variants', 'wants'];

describe('GET /api/topic (t/2603)', () => {
  it('the default topic: id, isDefault, tools and the allow-listed manifest; cacheable', async () => {
    const out = await call({ request: async () => BUILTIN_AI_CONTEXT });
    expect(out.status).toBe(200);
    const body = out.body as { id: string; isDefault: boolean; tools: string; manifest: Record<string, unknown> };
    expect(Object.keys(body).sort()).toEqual(KEYS);
    expect(body.id).toBe(BUILTIN_AI_CONTEXT.id); expect(body.isDefault).toBe(true); expect(body.tools).toBe('all');
    const manifestKeys = Object.keys(body.manifest).sort();
    expect(MANIFEST_KEYS.every((k) => manifestKeys.includes(k))).toBe(true); // the required keys are all there
    expect(manifestKeys.every((k) => MANIFEST_KEYS.includes(k) || OPTIONAL_MANIFEST_KEYS.includes(k))).toBe(true); // and nothing else but the optional ones
    expect((body.manifest.camps as Array<Record<string, unknown>>).map((c) => c.key)).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    for (const c of body.manifest.camps as Array<Record<string, unknown>>) expect(Object.keys(c).sort().every((k) => CAMP_KEYS.includes(k))).toBe(true);
    expect(body.manifest.modules).toEqual({ policyActions: BUILTIN_AI_CONTEXT.modules.policyActions, empiricalFactCheck: BUILTIN_AI_CONTEXT.modules.empiricalFactCheck });
    expect(out.headers['cache-control']).toBe('public, max-age=60');
  });

  it('another topic answers its OWN camps, not the AI ones, and is not the default', async () => {
    const energy = nonAiTopicContext();
    const out = await call({ request: async () => energy, open: true });
    const body = out.body as { id: string; isDefault: boolean; manifest: { camps: Array<{ key: string }> } };
    expect(body.id).toBe('energy-policy'); expect(body.isDefault).toBe(false);
    expect(body.manifest.camps.map((c) => c.key)).toEqual(['utilities', 'regulators']);
    expect(JSON.stringify(out.body)).not.toContain('accelerationist');
    expect(out.headers['cache-control']).toBe('public, max-age=60');
  });

  it('a topic that is not open to anonymous readers is private and no-store', async () => {
    const out = await call({ request: async () => nonAiTopicContext(), open: false });
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('private, no-store');
  });

  it('a topic whose manifest cannot be loaded answers the resolver 503 with a fixed body and no-store, never the built-in manifest', async () => {
    const unavailable = new ActionableError({ goal: 'Serve the topic', problem: 'This topic is not available right now', location: 'test', nextSteps: ['later'], code: 'topic_unavailable', httpStatus: 503 });
    const out = await call({ request: async () => { throw unavailable; } });
    expect(out.status).toBe(503);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(out.body)).not.toContain('accelerationist');
  });

  it('a request with no topic in scope is an error, not the default', async () => {
    const out = await call({ request: async () => { throw new ActionableError({ goal: 'Read the topic', problem: 'no topic', location: 'test', nextSteps: ['x'], code: 'request_topic_unresolved' }); } });
    expect(out.status).toBe(500);
    expect(JSON.stringify(out.body)).not.toContain('accelerationist');
  });

  it('the body carries no readers, root, repo, pack path or persona file, even when the context has them', async () => {
    const leaky = { ...BUILTIN_AI_CONTEXT, readers: ['secret@example.com'], repo: 'owner/private', dataRoot: 'D:/secret-root' } as unknown as TopicContext;
    const out = JSON.stringify((await call({ request: async () => leaky })).body);
    for (const leak of ['secret@example.com', 'owner/private', 'D:/secret-root', 'readers', 'repo', 'dataRoot', 'taxonomyFile', 'persona', '.soul.json', 'taxonomyDir', 'taxonomy/Origin']) expect(out, leak).not.toContain(leak);
  });
});

describe('one public form (t/2697): the body is toPublicTopic(topic), parsed by PublicTopicSchema', () => {
  it.each([['the default topic', () => BUILTIN_AI_CONTEXT as TopicContext], ['a two-camp test topic', () => nonAiTopicContext()]])('%s: the manifest parses strictly and equals toPublicTopic', async (_n, make) => {
    const topic = make();
    const out = await call({ request: async () => topic, open: true });
    const manifest = (out.body as { manifest: unknown }).manifest;
    expect(PublicTopicSchema.safeParse(manifest).success).toBe(true);
    expect(manifest).toEqual(toPublicTopic(topic));
  });
  it('the camps come from the context, so shortLabel is the RESOLVED one', async () => {
    const energy = nonAiTopicContext();
    const camps = ((await call({ request: async () => energy })).body as { manifest: { camps: Array<{ shortLabel: string }> } }).manifest.camps;
    expect(camps.map((c) => c.shortLabel)).toEqual(energy.camps.map((c) => c.shortLabel));
  });
  it('a manifest the strict schema refuses is the fixed 5xx and never a partial body', async () => {
    const bad = { ...nonAiTopicContext(), domainPhrase: 'x'.repeat(100000) } as unknown as TopicContext;
    const out = await call({ request: async () => bad });
    expect(out.status).toBeGreaterThanOrEqual(500);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(JSON.stringify(out.body)).not.toContain('manifest');
    expect(JSON.stringify(out.body)).toContain('This topic is not available right now');
  });
});

describe('the wiring (t/2603; Quality p/17#431)', () => {
  const root = path.resolve(__dirname, '..');
  it('is registered, classed topic, public, and the resolver is handed the request topic id by server.ts', () => {
    expect(fs.readFileSync(path.join(root, 'routes', 'all.ts'), 'utf8')).toMatch(/registerTopicRoutes\(router, ctx\)/);
    expect(fs.readFileSync(path.join(root, 'routeTopicClasses.ts'), 'utf8')).toMatch(/'GET \/api\/topic': topic\(/);
    expect(fs.readFileSync(path.join(root, 'publicPaths.ts'), 'utf8')).toMatch(/'\/api\/topic',/);
    expect(fs.readFileSync(path.join(root, 'server.ts'), 'utf8')).toMatch(/requestTopicId: getRequestTopicId,/);
  });
});
