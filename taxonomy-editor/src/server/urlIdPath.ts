// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2835: a source that is keyed by a URL (`https://arxiv.org/abs/2602.21012v1`) cannot ride in ONE path segment through the platform's edge: the edge decodes `%2F`
// and merges `//`, so `/api/source-card/https%3A%2F%2Farxiv.org%2Fabs%2Fx` reaches the server as `/api/source-card/https:/arxiv.org/abs/x`, which has extra
// segments and matches no route (404). ONE pure step, run once at the top of handleRequest (after the topic prefix), puts every such request back into the route
// shape the router, the auth gate and the anonymous-GET allowlist already know, so none of them change:
//  - QUERY form `/api/source-card?id=<encoded id>` (a query value survives the edge) becomes `/api/source-card/<encoded id>`;
//  - PATH form with a collapsed id (`/api/source-card/https:/arxiv.org/abs/x`) is joined back into one segment, and a collapsed `scheme:/` is restored to
//    `scheme://`; a WARN (counts only, never the id) says it fired, so the edge's behaviour stays visible.
// Only the listed routes are touched; an id that is one ordinary segment passes through byte for byte. A `//` the edge merged INSIDE a url (not after the
// scheme) cannot be recovered: that is the reason the query form is the one callers should use.

import { log } from './logger.js';

interface UrlIdRoute { base: string; suffix: string }

/** The routes keyed by a document or source id that may be a URL. Longer suffixes first, so `.../file` is not read as part of the id. */
const URL_ID_ROUTES: readonly UrlIdRoute[] = [
  { base: '/api/source-card', suffix: '' },
  { base: '/api/summaries', suffix: '' },
  { base: '/api/snapshots', suffix: '' },
  { base: '/api/source-documents', suffix: '/file' },
  { base: '/api/source-documents', suffix: '' },
  { base: '/api/documents', suffix: '/evidence' },
];

export type UrlIdRewrite = 'query' | 'collapsed' | null;

/** `https:/host/x` (one slash, from a merged `//`) back to `https://host/x`; anything else is returned as it is. */
export function restoreCollapsedScheme(id: string): string {
  for (const scheme of ['https:/', 'http:/']) {
    if (id.startsWith(scheme) && id.charAt(scheme.length) !== '/') return `${scheme}/${id.slice(scheme.length)}`;
  }
  return id;
}

/** The URL the router should see, and which repair (if any) was made. A malformed percent escape leaves the URL untouched. */
export function normalizeUrlIdUrl(rawUrl: string): { url: string; rewritten: UrlIdRewrite } {
  const q = rawUrl.indexOf('?');
  const pathname = q < 0 ? rawUrl : rawUrl.slice(0, q);
  const search = q < 0 ? '' : rawUrl.slice(q + 1);
  if (!pathname.startsWith('/api/')) return { url: rawUrl, rewritten: null };
  for (const { base, suffix } of URL_ID_ROUTES) {
    if (pathname === base + suffix) { // the query form
      const params = new URLSearchParams(search);
      const id = params.get('id');
      if (id === null || id === '') return { url: rawUrl, rewritten: null };
      params.delete('id');
      const rest = params.toString();
      return { url: `${base}/${encodeURIComponent(id)}${suffix}${rest === '' ? '' : `?${rest}`}`, rewritten: 'query' };
    }
    if (!pathname.startsWith(`${base}/`) || !pathname.endsWith(suffix)) continue;
    const middle = pathname.slice(base.length + 1, pathname.length - suffix.length);
    if (middle === '' || !middle.includes('/')) return { url: rawUrl, rewritten: null }; // one ordinary segment (or none): untouched, and no shorter-suffix entry may re-read it
    let id: string;
    try { id = decodeURIComponent(middle); } catch { /* telemetry — silent by design: a malformed escape is left as it is and the router answers it */ return { url: rawUrl, rewritten: null }; }
    return { url: `${base}/${encodeURIComponent(restoreCollapsedScheme(id))}${suffix}${q < 0 ? '' : `?${search}`}`, rewritten: 'collapsed' };
  }
  return { url: rawUrl, rewritten: null };
}

/** The step handleRequest runs: the repaired URL, with the WARN for a collapsed path. */
export function repairUrlIdPath(rawUrl: string): string {
  const out = normalizeUrlIdUrl(rawUrl);
  if (out.rewritten === 'collapsed') {
    log.server.warn({ component: 'url-id-path', route: rawUrl.split('/').slice(0, 3).join('/') }, 'a URL id arrived as several path segments (the edge decoded %2F and merged //); it was joined back into one id (t/2835)');
  }
  return out.url;
}
