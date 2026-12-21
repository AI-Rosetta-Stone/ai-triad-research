// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2397 step 2 (server half): the ROUTE-level contract. GET /api/community/debates/:id, with the real loader and an in-memory store, serves the public
// shape of every server-owned debate field, and the lead-image URL a community reader must use (`/api/community/debates/:id/lead-image`, t/2244) is a
// registered route. The renderer bridge half (the URL the bridge builds) is Rosetta Stone's to pin against the same two paths.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const files = new Map<string, string>();
const normalize = (p: string) => p.replace(/\\/g, '/');

vi.mock('../storage/fileIO.js', () => ({
  getUserContentBackend: () => ({
    readFile: async (p: string) => files.get(normalize(p)) ?? null,
    writeFile: async (p: string, c: string) => { files.set(normalize(p), c); },
    listDirectory: async () => [],
  }),
  assertSafeId: (id: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe id: ${id}`); },
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../community/communityOpedShares.js', () => ({ revokeCommunityOpedShare: vi.fn(), getCommunityOpedShareEntry: vi.fn() }));
vi.mock('../storage/communityOpedShareStore.js', () => ({ deletePublicCommunityOpEd: vi.fn() }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: vi.fn(() => ({ allowed: true, retryAfterMs: 0 })) }));
vi.mock('../security/userContext.js', () => ({
  getStorageUserId: () => 'user-1', isAnonymousUser: () => true, getStableId: () => 'github:someone', isAuthDisabledMode: () => false,
}));
vi.mock('../security/rateLimitResponse.js', () => ({ rateLimitResponseBody: () => ({ error: 'rate_limited', retryAfter: 1 }) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../logger.js', () => ({
  log: { api: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } },
  getRequestId: () => 'test-req', getRequestContext: () => undefined,
}));

import { registerCommunityRoutes } from '../routes/community.js';
import { registerLeadImageRoutes } from '../routes/leadImage.js';
import type { ServerCtx } from '../routes/context.js';
import { SERVER_OWNED_DEBATE_FIELDS } from '../../../../lib/debate/serverOwnedFields.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
const router = { get: reg('GET'), put: reg('PUT'), post: reg('POST'), patch: reg('PATCH'), del: reg('DELETE') };
registerCommunityRoutes(router as never, { getGithubBackend: () => null, topic: { current: async () => BUILTIN_AI_CONTEXT } } as unknown as ServerCtx);
registerLeadImageRoutes(router as never, { topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);

function fakeRes() {
  const res: Record<string, unknown> = {
    writableEnded: false, headersSent: false, _status: 200, _body: Buffer.alloc(0),
    writeHead: vi.fn((c: number) => { res._status = c; res.headersSent = true; }),
    end: vi.fn((b?: unknown) => { res._body = b === undefined ? Buffer.alloc(0) : Buffer.isBuffer(b) ? b : Buffer.from(String(b)); res.writableEnded = true; }),
    setHeader: vi.fn(), getHeader: vi.fn(), removeHeader: vi.fn(), hasHeader: vi.fn(() => false),
  };
  return res as unknown as ServerResponse & { _status: number; _body: Buffer };
}

const ID = '9';
const lead = {
  source: 'openverse', openverse_id: 'abc-123', title: 'Policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap',
  license: 'by-sa', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/', landing_url: 'https://example.org/photo/1',
  query: 'ai governance', matched_terms: ['governance'], alt: 'People at a workshop', content_type: 'image/jpeg', bytes: 1234, width: 1600, height: 900,
  sha256: 'a'.repeat(64), blob_key: `debate-${ID}.lead.jpg`, stored_at: '2026-12-16T01:00:00.000Z',
};

beforeEach(() => {
  files.clear();
  files.set(`/data/community/debates/debate-${ID}.json`, JSON.stringify({
    id: ID, title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [], topic: { original: 'Q', final: 'Q' },
    lead_image: lead, lead_image_attempt: { outcome: 'PRIVATE_LEAD_ATTEMPT' },
    round_titles: { model: 'PRIVATE_ROUND_MODEL', generated_at: 'PRIVATE_AT', items: [{ entry_id: 's1', round: 1, title: 'Early lever' }] },
    round_titles_attempt: { outcome: 'PRIVATE_ROUND_ATTEMPT' },
    community_metadata: { submitted_by_display: 'Contributor-abcd1234', approved_at: 'x', original_id: 'private-uuid' },
  }));
});

describe('GET /api/community/debates/:id serves the server-owned fields publicly (t/2397 step 2)', () => {
  it('the HTTP body carries lead_image without blob_key and round_titles as items, and none of the never-public fields', async () => {
    const res = fakeRes();
    await handlers['GET /api/community/debates/:id']({ url: `/api/community/debates/${ID}`, method: 'GET', headers: {} } as unknown as IncomingMessage, res);
    expect(res._status, res._body.toString('utf8').slice(0, 300)).toBe(200);
    const text = res._body.toString('utf8');
    const body = JSON.parse(text) as Record<string, unknown>;
    const { blob_key: _k, ...publicLead } = lead;
    expect(body.lead_image).toEqual(publicLead);
    expect(body.round_titles).toEqual({ items: [{ entry_id: 's1', round: 1, title: 'Early lever' }] });
    expect(body).not.toHaveProperty('lead_image_attempt');
    expect(body).not.toHaveProperty('round_titles_attempt');
    expect(text).not.toMatch(/PRIVATE_|blob_key|private-uuid/);
    expect(SERVER_OWNED_DEBATE_FIELDS).toHaveLength(4);
  });

  it('the community lead-image URL a reader must use is a registered route (the bridge builds /api/community/debates/<id>/lead-image)', () => {
    expect(handlers['GET /api/community/debates/:id/lead-image']).toBeTypeOf('function');
  });
});
