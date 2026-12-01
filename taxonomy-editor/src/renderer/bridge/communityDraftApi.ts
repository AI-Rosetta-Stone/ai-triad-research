// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/924 (t/184, server routes in routes/communityDraft.ts): the review page's two signed-in calls. Built on
// resilience.ts's resilientFetch like communityAskSubmit.ts, not web-bridge's post(): its session recovery
// would mint an anonymous session on a 401, and an anonymous visitor here must stay anonymous and be asked
// to sign in. Server wording is never echoed: every outcome maps to a fixed reason the page words itself.

import { resilientFetch, categorizeEndpoint } from './resilience';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

export interface DraftReview {
  draftId: string;
  /** The stored community projection of the Ask result. Untyped on purpose: the page reads only what it shows. */
  projection: Record<string, unknown>;
  note: string;
  droppedRefs: string[];
  droppedAuthFields: string[];
  expiresAt: string;
}

export type DraftFailure =
  | 'anonymous'        // 401: sign in first (the server answers this before any lookup, so it never reveals a draft)
  | 'unavailable'      // 404 and 410 share one message, so ids can't be probed
  | 'already_claimed'  // 409
  | 'user_cap_reached' // 429
  | 'queue_full'       // 503, with the server's Retry-After when it sends one
  | 'failed';          // anything else, including a network error

export type DraftResult<T> = { ok: true; value: T } | { ok: false; reason: DraftFailure; retryAfterS?: number };

const draftPath = (draftId: string): string => `/api/community/submit/draft/${encodeURIComponent(draftId)}`;

function failureOf(res: Response): DraftResult<never> {
  switch (res.status) {
    case 401: return { ok: false, reason: 'anonymous' };
    case 404:
    case 410: return { ok: false, reason: 'unavailable' };
    case 409: return { ok: false, reason: 'already_claimed' };
    case 429: return { ok: false, reason: 'user_cap_reached' };
    case 503: {
      const s = Number(res.headers.get('Retry-After'));
      return { ok: false, reason: 'queue_full', ...(Number.isFinite(s) && s > 0 ? { retryAfterS: Math.ceil(s) } : {}) };
    }
    default: return { ok: false, reason: 'failed' };
  }
}

async function call(path: string, method: 'GET' | 'POST', what: string): Promise<DraftResult<Response>> {
  try {
    const res = await resilientFetch(path, { method, headers: { Accept: 'application/json' } }, {
      timeoutMs: method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS,
      maxRetries: method === 'GET' ? 1 : 0, // finalize is not idempotent: never auto-retried
      critical: false,
      category: categorizeEndpoint(path, method),
    });
    return res.ok ? { ok: true, value: res } : failureOf(res);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community-draft-api', level: 'warn', message: `${what} failed`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { ok: false, reason: 'failed' };
  }
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function getCommunityDraft(draftId: string): Promise<DraftResult<DraftReview>> {
  const got = await call(draftPath(draftId), 'GET', 'Community draft read');
  if (!got.ok) return got;
  try {
    const body = await got.value.json() as Record<string, unknown>;
    const projection = body.projection;
    if (!projection || typeof projection !== 'object' || typeof body.expiresAt !== 'string') return { ok: false, reason: 'failed' };
    return {
      ok: true,
      value: {
        draftId: typeof body.draftId === 'string' ? body.draftId : draftId,
        projection: projection as Record<string, unknown>,
        note: typeof body.note === 'string' ? body.note : '',
        droppedRefs: strings(body.droppedRefs),
        droppedAuthFields: strings(body.droppedAuthFields),
        expiresAt: body.expiresAt,
      },
    };
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community-draft-api', level: 'warn', message: 'Community draft body unreadable',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { ok: false, reason: 'failed' };
  }
}

export async function finalizeCommunityDraft(draftId: string): Promise<DraftResult<{ submissionId: string }>> {
  const done = await call(`${draftPath(draftId)}/finalize`, 'POST', 'Community draft finalize');
  if (!done.ok) return done;
  try {
    const body = await done.value.json() as { submissionId?: unknown };
    return { ok: true, value: { submissionId: typeof body.submissionId === 'string' ? body.submissionId : '' } };
  } catch (err) {
    // The submit went through (2xx); an unreadable body only loses the id, which the page doesn't show.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'community-draft-api', level: 'warn', message: 'Community draft finalize body unreadable (the submit itself succeeded)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { ok: true, value: { submissionId: '' } };
  }
}
