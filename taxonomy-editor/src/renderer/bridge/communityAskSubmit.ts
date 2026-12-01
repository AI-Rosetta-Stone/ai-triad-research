// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Mechanical extraction from web-bridge.ts (ADR-007 §2 — cohesive split, no behavior change) to
// make room for t/4746's new AppAPI method without exceeding the file's max-lines ceiling (1500,
// no baseline entry). Built directly on resilience.ts's public resilientFetch rather than
// web-bridge.ts's private post() — this endpoint (POST /api/community/submit/draft) is
// deliberately unauthenticated (t/4612 F1), so post()'s session-recovery wrapper doesn't apply.

import { resilientFetch, categorizeEndpoint } from './resilience';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { InquiryResult } from '@lib/inquiry';
import { toCommunityInquiryResult } from '@lib/inquiry/communityProjection';

// Matches web-bridge.ts's own DEFAULT_MUTATION_TIMEOUT_MS (documented independently in
// embeddingsBatch.ts) — kept as a local literal rather than importing a private const.
const MUTATION_TIMEOUT_MS = 180_000;

/** Upload the full InquiryResult to the unauthenticated community draft endpoint (t/4746,
 *  t/4612) — a desktop Ask result has no server-side counterpart to load (t/4611), so this is
 *  the only way it can ever be published. Never auto-approved; always lands in the moderation
 *  queue. A non-ok response's server-supplied error message is thrown verbatim (t/4611: every
 *  failure must reach the renderer, never swallowed). */
export async function submitAskToCommunityRest(
  result: InquiryResult,
  note: string,
): Promise<{ draftId: string; link: string }> {
  const path = '/api/community/submit/draft';
  // t/733 (t/285#53): the upload schema is strict and refuses a result that still carries the gated fields
  // (questionDrift.warning, a camp's answeredLiteralQuestion and answerNote), so project before sending.
  const projected = toCommunityInquiryResult(result);
  let res: Response;
  try {
    res = await resilientFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ result: projected, note }),
    }, {
      timeoutMs: MUTATION_TIMEOUT_MS,
      maxRetries: 0, // non-idempotent POST
      critical: true,
      category: categorizeEndpoint(path, 'POST'),
    });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'web-bridge', level: 'error',
      message: `POST ${path} network error`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw err;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText })) as { error?: string };
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  // t/924: the server returns the review link as a relative path (it has no configured public origin);
  // callers get a URL they can open, built on this page's own origin.
  const draft = await res.json() as { draftId: string; link: string };
  return { ...draft, link: absoluteDraftLink(draft.link, window.location.origin) };
}

/** The review page: `/community/draft/<id>`; the server's id is `drf_` plus 32 hex, kept loose here (the page asks the server). */
const DRAFT_REVIEW_PATH = /^\/community\/draft\/[A-Za-z0-9_-]+\/?$/;

/**
 * t/933 (Quality, p/57#160): the review link comes from the server, so resolve it against this page's origin and
 * accept only an http(s) URL on that same origin. A missing or non-string link, `javascript:`, `//evil.example`,
 * another host and a scheme change all throw, so nothing downstream can open an off-site or script URL.
 * Exported for the test.
 */
export function absoluteDraftLink(link: unknown, origin: string): string {
  if (typeof link !== 'string' || link.trim() === '') throw new Error('The server returned no review link for this draft.');
  let url: URL;
  try {
    url = new URL(link.trim(), origin);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'web-bridge', level: 'warn', message: 'Community draft link could not be parsed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw new Error('The server returned an unusable review link for this draft.');
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== new URL(origin).origin) {
    throw new Error('The server returned a review link that is not on this site.');
  }
  // t/935 (Quality p/57#162): credentials in the URL are never part of a draft link, and the path is confined to
  // the review page (a %2e%2e segment resolves out of it, so it fails the pattern after URL normalization).
  if (url.username !== '' || url.password !== '' || !DRAFT_REVIEW_PATH.test(url.pathname)) {
    throw new Error('The server returned a link that is not a draft review link.');
  }
  return url.href;
}
