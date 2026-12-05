// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1217 (t/1192 Home): GET /api/corpus/source-count -> { count } | { unavailable: true }. Public corpus metadata
// (a number, no document text), anonymous-readable. Cached in memory per replica: Home reads it once at load, and a
// recount lists every summary file name, so a few minutes of staleness is fine (spec, t/1217#1).

import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json } from '../httpKit.js';
import { countSourceDocuments, type SourceDocumentCount } from '../sourceDocumentCount.js';

const TTL_MS = 10 * 60 * 1000;
const UNAVAILABLE_TTL_MS = 30 * 1000; // an unavailable answer is retried soon: the data may arrive with the next sync

export function registerCorpusCountRoutes(r: Router, _ctx: ServerCtx): void {
  const { get } = r;
  let cached: { value: SourceDocumentCount; at: number } | null = null;
  let inFlight: Promise<SourceDocumentCount> | null = null; // single-flight: a burst at expiry makes one listing

  get('/api/corpus/source-count', async (_req, res) => {
    const now = Date.now();
    const ttl = cached !== null && 'unavailable' in cached.value ? UNAVAILABLE_TTL_MS : TTL_MS;
    if (cached === null || now - cached.at >= ttl) {
      inFlight ??= countSourceDocuments().finally(() => { inFlight = null; });
      cached = { value: await inFlight, at: Date.now() };
    }
    // An unavailable answer is retried by the server after 30 s, so clients must not hold it for 5 minutes.
    res.setHeader('Cache-Control', 'unavailable' in cached.value ? 'public, max-age=30' : 'public, max-age=300');
    json(res, cached.value);
  });
}
