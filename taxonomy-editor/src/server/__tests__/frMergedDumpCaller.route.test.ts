// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/899 (Quality p/17#92): GET /api/flight-recorder/download-merged/:dumpId through the real route and the real
// readMergedDump, in github-api mode, under real request contexts. A signed-in user without a session branch (the
// t/898 case: the server half is omitted) gets reason 'no-session-branch' and the downloader in server_source.requested_by; an
// anonymous visitor gets 'anonymous-session' and idp 'anonymous'. Only the storage mode, the dump backend (an in-memory
// map holding one client dump) and the quota lookup are stubbed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const DUMP_ID = '0f8fad5b-d9cb-469f-a165-8c7c0e2c1a99';
const h = vi.hoisted(() => ({ files: new Map<string, string>() }));

vi.mock('../config.js', async (orig) => ({ ...(await orig<typeof import('../config.js')>()), STORAGE_MODE: 'github-api' }));
vi.mock('../storage/fileIO.js', async (orig) => ({
  ...(await orig<typeof import('../storage/fileIO.js')>()),
  getUserContentBackend: () => ({
    readFile: async (p: string) => {
      for (const [k, v] of h.files) if (p.replace(/\\/g, '/').endsWith(k)) return v;
      return null;
    },
    writeFile: async () => {},
  }),
}));
vi.mock('../security/quotas.js', () => ({
  getQuotaLimits: () => ({ maxChats: 10, maxDebates: 15, maxOpEds: 5, maxBriefExports: 3 }),
}));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), fr: l(), ai: l(), security: l(), storage: l() }, getRequestId: () => 'req-t899', getRequestTopicId: () => 'ai-policy' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }), setGlobalRecorder: vi.fn() }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerDiagnosticsRoutes } from '../routes/diagnostics.js';
import { runWithUser } from '../security/userContext.js';

const routes: Array<{ method: string; path: string; handler: Handler }> = [];
registerDiagnosticsRoutes(createRouter(routes), { defaultTopicId: 'ai-policy' } as never);
const downloadMerged = routes.find(r => r.method === 'GET' && r.path === '/api/flight-recorder/download-merged/:dumpId')!.handler;

const GOOGLE = { principalName: 'someone@example.com', idp: 'google', storageUserId: 'someone+example.com', isAnonymous: false };
const ANON = { principalName: '_local', idp: '', storageUserId: 'anon-1', isAnonymous: true, anonymousSessionId: 'x' };

async function getMergedHeader(user: typeof GOOGLE | typeof ANON): Promise<{ status: number; header: Record<string, unknown>; text: string }> {
  const out: { status?: number; text?: string } = {};
  const res = {
    writeHead: (s: number) => { out.status = s; }, end: (t?: string) => { out.text = t; },
    setHeader: () => {}, writableEnded: false, headersSent: false,
  } as unknown as ServerResponse;
  const url = `/api/flight-recorder/download-merged/${DUMP_ID}`;
  const req = { url, headers: {}, method: 'GET', params: { dumpId: DUMP_ID } } as unknown as IncomingMessage;
  await runWithUser(user, () => downloadMerged(req, res, null)); // no session branch is set: includeServer is false
  const text = out.text ?? '';
  return { status: out.status ?? 200, header: JSON.parse(text.split('\n')[0] || '{}'), text };
}

const saved = process.env.ADMIN_USERS;
beforeEach(() => {
  process.env.ADMIN_USERS = 'github:1';
  h.files.clear();
  h.files.set(`client-${DUMP_ID}.jsonl`, [
    JSON.stringify({ _type: 'header', timestamp: '2026-11-30T00:00:00Z', uptime_ms: 1 }),
    JSON.stringify({ _type: 'event', type: 'x', _wall: 1 }),
  ].join('\n'));
  // A server dump exists too: the route must not read it for a caller without a session branch.
  h.files.set(`server-${DUMP_ID}.jsonl`, JSON.stringify({ _type: 'header', timestamp: '2026-11-30T00:00:00Z' }));
});
afterEach(() => { if (saved === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = saved; });

describe('t/899: download-merged through the real route and readMergedDump (github-api, no session branch)', () => {
  it("signed-in Google user (the t/898 case): reason 'no-session-branch' and the downloader in server_source.requested_by", async () => {
    const { status, header, text } = await getMergedHeader(GOOGLE);
    expect(status).toBe(200);
    expect(header.server_source).toEqual({
      attempted: false,
      reason: 'no-session-branch',
      requested_by: {
        auth: { in_request: true, idp: 'google', has_stable_id: false, is_admin: false, has_session_branch: false },
        quota: { tier: 'default' },
      },
    });
    expect(text).not.toContain('someone'); // no principal or storage id anywhere in the merged dump
  });

  it("anonymous visitor: reason 'anonymous-session' and idp 'anonymous'", async () => {
    const { status, header } = await getMergedHeader(ANON);
    expect(status).toBe(200);
    const src = header.server_source as { reason: string; requested_by: { auth: { idp: string } } };
    expect(src.reason).toBe('anonymous-session');
    expect(src.requested_by.auth.idp).toBe('anonymous');
  });
});
