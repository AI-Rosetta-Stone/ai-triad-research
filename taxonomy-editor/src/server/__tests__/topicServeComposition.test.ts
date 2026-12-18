// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S3-3 (the '6a' in-process server test of t/2177#34): a site with the default topic plus one fixture topic, over real HTTP and a real WebSocket.
// server.ts is a script (it listens at import), so this composes the REAL units the way handleRequest and the upgrade handler compose them, the way
// topicPrefixHttp.test.ts does: parseTopicPrefix at the top, then serveStatic over a temp static dir, a stand-in for the API router that records the
// path it is given, and the real eventHub behind a real `ws` server. It proves (1) the shell on /t/<id>/debate and /t/<id>/share/pov/<node> is the same
// html as /, (2) an unknown topic is 404 JSON, (3) /t/<id>/api/... reaches the API as the stripped path, (4) an events socket on /t/<id>/ gets only its
// topic's events. It proves NO data difference between topics (a second topic's data still equals the default's until F3, t/2170).

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import type { AddressInfo } from 'net';
import { WebSocketServer, WebSocket } from 'ws';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l(), storage: l() } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { parseTopicPrefix, topicIdForRequest, UNKNOWN_TOPIC_BODY } from '../topicPrefix.js';
import { serveStatic } from '../staticServe.js';
import { createEventHub, type EventSocket } from '../eventHub.js';

const DEFAULT_ID = 'ai-policy';
const TOPICS = new Set([DEFAULT_ID, 'energy']);
const SHELL = '<!doctype html><title>shell</title><div id="root"></div>';

let server: http.Server;
let wss: WebSocketServer;
let staticDir = '';
const apiSeen: string[] = [];
const hub = createEventHub<EventSocket>();

beforeAll(async () => {
  staticDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'topic-serve-')));
  fs.writeFileSync(path.join(staticDir, 'index.html'), SHELL);
  server = http.createServer((req, res) => {
    const prefix = parseTopicPrefix(req.url ?? '/', { has: (id) => TOPICS.has(id) });
    if (prefix.kind === 'refused') { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(UNKNOWN_TOPIC_BODY)); return; }
    req.url = prefix.url;
    if ((req.url ?? '').startsWith('/api/')) { apiSeen.push(req.url ?? ''); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ topic: topicIdForRequest(prefix, DEFAULT_ID) })); return; }
    if (serveStatic(req, res, staticDir)) return;
    res.writeHead(404); res.end('not found');
  });
  wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const prefix = parseTopicPrefix(req.url ?? '/', { has: (id) => TOPICS.has(id) });
    if (prefix.kind === 'refused') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    req.url = prefix.url;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const remove = hub.add(ws as unknown as EventSocket, topicIdForRequest(prefix, DEFAULT_ID), null);
      ws.on('close', remove);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterAll(async () => {
  for (const c of wss.clients) c.terminate();
  await new Promise<void>((r) => wss.close(() => r()));
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(staticDir, { recursive: true, force: true });
});

const port = (): number => (server.address() as AddressInfo).port;

function get(p: string): Promise<{ status: number; type: string; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: port(), path: p }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => { body += c.toString(); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body }));
    }).on('error', reject);
  });
}

describe('the topic prefix over real HTTP (t/2177 S3-3)', () => {
  it('(1) the shell on a topic page and a topic share page is the same html as /', async () => {
    const root = await get('/');
    expect(root.status).toBe(200);
    expect(root.body).toBe(SHELL);
    for (const p of ['/t/energy/debate', '/t/energy/share/pov/acc-desires-001', `/t/${DEFAULT_ID}/debate`]) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      expect(r.body, p).toBe(root.body);
    }
  });

  it('(2) an unknown topic id is 404 with a JSON body, for a page and for an api path', async () => {
    for (const p of ['/t/nope/debate', '/t/nope/api/health', '/t/Energy/debate']) {
      const r = await get(p);
      expect(r.status, p).toBe(404);
      expect(r.type, p).toContain('application/json');
      expect(JSON.parse(r.body)).toEqual(UNKNOWN_TOPIC_BODY);
    }
  });

  it('(3) /t/<id>/api/... reaches the API as the stripped path, tagged with its topic; the unprefixed path is the default topic', async () => {
    apiSeen.length = 0;
    const a = await get('/t/energy/api/debates?x=1');
    expect(a.status).toBe(200);
    expect(JSON.parse(a.body)).toEqual({ topic: 'energy' });
    const b = await get('/api/debates?x=1');
    expect(JSON.parse(b.body)).toEqual({ topic: DEFAULT_ID });
    expect(apiSeen).toEqual(['/api/debates?x=1', '/api/debates?x=1']);
  });
});

function open(p: string): Promise<{ ws: WebSocket; got: unknown[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port()}${p}`);
    const got: unknown[] = [];
    ws.on('message', (m) => got.push(JSON.parse(String(m))));
    ws.on('open', () => resolve({ ws, got }));
    ws.on('error', reject);
  });
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 80));

describe('an events socket on a topic prefix (t/2177 S3-3, S3-2)', () => {
  it('(4) gets only its own topic\'s events, and a socket with no prefix is the default topic\'s', async () => {
    const energy = await open('/t/energy/ws/events');
    const dflt = await open('/ws/events');
    const prefixedDefault = await open(`/t/${DEFAULT_ID}/ws/events`);
    await settle();
    hub.broadcast('energy', 'focus-node', { id: 'e1' });
    hub.broadcast(DEFAULT_ID, 'focus-node', { id: 'd1' });
    await settle();
    expect(energy.got).toEqual([{ type: 'focus-node', data: { id: 'e1' }, topic: 'energy' }]);
    expect(dflt.got).toEqual([{ type: 'focus-node', data: { id: 'd1' }, topic: DEFAULT_ID }]);
    expect(prefixedDefault.got).toEqual(dflt.got);
    for (const c of [energy, dflt, prefixedDefault]) c.ws.close();
  });

  it('an events upgrade on an unknown topic is refused', async () => {
    await expect(open('/t/nope/ws/events')).rejects.toBeDefined();
  });
});
