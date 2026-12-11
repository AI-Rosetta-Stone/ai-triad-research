// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2023 (t/1981, t/1999#11): GET /api/taxonomy/:pov served the way a 4 to 6 MB document should be: gzip when the caller accepts it
// and If-None-Match answered with 304 and no body. The page re-fetches the four taxonomy files twice per section click, so the
// transfer, not the read, is what keeps the replica busy. Unlike t/1833's community debate, this body is PER CALLER (a session
// user's overlay hashes differently from main), so Cache-Control is `private, no-cache`: a shared cache never stores it and a
// browser revalidates every time. The validator is the content version the route already sent (a strong ETag, and the one a save
// echoes back in If-Match; the save route accepts a weak marker too, httpKit requireBaseVersion): `"<version>"` for the identity
// body and `W/"<version>"` for the gzip body, since the two representations are not byte-identical. If-None-Match compares weakly.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { COMPRESS_MIN_BYTES, acceptsGzip, ifNoneMatchHits, mergeVary } from './conditionalJson.js';
import { sendJsonBuffer } from '../httpKit.js';

export const TAXONOMY_CACHE_CONTROL = 'private, no-cache';

/**
 * Send an already-serialized taxonomy body. `version` is the content hash the route read ('' when the backend cannot version
 * content: then the body goes out exactly as before, no validator, no compression). `gzipOf` returns the memoised gzip of
 * `buffer`, so compression runs once per content version, not once per request.
 */
export async function sendTaxonomyBuffer(
  req: IncomingMessage, res: ServerResponse, buffer: Buffer, version: string, gzipOf: () => Promise<Buffer>,
): Promise<void> {
  if (!version) { sendJsonBuffer(res, buffer); return; }
  if (res.writableEnded || res.headersSent) { sendJsonBuffer(res, buffer); return; } // logs the duplicate write
  const strong = `"${version}"`;
  const common = { 'Cache-Control': TAXONOMY_CACHE_CONTROL, Vary: mergeVary(res.getHeader('vary')) };
  if (ifNoneMatchHits(req.headers['if-none-match'], strong)) {
    res.writeHead(304, { ...common, ETag: strong });
    res.end();
    return;
  }
  if (buffer.length >= COMPRESS_MIN_BYTES && acceptsGzip(req.headers['accept-encoding'])) {
    const zipped = await gzipOf();
    if (res.writableEnded || res.headersSent) return; // the client went away while compressing
    res.writeHead(200, { ...common, ETag: `W/${strong}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Content-Length': String(zipped.length) });
    res.end(zipped);
    return;
  }
  res.writeHead(200, { ...common, ETag: strong, 'Content-Type': 'application/json', 'Content-Length': String(buffer.length) });
  res.end(buffer);
}
