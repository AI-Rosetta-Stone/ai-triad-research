// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/677 item 3 (t/574 §3, SO t/579): a flight-recorder dump belongs to the session that uploaded it, and anonymous
// uploads are capped. Through the real POST /api/flight-recorder/dump and GET download-merged routes, the real
// writeDump/readMergedDump and dump index, under real request contexts. Only the storage mode, the user-content backend
// (an in-memory map) and the quota lookup are stubbed.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), STORAGE_MODE: 'github-api' }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    readFile: async (p: string) => h.files.get(p.replace(/\\/g, '/')) ?? null,
    writeFile: async (p: string, c: string) => { h.files.set(p.replace(/\\/g, '/'), c); },
    deleteFile: async (p: string) => { h.files.delete(p.replace(/\\/g, '/')); },
  }),
}));
vi.mock('../security/quotas.js', () => ({ getQuotaLimits: () => ({ maxChats: 10, maxDebates: 15, maxOpEds: 5, maxBriefExports: 3 }) }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), fr: l(), ai: l(), security: l(), storage: l() }, getRequestId: () => 'req-t677' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerDiagnosticsRoutes } from '../routes/diagnostics.js';
import { runWithUser } from '../security/userContext.js';
import { ANON_DUMP_MAX_BYTES, ANON_DUMPS_PER_SESSION_PER_HOUR } from '../routes/frDumpAccess.js';

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerDiagnosticsRoutes(createRouter(routes), { serverRecorder: { buildDump: () => ({ ndjson: '' }) } } as never);
const upload = routes.find(r => r.method === 'POST' && r.path === '/api/flight-recorder/dump')!.handler;
const download = routes.find(r => r.method === 'GET' && r.path === '/api/flight-recorder/download-merged/:dumpId')!.handler;

type User = { principalName: string; idp: string; storageUserId: string; isAnonymous: boolean; stableId?: string; anonymousSessionId?: string };
const ALICE: User = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false, stableId: 'github:2' };
const BOB: User = { principalName: 'bob', idp: 'github', storageUserId: 'bob', isAnonymous: false, stableId: 'github:3' };
const ADMIN: User = { principalName: 'root', idp: 'github', storageUserId: 'root', isAnonymous: false, stableId: 'github:1' };
const anon = (n: number): User => ({ principalName: '_local', idp: '', storageUserId: `anon-${n}`, isAnonymous: true, anonymousSessionId: `s${n}` });

const DUMP = [JSON.stringify({ _type: 'header', timestamp: '2026-12-01T00:00:00Z', uptime_ms: 1 }), JSON.stringify({ _type: 'event', type: 'x', _wall: 1 })].join('\n');

function res(): { r: ServerResponse; out: { status?: number; text?: string } } {
  const out: { status?: number; text?: string } = {};
  const r = {
    writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t; }, setHeader: () => {},
    writableEnded: false, headersSent: false,
  } as unknown as ServerResponse;
  return { r, out };
}
let ip = 0;
async function post(user: User, dumpId: string, ndjson = DUMP): Promise<number> {
  const { r, out } = res();
  const req = { url: '/api/flight-recorder/dump', method: 'POST', headers: {}, socket: { remoteAddress: `198.51.100.${(ip % 250) + 1}` } } as unknown as IncomingMessage;
  await runWithUser(user, () => upload(req, r, { ndjson, dumpId }));
  return out.status ?? 200;
}
async function get(user: User, dumpId: string): Promise<number> {
  const { r, out } = res();
  const req = { url: `/api/flight-recorder/download-merged/${dumpId}`, method: 'GET', headers: {} } as unknown as IncomingMessage;
  await runWithUser(user, () => download(req, r, null));
  return out.status ?? 200;
}

const saved = process.env.ADMIN_USERS;
beforeEach(() => { h.files.clear(); ip++; process.env.ADMIN_USERS = 'github:1'; });
afterAll(() => { if (saved === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = saved; });

describe('t/677 item 3: a dump belongs to the session that uploaded it', () => {
  it('the uploader downloads it; another signed-in user gets the same 404 as a missing dump; an admin may read it', async () => {
    expect(await post(ALICE, 'dump-a1')).toBe(200);
    expect(await get(ALICE, 'dump-a1')).toBe(200);
    expect(await get(BOB, 'dump-a1')).toBe(404);
    expect(await get(BOB, 'no-such-dump')).toBe(404); // indistinguishable from the foreign one
    expect(await get(ADMIN, 'dump-a1')).toBe(200);
  });

  it("another session can't overwrite a dumpId it doesn't own (409); the owner can re-upload", async () => {
    expect(await post(ALICE, 'dump-a2')).toBe(200);
    expect(await post(BOB, 'dump-a2')).toBe(409);
    expect(await post(ALICE, 'dump-a2')).toBe(200);
  });

  it('a dump written before t/677 (no owner recorded) stays readable by its dumpId', async () => {
    // Learn the real dump directory from one routed upload, then place a client dump there with no index entry,
    // as a pre-t/677 write would have left it.
    expect(await post(ALICE, 'probe-layout')).toBe(200);
    const dir = [...h.files.keys()].find(k => k.endsWith('client-probe-layout.jsonl'))!.replace(/client-probe-layout\.jsonl$/, '');
    h.files.set(`${dir}client-legacy-2.jsonl`, DUMP);
    expect(await get(BOB, 'legacy-2')).toBe(200);
  });
});

describe('t/677 item 3: anonymous uploads are capped', () => {
  it('over the size cap: 413, nothing stored', async () => {
    const big = DUMP + '\n' + 'x'.repeat(ANON_DUMP_MAX_BYTES);
    expect(await post(anon(1), 'anon-big', big)).toBe(413);
    expect([...h.files.keys()].some(k => k.includes('anon-big'))).toBe(false);
  });

  it(`more than ${ANON_DUMPS_PER_SESSION_PER_HOUR} dumps an hour from one anonymous session: 429`, async () => {
    for (let i = 0; i < ANON_DUMPS_PER_SESSION_PER_HOUR; i++) expect(await post(anon(2), `anon-c${i}`)).toBe(200);
    expect(await post(anon(2), 'anon-c-over')).toBe(429);
  });

  it('signed-in uploads are not capped by the anonymous limits', async () => {
    const big = DUMP + '\n' + 'x'.repeat(ANON_DUMP_MAX_BYTES);
    expect(await post(ALICE, 'alice-big', big)).toBe(200);
  });
});
