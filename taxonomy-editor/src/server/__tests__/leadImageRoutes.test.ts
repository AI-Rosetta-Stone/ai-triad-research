// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2247: the three same-origin reads of a debate's stored lead image. Each route decides who may read; the rest is shared.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({
  anonymous: false,
  session: null as Record<string, unknown> | null,
  sessionThrows: false,
  share: null as Record<string, unknown> | null,
  shareThrows: false,
  communityItem: null as Record<string, unknown> | null,
  communityThrows: false,
  rateAllowed: true,
  loaderResult: null as { bytes: Uint8Array; contentType: string; sha256: string } | null,
  loaderThrows: null as Error | null,
  recorded: [] as unknown[],
  ownLoader: vi.fn(), shareLoader: vi.fn(), communityLoader: vi.fn(),
}));

vi.mock('../security/userContext.js', () => ({ isAnonymousUser: () => h.anonymous }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: () => ({ allowed: h.rateAllowed, retryAfterMs: 1000 }) }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: unknown) => h.recorded.push(e) }) }));
vi.mock('../storage/fileIO.js', () => ({ loadDebateSession: async () => { if (h.sessionThrows || !h.session) throw new Error('Debate not found: SECRET-PATH'); return h.session; } }));
vi.mock('../community/community.js', () => ({ loadCommunityItem: async () => { if (h.communityThrows) throw new Error('boom'); return h.communityItem; } }));
vi.mock('../debateShareStore.js', () => ({ loadShare: async () => { if (h.shareThrows) throw new Error('boom'); return h.share; } }));
vi.mock('../storage/debateLeadImage.js', () => {
  const run = (spy: ReturnType<typeof vi.fn>) => async (...args: unknown[]) => { spy(...args); if (h.loaderThrows) throw h.loaderThrows; return h.loaderResult; };
  return { loadOwnDebateLeadImage: run(h.ownLoader), loadDebateLeadImageOfUser: run(h.shareLoader), loadCommunityDebateLeadImage: run(h.communityLoader) };
});

