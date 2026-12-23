// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2750: GET /api/topic/personas answers the REQUEST topic's personas, read through that topic's own backend.

import { describe, it, expect } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { readFileSync } from 'node:fs';
import { createRouter, type Handler } from '../httpKit.js';
import { registerTopicRoutes } from '../routes/topic.js';
import type { ServerCtx } from '../routes/context.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

// A real shipped persona, so the schema accepts it; the camp is renamed to the fixture's.
const SOUL = readFileSync(new URL('../../../../lib/debate/soul-docs/skeptic.soul.json', import.meta.url), 'utf8');

/** A topic with one camp whose manifest names one persona file. */
const topicOf = (id: string) => ({
  id, hasPackLayout: true, name: id, issue: 'an issue', domainPhrase: 'a domain',
  camps: [{ key: 'north', label: 'North', role: 'r', description: 'd', persona: 'personas/north.soul.json', variants: [] }],
  personaFiles: () => [{ campKey: 'north', variantId: null, packPath: 'personas/north.soul.json', path: `/packs/${id}/personas/north.soul.json` }],
  campByKey: () => ({ key: 'north', label: 'North', cssVar: '--north', variants: [] }),
  wording: () => undefined,
});

interface Out { status: number; headers: Record<string, string>; body: Record<string, unknown> }
async function call(opts: { id: string; files?: Record<string, string>; tools?: 'all' | string[]; topic?: unknown }): Promise<Out & { reads: string[] }> {
  const reads: string[] = [];
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  const ctx = {
    defaultTopicId: 'ai-policy',
    topic: { forRequest: async () => opts.topic ?? topicOf(opts.id), registry: { has: () => true, forTopic: () => ({ anonymousReading: false }) } },
    topicTools: () => opts.tools ?? 'all',
    topicBackends: { get: async (id: string) => ({ backend: { readFile: async (p: string) => { reads.push(`${id}:${p}`); return opts.files?.[p] ?? null; } } }) },
  } as unknown as ServerCtx;
  registerTopicRoutes(createRouter(routes), ctx);
  const route = routes.find((r) => r.method === 'GET' && r.path === '/api/topic/personas')!;
  const out: Out = { status: 200, headers: {}, body: {} };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    writeHead(s: number, h?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(h ?? {})) out.headers[k.toLowerCase()] = v; },
    end(b?: string) { out.body = b ? JSON.parse(b) : {}; this.writableEnded = true; },
  } as unknown as ServerResponse;
  await route.handler({ url: '/api/topic/personas', method: 'GET', headers: {} } as IncomingMessage, res, undefined);
  return { ...out, reads };
}

describe('GET /api/topic/personas (t/2750)', () => {
  const defaultFile = { '/packs/ai-policy/personas/north.soul.json': JSON.stringify({ ...JSON.parse(SOUL), pov: 'north', label: 'DefaultOnly' }) };

  it('answers the topic\'s own persona, its revision and {} wording, without the hash input', async () => {
    const file = JSON.stringify({ ...JSON.parse(SOUL), pov: 'north' });
    const out = await call({ id: 'energy-policy', files: { '/packs/energy-policy/personas/north.soul.json': file } });
    expect(out.status).toBe(200);
    expect(Object.keys(out.body).sort()).toEqual(['behaviourRevision', 'id', 'personas', 'wording']);
    expect(out.body.wording).toEqual({});
    expect(out.body.behaviourRevision).toEqual(expect.any(String));
    const personas = out.body.personas as Record<string, unknown>;
    expect(Object.keys(personas).sort()).toEqual(['defaults', 'files', 'provenance', 'source', 'variants']);
    expect(personas.source).toBe('pack');
  });

  it('the built-in AI topic with no persona files in its pack answers the legacy code personas', async () => {
    const out = await call({ id: 'ai-policy', topic: BUILTIN_AI_CONTEXT });
    expect(out.status).toBe(200);
    expect((out.body.personas as { source: string }).source).toBe('builtin-ai-fallback');
    expect(out.body.behaviourRevision).toEqual(expect.any(String));
  });

  it('a topic without the Debate and Chat tools gets 403 and reads nothing', async () => {
    const out = await call({ id: 'energy-policy', tools: [] });
    expect(out.status).toBe(403);
    expect(out.body.code).toBe('topic_route_unavailable');
    expect(out.reads).toEqual([]);
  });

  it('a persona only in the default pack is absent for another topic: the resolver code, no server path', async () => {
    const out = await call({ id: 'energy-policy', files: defaultFile });
    expect(out.status).toBe(500);
    expect(out.body.code).toBe('persona_file_absent');
    expect(JSON.stringify(out.body)).not.toContain('DefaultOnly');
    expect(JSON.stringify(out.body)).not.toContain('/packs/');
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.reads).toEqual(['energy-policy:/packs/energy-policy/personas/north.soul.json']);
  });
});
