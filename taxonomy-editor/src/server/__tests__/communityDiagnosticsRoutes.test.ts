// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3053: the two diagnostics reads (public for an approved debate, admin preview for a pending submission) and the submit acknowledgement pass-through.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { createRouter, type Handler } from '../httpKit.js';
import type { ServerCtx } from '../routes/context.js';

const h = vi.hoisted(() => ({ admin: false, published: null as string | null, pending: null as string | null, submitted: [] as unknown[][] }));

vi.mock('../community/communityDiagnosticsStore.js', () => ({
  readPublishedDiagnostics: async () => h.published,
  previewSubmissionDiagnostics: vi.fn(async () => h.pending),
}));
vi.mock('../community/community.js', async (orig) => ({
  ...(await orig<typeof import('../community/community.js')>()),
  isAdmin: () => h.admin,
  submitToCommunity: async (...args: unknown[]) => { h.submitted.push(args); return { submissionId: 's1', diagnostics_status: 'published' }; },
}));
vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), getStorageUserId: () => 'u1' }));

import { registerCommunityRoutes } from '../routes/community.js';
import { registerAdminRoutes } from '../routes/admin.js';

async function call(register: typeof registerCommunityRoutes, method: string, path: string, body?: unknown, ip = '192.0.2.1') {
  const routes: Array<{ method: string; path: string; handler: Handler }> = [];
  register(createRouter(routes), { topic: { current: async () => ({ id: 'ai-policy' }) }, getGithubBackend: () => null } as unknown as ServerCtx);
  const out = { status: 200, headers: {} as Record<string, string>, text: '' };
  const res = {
    writableEnded: false, headersSent: false,
    getHeader: () => undefined,
    setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; },
    writeHead(s: number, hs?: Record<string, string>) { out.status = s; this.headersSent = true; for (const [k, v] of Object.entries(hs ?? {})) out.headers[k.toLowerCase()] = v; },
    end(b?: string) { out.text = b ? String(b) : ''; this.writableEnded = true; },
  } as unknown as ServerResponse;
  const route = routes.find((r) => r.method === method && r.path === path)!;
  await route.handler({ url: path.replace(':id', 'x1'), method, headers: {}, socket: { remoteAddress: ip } } as unknown as IncomingMessage, res, body);
  return out;
}

const PUBLIC = '/api/community/debates/:id/diagnostics';
const PREVIEW = '/api/admin/submissions/:id/diagnostics';

describe('community debate diagnostics routes (t/3053)', () => {
  beforeEach(() => { h.admin = false; h.published = null; h.pending = null; h.submitted = []; });

  it('sends the stored text byte for byte', async () => {
    h.published = '{"entries": {},  "odd spacing": 1}';
    const out = await call(registerCommunityRoutes, 'GET', PUBLIC);
    expect(out.status).toBe(200);
    expect(out.text).toBe(h.published);
  });

  it('none published is its own 404', async () => {
    const out = await call(registerCommunityRoutes, 'GET', PUBLIC);
    expect(out.status).toBe(404);
    expect(JSON.parse(out.text).code).toBe('diagnostics_not_published');
  });

  it('limits one client before the read, and not another', async () => {
    h.published = '{}';
    let out = await call(registerCommunityRoutes, 'GET', PUBLIC, undefined, '192.0.2.50');
    for (let i = 0; i < 40 && out.status === 200; i++) out = await call(registerCommunityRoutes, 'GET', PUBLIC, undefined, '192.0.2.50');
    expect(out.status).toBe(429);
    expect(out.headers['retry-after']).toMatch(/^\d+$/);
    expect(JSON.parse(out.text).code).toBe('rate_limited');
    expect((await call(registerCommunityRoutes, 'GET', PUBLIC, undefined, '198.51.100.7')).status).toBe(200);
  });

  it('the pending preview refuses a non-admin, and answers an admin no-store', async () => {
    h.pending = '{"entries":{}}';
    expect((await call(registerAdminRoutes, 'GET', PREVIEW)).status).toBe(403);
    h.admin = true;
    const out = await call(registerAdminRoutes, 'GET', PREVIEW);
    expect(out.status).toBe(200);
    expect(out.text).toBe(h.pending);
    expect(out.headers['cache-control']).toBe('no-store');
  });

  it('submit passes the acknowledgement through and returns the whole result', async () => {
    const out = await call(registerCommunityRoutes, 'POST', '/api/community/submit', { type: 'debate', data: { id: 'd1' }, publishDiagnosticsAck: true });
    expect(h.submitted[0][4]).toEqual({ publishDiagnosticsAck: true });
    expect(JSON.parse(out.text)).toEqual({ submissionId: 's1', diagnostics_status: 'published' });
  });
});