import { createRouter, type Handler } from '../httpKit.js';
import { registerLeadImageRoutes, withPublicLeadImage } from '../routes/leadImage.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type Res = ServerResponse & { statusCode: number; headers: Record<string, string>; body: Buffer | null };
function res(): Res {
  const r = { statusCode: 0, headers: {} as Record<string, string>, body: null as Buffer | null,
    writeHead(s: number, hd?: Record<string, string>) { r.statusCode = s; Object.assign(r.headers, hd ?? {}); return r; },
    end(b?: unknown) { r.body = b === undefined ? null : Buffer.isBuffer(b) ? b : Buffer.from(String(b)); return r; } };
  return r as unknown as Res;
}
const req = (url: string, headers: Record<string, string> = {}) => ({ url, method: 'GET', headers, socket: { remoteAddress: '10.0.0.1' } } as unknown as IncomingMessage);
function handler(path: string): Handler {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerLeadImageRoutes(createRouter(routes as never) as never, { topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
  return routes.find(r => r.method === 'GET' && r.path === path)!.handler;
}
async function call(path: string, url: string, headers: Record<string, string> = {}): Promise<Res> {
  const r = res(); await handler(path)(req(url, headers), r, undefined); return r;
}

const SHA = 'a'.repeat(64);
const BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const record = (debateId = 'debate-1', over: Record<string, unknown> = {}) => ({
  source: 'openverse', openverse_id: 'abc-123', title: 'Policy workshop', creator: 'A. Photographer', creator_url: 'https://example.org/u/ap',
  license: 'by-sa', license_version: '4.0', license_url: 'https://creativecommons.org/licenses/by-sa/4.0/', landing_url: 'https://example.org/photo/1',
  query: 'ai governance', matched_terms: ['governance', 'ai'], alt: 'People at a workshop', content_type: 'image/jpeg', bytes: BYTES.length, width: 1600, height: 900,
  sha256: SHA, blob_key: `debate-${debateId}.lead.jpg`, stored_at: '2026-12-16T01:00:00.000Z', ...over,
});
const publicRecord = (debateId = 'debate-1') => { const { blob_key: _k, ...rest } = record(debateId); return rest; };

const OWNER = '/api/debates/:id/lead-image';
const SHARE = '/api/public/debate/:shareId/lead-image';
const COMMUNITY = '/api/community/debates/:id/lead-image';

beforeEach(() => {
  h.anonymous = false; h.session = { id: 'debate-1', lead_image: record() }; h.sessionThrows = false;
  h.share = { id: 'share1', debateId: 'debate-1', userId: 'alice', snapshot: { lead_image: publicRecord() } }; h.shareThrows = false;
  h.communityItem = { id: 'debate-1', lead_image: record() }; h.communityThrows = false;
  h.rateAllowed = true; h.loaderResult = { bytes: BYTES, contentType: 'image/jpeg', sha256: SHA }; h.loaderThrows = null; h.recorded.length = 0;
  h.ownLoader.mockClear(); h.shareLoader.mockClear(); h.communityLoader.mockClear();
});

const NOT_FOUND = { error: 'Not found' };
const expectFixed404 = (r: Res) => { expect(r.statusCode).toBe(404); expect(JSON.parse(r.body!.toString())).toEqual(NOT_FOUND); expect(r.headers['Cache-Control']).toBe('no-store'); };

describe('GET /api/debates/:id/lead-image (the owner)', () => {
  it('serves the stored copy: the record\'s content type, nosniff, private cache, the sha256 ETag, no cookie', async () => {
    const r = await call(OWNER, '/api/debates/debate-1/lead-image');
    expect(r.statusCode).toBe(200);
    expect(r.headers['Content-Type']).toBe('image/jpeg');
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(r.headers['Cache-Control']).toBe('private, no-cache');
    expect(r.headers.ETag).toBe(`"${SHA}"`);
    expect(Object.keys(r.headers).map(k => k.toLowerCase())).not.toContain('set-cookie');
    expect(r.body!.equals(Buffer.from(BYTES))).toBe(true);
    expect(h.ownLoader).toHaveBeenCalledTimes(1);
    expect(h.ownLoader.mock.calls[0][0]).toBe('debate-1');
  });

  it('a request that names the digest gets the long immutable private cache', async () => {
    const r = await call(OWNER, `/api/debates/debate-1/lead-image?v=${SHA}`);
    expect(r.headers['Cache-Control']).toBe('private, max-age=31536000, immutable');
  });

  it('If-None-Match with the ETag is a 304', async () => {
    const r = await call(OWNER, '/api/debates/debate-1/lead-image', { 'if-none-match': `"${SHA}"` });
    expect(r.statusCode).toBe(304);
  });

  it('an anonymous session is the fixed 404 and nothing is read', async () => {
    h.anonymous = true;
    expectFixed404(await call(OWNER, '/api/debates/debate-1/lead-image'));
    expect(h.ownLoader).not.toHaveBeenCalled();
  });

  it('a debate the caller cannot load is the same fixed 404, and the error text (a path) never reaches the body', async () => {
    h.sessionThrows = true;
    const r = await call(OWNER, '/api/debates/debate-1/lead-image');
    expectFixed404(r);
    expect(r.body!.toString()).not.toMatch(/SECRET-PATH|debate-1/);
    expect(h.ownLoader).not.toHaveBeenCalled();
  });

  it.each([
    ['no lead_image', undefined],
    ['a record that names another debate\'s key', record('debate-1', { blob_key: 'debate-other.lead.jpg' })],
    ['an NC licence', record('debate-1', { license: 'by-nc' })],
    ['a content type outside the list', record('debate-1', { content_type: 'image/svg+xml' })],
    ['a string instead of a record', 'debate-1.lead.jpg'],
  ])('%s is the fixed 404 and the loader is never asked', async (_n, raw) => {
    h.session = { id: 'debate-1', lead_image: raw };
    expectFixed404(await call(OWNER, '/api/debates/debate-1/lead-image'));
    expect(h.ownLoader).not.toHaveBeenCalled();
  });

  it('a missing stored copy (null) is the fixed 404, and a warn names it', async () => {
    h.loaderResult = null;
    expectFixed404(await call(OWNER, '/api/debates/debate-1/lead-image'));
    expect(JSON.stringify(h.recorded)).toContain('copy_missing');
  });

  it('a record that is present but invalid warns; an absent record is the common case and writes no line', async () => {
    h.session = { id: 'debate-1', lead_image: { ...record(), license: 'by-nc' } };
    expectFixed404(await call(OWNER, '/api/debates/debate-1/lead-image'));
    expect(JSON.stringify(h.recorded)).toContain('record_invalid');
    h.recorded.length = 0;
    h.session = { id: 'debate-1' };
    expectFixed404(await call(OWNER, '/api/debates/debate-1/lead-image'));
    expect(h.recorded).toEqual([]);
  });

  it('a damaged copy (the loader throws) is the fixed 404; the recorder gets the error CODE only', async () => {
    h.loaderThrows = Object.assign(new Error('the stored copy at /data/users/alice/debates/debate-1.lead.jpg does not match'), { code: 'lead_image_sha' });
    const r = await call(OWNER, '/api/debates/debate-1/lead-image');
    expectFixed404(r);
    expect(r.body!.toString()).not.toContain('/data/');
    const line = JSON.stringify(h.recorded);
    expect(line).toContain('lead_image_sha');
    expect(line).not.toMatch(/\/data\/|alice/);
  });
});

describe('GET /api/public/debate/:shareId/lead-image (a public share)', () => {
  it('serves with PUBLIC cache and noindex; the loader gets the share owner, the debate and the snapshot\'s own digest', async () => {
    const r = await call(SHARE, '/api/public/debate/share1/lead-image');
    expect(r.statusCode).toBe(200);
    expect(r.headers['Cache-Control']).toBe('public, no-cache');
    expect(r.headers['X-Robots-Tag']).toBe('noindex');
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(h.shareLoader).toHaveBeenCalledTimes(1);
    const [userId, debateId, li] = h.shareLoader.mock.calls[0];
    expect(userId).toBe('alice');
    expect(debateId).toBe('debate-1');
    expect(li.sha256).toBe(SHA); // the stored copy is checked against what the SHARE recorded, so a changed image is never served under an old share
    expect(li.blob_key).toBe('debate-debate-1.lead.jpg');
  });

  it('a long cache only when the URL names the digest', async () => {
    const r = await call(SHARE, `/api/public/debate/share1/lead-image?v=${SHA}`);
    expect(r.headers['Cache-Control']).toBe('public, max-age=3600'); // a revoked share must not outlive an hour in a cache (t/2296 item 7)
  });

  it('an unknown, expired or revoked share (loadShare null) is the fixed 404 with noindex', async () => {
    h.share = null;
    const r = await call(SHARE, '/api/public/debate/nope/lead-image');
    expectFixed404(r);
    expect(r.headers['X-Robots-Tag']).toBe('noindex');
    expect(r.body!.toString()).not.toContain('nope');
  });

  it('a share whose snapshot has no lead_image is the fixed 404', async () => {
    h.share = { id: 'share1', debateId: 'debate-1', userId: 'alice', snapshot: {} };
    expectFixed404(await call(SHARE, '/api/public/debate/share1/lead-image'));
    expect(h.shareLoader).not.toHaveBeenCalled();
  });

  it('a share that cannot be read (an unsafe id, a storage error) is the fixed 404', async () => {
    h.shareThrows = true;
    expectFixed404(await call(SHARE, '/api/public/debate/..%2F..%2Fx/lead-image'));
  });

  it('a stored copy that does not match the share\'s digest (the loader refuses) is the fixed 404', async () => {
    h.loaderThrows = Object.assign(new Error('x'), { code: 'lead_image_sha' });
    expectFixed404(await call(SHARE, '/api/public/debate/share1/lead-image'));
  });

  it('a snapshot record that fails validation for this debate is the fixed 404 and the loader is never asked', async () => {
    h.share = { id: 'share1', debateId: 'debate-1', userId: 'alice', snapshot: { lead_image: { ...publicRecord(), license: 'by-nc' } } };
    expectFixed404(await call(SHARE, '/api/public/debate/share1/lead-image'));
    expect(h.shareLoader).not.toHaveBeenCalled();
  });

  it('the share read\'s rate limit applies: 429 with noindex and no-store', async () => {
    h.rateAllowed = false;
    const r = await call(SHARE, '/api/public/debate/share1/lead-image');
    expect(r.statusCode).toBe(429);
    expect(r.headers['X-Robots-Tag']).toBe('noindex');
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(h.shareLoader).not.toHaveBeenCalled();
  });
});

describe('GET /api/community/debates/:id/lead-image (a published debate)', () => {
  it('serves with PUBLIC cache; the loader gets the debate id', async () => {
    const r = await call(COMMUNITY, '/api/community/debates/debate-1/lead-image');
    expect(r.statusCode).toBe(200);
    expect(r.headers['Cache-Control']).toBe('public, no-cache');
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(h.communityLoader.mock.calls[0][0]).toBe('debate-1');
  });

  it.each([
    ['no such community item', null],
    ['an item with no lead_image', { id: 'debate-1' }],
    ['an item whose record names another debate\'s key', { id: 'debate-1', lead_image: record('debate-1', { blob_key: 'debate-other.lead.jpg' }) }],
  ])('%s is the fixed 404', async (_n, item) => {
    h.communityItem = item as Record<string, unknown> | null;
    expectFixed404(await call(COMMUNITY, '/api/community/debates/debate-1/lead-image'));
    expect(h.communityLoader).not.toHaveBeenCalled();
  });

  it('an item as loadCommunityItem returns it (public record, no blob_key) still serves its bytes, loaded under the debate\'s own key (t/2244)', async () => {
    h.communityItem = { id: 'debate-1', lead_image: publicRecord() };
    const r = await call(COMMUNITY, '/api/community/debates/debate-1/lead-image');
    expect(r.statusCode).toBe(200);
    expect(h.communityLoader.mock.calls[0][1]).toMatchObject({ blob_key: 'debate-debate-1.lead.jpg' });
  });

  it('a community read that throws is the fixed 404', async () => {
    h.communityThrows = true;
    expectFixed404(await call(COMMUNITY, '/api/community/debates/debate-1/lead-image'));
  });

  it('a missing or damaged stored copy is the fixed 404', async () => {
    h.loaderResult = null;
    expectFixed404(await call(COMMUNITY, '/api/community/debates/debate-1/lead-image'));
    h.loaderResult = { bytes: BYTES, contentType: 'image/jpeg', sha256: SHA };
    h.loaderThrows = Object.assign(new Error('x'), { code: 'lead_image_type' });
    expectFixed404(await call(COMMUNITY, '/api/community/debates/debate-1/lead-image'));
  });
});

describe('withPublicLeadImage (the community debate read)', () => {
  it('replaces a valid lead_image with its public record: every field but blob_key, and the rest of the item untouched', () => {
    const item = { id: 'debate-1', title: 'T', lead_image: record() };
    const out = withPublicLeadImage(item, 'debate-1') as Record<string, unknown>;
    expect(out.lead_image).toEqual(publicRecord());
    expect(out.lead_image).not.toHaveProperty('blob_key');
    expect(out.title).toBe('T');
    expect(item.lead_image.blob_key).toBe('debate-debate-1.lead.jpg'); // the input is not mutated
  });

  it('a record that is already public (no blob_key, as loadCommunityItem returns it) is kept, and gets no blob_key (t/2244)', () => {
    const out = withPublicLeadImage({ id: 'debate-1', lead_image: publicRecord() }, 'debate-1') as Record<string, unknown>;
    expect(out.lead_image).toEqual(publicRecord());
    expect(JSON.stringify(out)).not.toContain('blob_key');
  });

  it('a public record with a bad content_type, or for another licence, is still dropped', () => {
    expect(withPublicLeadImage({ id: 'debate-1', lead_image: { ...publicRecord(), content_type: 'image/gif' } }, 'debate-1')).not.toHaveProperty('lead_image');
    expect(withPublicLeadImage({ id: 'debate-1', lead_image: { ...publicRecord(), license: 'by-nc' } }, 'debate-1')).not.toHaveProperty('lead_image');
  });

  it.each([
    ['the key of another debate', record('debate-1', { blob_key: 'debate-other.lead.jpg' })],
    ['an NC licence', record('debate-1', { license: 'by-nc' })],
    ['a string', 'debate-1.lead.jpg'],
  ])('a lead_image with %s is dropped', (_n, raw) => {
    const out = withPublicLeadImage({ id: 'debate-1', lead_image: raw }, 'debate-1') as Record<string, unknown>;
    expect(out).not.toHaveProperty('lead_image');
    expect(out.id).toBe('debate-1');
  });

  it('an item with no lead_image, and a non-object, come back as they are', () => {
    const item = { id: 'debate-1' };
    expect(withPublicLeadImage(item, 'debate-1')).toBe(item);
    expect(withPublicLeadImage(null, 'debate-1')).toBeNull();
    expect(withPublicLeadImage('x', 'debate-1')).toBe('x');
  });
});
