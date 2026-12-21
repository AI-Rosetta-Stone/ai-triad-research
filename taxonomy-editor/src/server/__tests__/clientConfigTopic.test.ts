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

type Handler = (req: unknown, res: unknown, body?: unknown) => unknown;

function route(): Handler {
  const handlers = new Map<string, Handler>();
  const router = new Proxy({}, {
    get: (_t, method: string) => (p: string, h: Handler) => { handlers.set(`${method} ${p}`, h); },
  }) as unknown as Router;
  registerSupportRoutes(router, { defaultTopicId: 'ai-policy', topicTools: (id: string) => (id === 'energy' ? ['edges'] : 'all') } as unknown as ServerCtx);
  return handlers.get('get /api/config/client') as Handler;
}

function call(topicId: string | undefined): { status: number; headers: Record<string, string>; body: Record<string, unknown> } {
  const handler = route();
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
    expect(call('ai-policy').body.topic).toEqual({ id: 'ai-policy', isDefault: true, tools: 'all' });
  });
  it('another topic is that id and not the default', () => {
    expect(call('energy').body.topic).toEqual({ id: 'energy', isDefault: false, tools: ['edges'] });
  });
  it('a topic whose id contains the default id is not the default', () => {
    expect(call('ai-policy-2').body.topic).toEqual({ id: 'ai-policy-2', isDefault: false, tools: 'all' });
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
});
