// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1833 (t/1832 A): a public, read-only JSON answer served the way a large cacheable document should be: a weak ETag over the
// serialized body, If-None-Match answered with 304 and no body, gzip when the caller accepts it, and a Cache-Control that lets
// a browser reuse it briefly and then revalidate. Used by routes whose body is the same for every caller (the community debate
// read, after the allowlist projection). Never use it for a per-caller body: Cache-Control is `public`.
//
// Compression is asynchronous (zlib.gzip), so an 800 KB body does not block the event loop, and is skipped under
// COMPRESS_MIN_BYTES where it would not pay for the header.

import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dropStackFields } from '../httpKit.js';

const gzipAsync = promisify(gzip);

/** Bodies smaller than this are sent as they are. */
export const COMPRESS_MIN_BYTES = 1024;
/** Browsers may reuse the answer for this long without asking; after that they revalidate with If-None-Match. */
export const PUBLIC_MAX_AGE_SECONDS = 60;
export const PUBLIC_CACHE_CONTROL = `public, max-age=${PUBLIC_MAX_AGE_SECONDS}, must-revalidate`;

/** A weak validator over the serialized body: weak because the same body is sent plain or gzipped. */
export function weakEtag(body: string): string {
  return `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
}

function stripWeak(tag: string): string { return tag.trim().replace(/^W\//, ''); }

/** RFC 9110 weak comparison of an If-None-Match header against our tag; `*` matches any current representation. */
export function ifNoneMatchHits(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return false;
  if (raw.trim() === '*') return true;
  const ours = stripWeak(etag);
  return raw.split(',').some((t) => stripWeak(t) === ours);
}

/** True when the Accept-Encoding header allows gzip (gzip or *, with a quality above 0). */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (!raw) return false;
  let verdict: boolean | null = null;
  for (const part of raw.split(',')) {
    const [coding, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const quality = q ? Number(q.slice(2)) : 1;
    if (coding === 'gzip') return Number.isFinite(quality) && quality > 0;
    if (coding === '*') verdict = Number.isFinite(quality) && quality > 0;
  }
  return verdict === true;
}

/** writeHead REPLACES a header set earlier with setHeader, so Vary is merged by hand: a `Vary: Origin` set for CORS (server.ts) must survive next to Accept-Encoding (Security p/93#350). */
export function mergeVary(existing: string | number | string[] | undefined): string {
  const tokens = (Array.isArray(existing) ? existing.join(',') : String(existing ?? '')).split(',').map((t) => t.trim()).filter(Boolean);
  if (!tokens.some((t) => t === '*' || t.toLowerCase() === 'accept-encoding')) tokens.push('Accept-Encoding');
  return tokens.join(', ');
}

/**
 * Send `data` as JSON with a weak ETag, 304 on a matching If-None-Match, and gzip when accepted. The caller has already
 * decided the answer is public and the same for everyone. A duplicate write after the response ended is a no-op.
 */
export async function sendConditionalJson(req: IncomingMessage, res: ServerResponse, data: unknown, extraHeaders: Record<string, string> = {}): Promise<void> {
  if (res.writableEnded || res.headersSent) return;
  await sendConditionalText(req, res, JSON.stringify(data, dropStackFields), extraHeaders); // same no-stack rule as json() (t/376)
}

/** The same answer for a body that is ALREADY serialized JSON, sent without parsing it (t/3053: megabytes of stored diagnostics). */
export async function sendConditionalText(req: IncomingMessage, res: ServerResponse, body: string, extraHeaders: Record<string, string> = {}): Promise<void> {
  if (res.writableEnded || res.headersSent) return;
  const etag = weakEtag(body);
  const headers: Record<string, string> = { ...extraHeaders, ETag: etag, 'Cache-Control': PUBLIC_CACHE_CONTROL, Vary: mergeVary(res.getHeader('vary')) };
  if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const raw = Buffer.from(body, 'utf8');
  if (raw.length >= COMPRESS_MIN_BYTES && acceptsGzip(req.headers['accept-encoding'])) {
    const zipped = await gzipAsync(raw);
    if (res.writableEnded || res.headersSent) return; // the client went away while compressing
    res.writeHead(200, { ...headers, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': String(zipped.length) });
    res.end(zipped);
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(raw.length) });
  res.end(raw);
}
