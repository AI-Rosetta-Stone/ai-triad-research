// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2247: the one response shape for a debate's lead image (the owner's read, a public share's, a community debate's).
import { describe, it, expect } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { sendLeadImage, sendLeadImageNotFound } from '../routes/leadImageServe.js';

const SHA = 'b'.repeat(64);
const BYTES = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const img = (over: Partial<{ contentType: 'image/jpeg' | 'image/png' | 'image/webp'; sha256: string }> = {}) => ({ bytes: BYTES, contentType: 'image/jpeg' as const, sha256: SHA, ...over });

type Res = ServerResponse & { statusCode: number; headers: Record<string, string>; body: Buffer | null; ended: boolean };
function res(): Res {
  const r = { statusCode: 0, headers: {} as Record<string, string>, body: null as Buffer | null, ended: false,
    writeHead(s: number, h?: Record<string, string>) { r.statusCode = s; Object.assign(r.headers, h ?? {}); return r; },
    end(b?: unknown) { r.body = b === undefined ? null : Buffer.isBuffer(b) ? b : Buffer.from(String(b)); r.ended = true; return r; } };
  return r as unknown as Res;
}
const req = (url = '/api/debates/d1/lead-image', headers: Record<string, string> = {}) => ({ url, method: 'GET', headers } as unknown as IncomingMessage);

describe('sendLeadImage: the response', () => {
  it('200 with the stored bytes, the content type of the RECORD, nosniff, a locked-down CSP, an ETag and a length, and no Content-Disposition', () => {
    const r = res(); sendLeadImage(req(), r, img(), 'private');
    expect(r.statusCode).toBe(200);
    expect(r.headers['Content-Type']).toBe('image/jpeg');
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(r.headers['Content-Security-Policy']).toBe("default-src 'none'; sandbox");
    expect(r.headers.ETag).toBe(`"${SHA}"`);
    expect(r.headers['Content-Length']).toBe(String(BYTES.length));
    expect(Object.keys(r.headers).map(k => k.toLowerCase())).not.toContain('content-disposition');
    expect(r.body!.equals(Buffer.from(BYTES))).toBe(true);
  });

  it.each(['image/jpeg', 'image/png', 'image/webp'] as const)('serves %s as that type', (ct) => {
    const r = res(); sendLeadImage(req(), r, img({ contentType: ct }), 'public');
    expect(r.headers['Content-Type']).toBe(ct);
  });

  it('extra headers (a share\'s noindex) are added and cannot be lost', () => {
    const r = res(); sendLeadImage(req(), r, img(), 'public', { 'X-Robots-Tag': 'noindex' });
    expect(r.headers['X-Robots-Tag']).toBe('noindex');
  });
});

describe('sendLeadImage: the cache', () => {
  it('a bare URL revalidates (no-cache), so a debate that gets a different image never keeps the old one', () => {
    const r = res(); sendLeadImage(req(), r, img(), 'private');
    expect(r.headers['Cache-Control']).toBe('private, no-cache');
  });

  it('a URL naming the stored digest is cached for a year, immutable', () => {
    const r = res(); sendLeadImage(req(`/api/debates/d1/lead-image?v=${SHA}`), r, img(), 'private');
    expect(r.headers['Cache-Control']).toBe('private, max-age=31536000, immutable');
  });

  it.each([
    ['another digest', `?v=${'c'.repeat(64)}`],
    ['an upper-case digest', `?v=${SHA.toUpperCase()}`],
    ['a short digest', `?v=${SHA.slice(0, 63)}`],
    ['an empty v', '?v='],
    ['another parameter', `?x=${SHA}`],
  ])('%s does not earn the long cache', (_name, qs) => {
    const r = res(); sendLeadImage(req(`/api/debates/d1/lead-image${qs}`), r, img(), 'public');
    expect(r.headers['Cache-Control']).toBe('public, no-cache');
  });

  it('a public read that names the digest is cached for an hour, not a year, and is not immutable (a revoked share)', () => {
    const r = res(); sendLeadImage(req(`/api/public/debate/s1/lead-image?v=${SHA}`), r, img(), 'public');
    expect(r.headers['Cache-Control']).toBe('public, max-age=3600');
  });

  it('public scope is public and private scope is private', () => {
    const a = res(); sendLeadImage(req(`/x?v=${SHA}`), a, img(), 'public');
    const b = res(); sendLeadImage(req(`/x?v=${SHA}`), b, img(), 'private');
    expect(a.headers['Cache-Control']).toMatch(/^public,/);
    expect(b.headers['Cache-Control']).toMatch(/^private,/);
  });
});

describe('sendLeadImage: conditional requests', () => {
  it('If-None-Match with the ETag is a 304 with the same cache headers and no body', () => {
    const r = res(); sendLeadImage(req('/x', { 'if-none-match': `"${SHA}"` }), r, img(), 'private');
    expect(r.statusCode).toBe(304);
    expect(r.body).toBeNull();
    expect(r.headers.ETag).toBe(`"${SHA}"`);
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(r.headers).not.toHaveProperty('Content-Length');
  });

  it('a different ETag gets the bytes', () => {
    const r = res(); sendLeadImage(req('/x', { 'if-none-match': `"${'c'.repeat(64)}"` }), r, img(), 'private');
    expect(r.statusCode).toBe(200);
    expect(r.body!.length).toBe(BYTES.length);
  });
});

describe('sendLeadImageNotFound', () => {
  it('is a fixed 404 that is never cached and names nothing', () => {
    const r = res(); sendLeadImageNotFound(r);
    expect(r.statusCode).toBe(404);
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(JSON.parse(r.body!.toString())).toEqual({ error: 'Not found' });
  });

  it('carries the extra headers of a share', () => {
    const r = res(); sendLeadImageNotFound(r, { 'X-Robots-Tag': 'noindex' });
    expect(r.headers['X-Robots-Tag']).toBe('noindex');
  });
});
