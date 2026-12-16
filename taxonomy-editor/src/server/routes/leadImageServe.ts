// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2247 (parent t/2243; rules t/2243#7 and #8): how the server hands out the stored copy of a debate's lead image. One response shape for
 * the three reads (the owner's, a public share's, a community debate's), so the headers cannot drift apart.
 *
 *  - Content-Type comes from the stored RECORD (`lead_image.content_type`, a closed list of three), never from the bytes or a request value,
 *    with `X-Content-Type-Options: nosniff` and no Content-Disposition.
 *  - `ETag` is the stored sha256. A request whose `If-None-Match` has it gets 304 with no body.
 *  - The cache is long ONLY when the request names the digest it expects (`?v=<sha256>`, which the page learns from the debate record):
 *    then the owner's private read is `max-age=31536000, immutable`, and a PUBLIC read is `max-age=3600` (a revoked share must not outlive an hour, t/2296 item 7). A bare URL is `no-cache` (revalidate through the ETag), so a debate that is given a different
 *    image can never keep showing the old one under the same address.
 *  - `public` caching only for a read that is public anyway (a share, a community debate); the owner's read is `private`.
 *  - A 404 is a fixed body: it never echoes a debate id, a share id or a blob key.
 *  - `Content-Security-Policy: default-src 'none'; sandbox` so that even a mislabelled file could do nothing if opened as a page.
 */

import type { IncomingMessage, ServerResponse } from 'http';

export type LeadImageCacheScope = 'private' | 'public';

export interface ServedLeadImage {
  bytes: Uint8Array;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  sha256: string;
}

const ONE_YEAR_S = 31_536_000;
/** t/2296 item 7: a PUBLIC read (a share, a community debate) can be revoked or unpublished, and a year-long immutable copy in a browser or CDN would outlive that.
 *  So a public read that names its digest is cached for an hour only; the owner's private read keeps the year. */
const PUBLIC_VERSIONED_S = 3600;

/** `?v=` of the request URL, or null. It is only ever compared with the stored digest, so an odd value just earns no long cache. */
function requestedDigest(req: IncomingMessage): string | null {
  const q = (req.url ?? '').split('?')[1];
  if (!q) return null;
  const v = new URLSearchParams(q).get('v');
  return v;
}

/** Fixed 404 for every way a lead image can be absent or refused: a client must not learn which. */
export function sendLeadImageNotFound(res: ServerResponse, extra: Record<string, string> = {}): void {
  res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(JSON.stringify({ error: 'Not found' }));
}

export function sendLeadImage(req: IncomingMessage, res: ServerResponse, img: ServedLeadImage, scope: LeadImageCacheScope, extra: Record<string, string> = {}): void {
  const etag = `"${img.sha256}"`;
  const versioned = requestedDigest(req) === img.sha256;
  const cache = !versioned ? `${scope}, no-cache` : scope === 'private' ? `private, max-age=${ONE_YEAR_S}, immutable` : `public, max-age=${PUBLIC_VERSIONED_S}`;
  const headers: Record<string, string> = {
    'Content-Type': img.contentType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': cache,
    ETag: etag,
    ...extra,
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
  res.writeHead(200, { ...headers, 'Content-Length': String(img.bytes.length) });
  res.end(Buffer.from(img.bytes));
}
