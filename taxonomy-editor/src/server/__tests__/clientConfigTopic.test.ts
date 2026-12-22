// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2303: GET /api/config/client tells a page which topic the REQUEST resolved to and whether that is the site's default.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { registerSupportRoutes } from '../routes/support.js';
import { runWithRequestContext } from '../logger.js';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';
import { createTopicRegistry } from '../topicRegistry.js';

type Handler = (req: unknown, res: unknown, body?: unknown) => unknown;

// t/2793: `energy` is a listed topic that is NOT open to anonymous readers by default; `open-energy` is listed and open; `ai-policy-2` is not listed at all.
const entries: Record<string, { anonymousReading: boolean }> = { energy: { anonymousReading: false }, 'open-energy': { anonymousReading: true }, 'ai-policy': { anonymousReading: false } };
const registryOf = (all: Record<string, { anonymousReading: boolean }> = entries) => ({ has: (id: string) => id in all, forTopic: (id: string) => all[id] });

function route(tools: (id: string) => unknown = (id: string) => (id === 'energy' ? ['edges'] : 'all'), registry: ReturnType<typeof registryOf> = registryOf()): Handler {
  const handlers = new Map<string, Handler>();
  const router = new Proxy({}, {
    get: (_t, method: string) => (p: string, h: Handler) => { handlers.set(`${method} ${p}`, h); },
  }) as unknown as Router;
  registerSupportRoutes(router, { defaultTopicId: 'ai-policy', topicTools: tools, topic: { registry } } as unknown as ServerCtx);
  return handlers.get('get /api/config/client') as Handler;
}

function call(topicId: string | undefined, handler: Handler = route()): { status: number; headers: Record<string, string>; body: Record<string, unknown> } {
  const headers: Record<string, string> = {};
  let status = 0;
  let text = '';
  const res = {
    setHeader: (k: string, v: string) => { headers[k] = v; },
    writeHead: (s: number) => { status = s; },
    end: (b: string) => { text = b; },
    statusCode: 200,
  };
  runWithRequestContext({ requestId: 'r', ...(topicId === undefined ? {} : { topicId }) }, () => handler({ headers: {} }, res));
  return { status: status || res.statusCode, headers, body: JSON.parse(text || '{}') as Record<string, unknown> };
}

describe('the topic in the client config', () => {
  it('an unprefixed request (the default topic) is the default', () => {
    expect(call('ai-policy').body.topic).toEqual({ id: 'ai-policy', isDefault: true, tools: 'all', open: true });
  });
  it('another topic is that id and not the default', () => {
    expect(call('energy').body.topic).toEqual({ id: 'energy', isDefault: false, tools: ['edges'], open: false });
  });
  it('a topic whose id contains the default id is not the default', () => {
    expect(call('ai-policy-2').body.topic).toEqual({ id: 'ai-policy-2', isDefault: false, tools: 'all', open: false });
  });
  it('t/2793: open is true for the default topic and for a listed topic with anonymousReading, false for a closed or an unlisted one; the key set is pinned', () => {
    expect((call('ai-policy').body.topic as Record<string, unknown>).open).toBe(true);
    expect((call('open-energy').body.topic as Record<string, unknown>).open).toBe(true);
    expect((call('energy').body.topic as Record<string, unknown>).open).toBe(false);
    expect((call('ai-policy-2').body.topic as Record<string, unknown>).open).toBe(false);
    for (const id of ['ai-policy', 'open-energy', 'energy', 'ai-policy-2']) expect(Object.keys(call(id).body.topic as object).sort()).toEqual(['id', 'isDefault', 'open', 'tools']);
  });
  it('t/2793: open is a boolean only, whatever else the entry carries (readers, roots)', () => {
    const rich = { energy: { anonymousReading: true, readers: ['github:424242'], dataRoot: 'D:/secret-data' } } as unknown as Record<string, { anonymousReading: boolean }>;
    const r = call('energy', route(undefined, registryOf(rich)));
    expect(r.body.topic).toEqual({ id: 'energy', isDefault: false, tools: ['edges'], open: true });
    expect(JSON.stringify(r.body)).not.toMatch(/424242|secret-data|readers/);
  });
  it('the rest of the config is still there', () => {
    const b = call('ai-policy').body;
    for (const k of ['resilience', 'flightRecorder', 'analytics', 'debate', 'pollGate', 'home', 'glossaryLinkKinds']) expect(b).toHaveProperty(k);
  });
  it('the cache header is kept; the cache key is the URL, which carries the prefix', () => {
    expect(call('energy').headers['Cache-Control']).toBe('max-age=60');
  });
  it('a request with no topic resolution is an error, never the default', () => {
    expect(call(undefined).status).toBe(500);
  });
  it('the topic is read from the request context only, never a header or a body field', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'routes', 'support.ts'), 'utf-8');
    const block = src.slice(src.indexOf("get('/api/config/client'"), src.indexOf('// ── Support cases'));
    expect(block).toContain('getRequestTopicId()');
    expect(block).not.toMatch(/headers\[|req\.headers|body\./);
  });

  it('built from a real topic entry that carries readers and roots, the answer holds the tools and none of them (t/2593)', () => {
    const registry = createTopicRegistry({
      settingText: JSON.stringify({ default: 'ai-policy', topics: [
        { id: 'ai-policy', dataRoot: 'D:/data-a', stateRoot: 'D:/state-a', tools: 'all' },
        { id: 'energy', dataRoot: 'D:/secret-data', stateRoot: 'D:/secret-state', repo: 'org/secret-repo', anonymousReading: false, readers: ['github:424242'], tools: ['edge_browser'] },
      ] }),
      derived: () => { throw new Error('not derived'); }, builtinTopicId: 'ai-policy', warn: () => undefined,
    });
    const r = call('energy', route((id) => registry.forTopic(id).tools));
    expect(r.body.topic).toEqual({ id: 'energy', isDefault: false, tools: ['edge_browser'], open: false });
    const text = JSON.stringify(r.body);
    for (const leaked of ['424242', 'readers', 'secret-data', 'secret-state', 'secret-repo', 'dataRoot', 'stateRoot']) expect(text).not.toContain(leaked);
  });
});
