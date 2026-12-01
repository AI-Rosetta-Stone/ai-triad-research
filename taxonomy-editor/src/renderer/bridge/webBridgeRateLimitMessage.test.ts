// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/916 (TaxonomyServer p/74#57, t/915): a 429 from our server's per-user limiter goes to a signed-in caller
// on their own key. The bridge shows the server's own message and doesn't tell them to "use your own API key";
// a 429 without a message, or from the free tier's per-IP limiter, keeps today's wording.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';

const BYOK_MESSAGE = 'Rate limited by this server (not your provider); retrying shortly.';
// A signed-in session: t/972 paces (and retries a 429 for) anonymous visitors only, so these wording tests stay unpaced.
const reply429 = (body: Record<string, unknown>) =>
  vi.fn(async (url: unknown) => String(url).includes('/api/auth/me')
    ? new Response(JSON.stringify({ anonymous: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    : new Response(JSON.stringify(body), { status: 429, headers: { 'Content-Type': 'application/json' } }));

async function generateError(): Promise<Error & { nextSteps?: string[]; httpStatus?: number; retryAfterS?: number }> {
  return api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8).then(() => { throw new Error('expected a 429'); }, (e: unknown) => e as never);
}

afterEach(() => vi.unstubAllGlobals());

describe('web-bridge 429 wording (t/916)', () => {
  it('a per-user 429 shows the server message and drops the "use your own API key" step', async () => {
    vi.stubGlobal('fetch', reply429({ error: 'rate_limited', message: BYOK_MESSAGE, rate_limit_source: 'per_user_rpm', limitType: 'requests_per_minute', retryAfterMs: 3000 }));
    const err = await generateError();
    expect(err.httpStatus).toBe(429);
    expect(err.message).toContain(BYOK_MESSAGE);
    expect(err.retryAfterS).toBe(3);
    expect(JSON.stringify(err.nextSteps ?? err.message)).not.toMatch(/own API key/);
  });

  it('a free-tier per-IP 429 without a message keeps the retry wording and the own-key suggestion', async () => {
    vi.stubGlobal('fetch', reply429({ error: 'rate_limited', rate_limit_source: 'per_ip_rpm', limitType: 'requests_per_minute', retryAfterMs: 5000 }));
    const err = await generateError();
    expect(err.message).toMatch(/Retry in 5s/);
    expect(JSON.stringify(err.nextSteps ?? err.message)).toMatch(/own API key/);
  });
});
