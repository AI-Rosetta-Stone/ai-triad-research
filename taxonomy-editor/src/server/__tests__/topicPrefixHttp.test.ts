// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2160 Phase 6 F2 over real HTTP: the prefix is stripped ONCE at the top, then the REAL auth gate and anonymous route guard decide on the
// stripped path, exactly as server.ts handleRequest does (parseTopicPrefix, then normalizedRequestPath, computeIsPublicPath, the gates).
// A prefixed public path is public; a prefixed private path is gated like the unprefixed one; a bad or unknown id is 404 'Unknown topic'.

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { enforceAuthGate, enforceAnonRouteGuard, type AuthGateCtx, type AuthGateDeps } from '../authGates.js';
import { normalizedRequestPath } from '../httpKit.js';
import { computeIsPublicPath } from '../publicPaths.js';
import { parseTopicPrefix, UNKNOWN_TOPIC_BODY } from '../topicPrefix.js';

const DEPS: AuthGateDeps = { getAuthorizedUsers: () => null, isUserAuthorized: () => true };
const TOPICS = new Set(['ai-policy', 'energy']);
let server: http.Server;
const seen: string[] = [];

beforeAll(async () => {
  process.env.AUTH_OPTIONAL = '1';
  server = http.createServer((req, res) => {
    const prefix = parseTopicPrefix(req.url ?? '/', { has: (id) => TOPICS.has(id) });
    if (prefix.kind === 'refused') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(UNKNOWN_TOPIC_BODY));
      return;
    }
    req.url = prefix.url;
    const urlPath = normalizedRequestPath(req);
    seen.push(urlPath);
    const ctx: AuthGateCtx = {
      urlPath, isPublicPath: computeIsPublicPath(urlPath),
      authDisabled: false, authOptional: true, principalName: '', idp: '',
    };
    if (enforceAuthGate(req, res, ctx, DEPS)) return;
    if (enforceAnonRouteGuard(req, res, ctx)) return;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('reached');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

async function get(p: string): Promise<{ status: number; body: string }> {
  // Host, port and path as options: a URL string would normalise dot segments (even %2e%2e) before sending.
  return new Promise((resolve, reject) => {
    const port = (server.address() as AddressInfo).port;
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => { body += c.toString(); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}

describe('prefix then gate, over HTTP', () => {
  it('a prefixed path reaches the gate as the stripped path, and is answered like the unprefixed one', async () => {
    const plain = await get('/api/public/summary');
    const prefixed = await get('/t/energy/api/public/summary');
    expect(prefixed.status).toBe(plain.status);
    expect(seen.slice(-2)).toEqual(['/api/public/summary', '/api/public/summary']);
  });
  it('the default topic prefixed and unprefixed give the same answer', async () => {
    const a = await get('/api/health');
    const b = await get('/t/ai-policy/api/health');
    expect(b).toEqual(a);
  });
  it('a prefixed private path is gated exactly like the unprefixed one', async () => {
    const plain = await get('/api/admin/health');
    const prefixed = await get('/t/energy/api/admin/health');
    expect(prefixed.status).toBe(plain.status);
    expect(prefixed.status).not.toBe(200);
  });
  it('the public prefix does not launder a dot-segment path into a public one', async () => {
    const plain = await get('/api/public/../admin/health');
    const prefixed = await get('/t/energy/api/public/../admin/health');
    expect(prefixed.status).toBe(plain.status);
    expect(prefixed.status).not.toBe(200);
  });
  it('a host-like remainder is refused, never read as a protocol-relative URL', async () => {
    const r = await get('/t/energy//evil.example/api/public/summary');
    expect(r.status).toBe(404);
  });
  for (const bad of ['/t/nope/x', '/t//x', '/t/%2e%2e/x', '/t/ENERGY/x', '/t/constructor/x', '/t/api/x']) {
    it(`${bad} is 404 with the fixed body`, async () => {
      const r = await get(bad);
      expect(r.status).toBe(404);
      expect(JSON.parse(r.body)).toEqual({ error: 'Unknown topic' });
    });
  }
});
