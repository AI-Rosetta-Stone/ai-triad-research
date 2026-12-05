// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of post's 429 interceptor (handleRateLimitResponse) before it is
// split. Pins the quota-milestone call, the message precedence, the retry window, the nextSteps and every field of
// the thrown ActionableError, through the public api.generateText path.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));
vi.mock('../hooks/useQuotaWarning', () => ({ onQuotaMilestone: vi.fn() }));

import { onQuotaMilestone } from '../hooks/useQuotaWarning';
import { api } from './web-bridge';

type Thrown = Error & {
  goal?: string; problem?: string; location?: string; nextSteps?: string[]; httpStatus?: number;
  limitType?: string; retryAfterS?: number; rateLimitSource?: unknown; limit?: unknown; current?: unknown;
};

const DAILY = 'Daily token limit exceeded. Try again tomorrow or use your own API key.';
const WAIT = 'Wait for the rate limit to reset';
const OWN_KEY = 'Use your own API key to avoid shared limits';

function reply(status: number, rawBody: string, headers: Record<string, string> = {}) {
  return vi.fn(async (url: unknown) => String(url).includes('/api/auth/me')
    ? new Response(JSON.stringify({ anonymous: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    : new Response(rawBody, { status, headers: { 'Content-Type': 'application/json', ...headers } }));
}
const reply429 = (body: Record<string, unknown>, headers: Record<string, string> = {}) => reply(429, JSON.stringify(body), headers);

async function generateError(): Promise<Thrown> {
  return api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8).then(() => { throw new Error('expected a 429'); }, (e: unknown) => e as Thrown);
}

beforeEach(() => vi.mocked(onQuotaMilestone).mockClear());
afterEach(() => vi.unstubAllGlobals());

describe('handleRateLimitResponse characterization (t/1035)', () => {
  it('tokens_per_day without a message: daily wording, quota milestone 100 with resetsAt, own-key step, every field', async () => {
    vi.stubGlobal('fetch', reply429({ limitType: 'tokens_per_day', resetsAt: '2026-12-06T00:00:00Z', limit: 1000, current: 1001, rate_limit_source: 'per_ip_daily' }));
    const err = await generateError();
    expect(onQuotaMilestone).toHaveBeenCalledTimes(1);
    expect(onQuotaMilestone).toHaveBeenCalledWith(100, '2026-12-06T00:00:00Z');
    expect(err.name).toBe('ActionableError');
    expect(err.problem).toBe(DAILY);
    expect(err.goal).toBe('Call AI backend');
    expect(err.location).toBe('web-bridge.post');
    expect(err.nextSteps).toEqual([WAIT, OWN_KEY]);
    expect(err.httpStatus).toBe(429);
    expect(err.limitType).toBe('tokens_per_day');
    expect(err.retryAfterS).toBe(60);
    expect(err.rateLimitSource).toBe('per_ip_daily');
    expect(err.limit).toBe(1000);
    expect(err.current).toBe(1001);
  });

  it('tokens_per_day with a budget-warning header: only the header milestone fires, never 100', async () => {
    vi.stubGlobal('fetch', reply429({ limitType: 'tokens_per_day', resetsAt: 'ignored' }, { 'X-Token-Budget-Warning': '80', 'X-Token-Budget-Resets': 'header-reset' }));
    const err = await generateError();
    expect(onQuotaMilestone).toHaveBeenCalledTimes(1);
    expect(onQuotaMilestone).toHaveBeenCalledWith(80, 'header-reset');
    expect(err.problem).toBe(DAILY);
  });

  it('a non-daily limit never fires the 100 milestone and gets the retry wording from retryAfterMs', async () => {
    vi.stubGlobal('fetch', reply429({ limitType: 'requests_per_minute', retryAfterMs: 2500 }));
    const err = await generateError();
    expect(onQuotaMilestone).not.toHaveBeenCalled();
    expect(err.problem).toBe('Rate limit exceeded. Retry in 3s.');
    expect(err.retryAfterS).toBe(3);
    expect(err.limitType).toBe('requests_per_minute');
  });

  it('the server message wins over the daily wording', async () => {
    vi.stubGlobal('fetch', reply429({ limitType: 'tokens_per_day', message: 'Server says no.' }));
    expect((await generateError()).problem).toBe('Server says no.');
  });

  it('an empty or non-string message is ignored (daily wording / retry wording)', async () => {
    vi.stubGlobal('fetch', reply429({ limitType: 'tokens_per_day', message: '' }));
    expect((await generateError()).problem).toBe(DAILY);
    vi.stubGlobal('fetch', reply429({ limitType: 'requests_per_minute', message: 42 }));
    expect((await generateError()).problem).toBe('Rate limit exceeded. Retry in 60s.');
  });

  it('a zero retryAfterMs falls back to 60 seconds', async () => {
    vi.stubGlobal('fetch', reply429({ retryAfterMs: 0 }));
    const err = await generateError();
    expect(err.problem).toBe('Rate limit exceeded. Retry in 60s.');
    expect(err.retryAfterS).toBe(60);
  });

  it('a body with no limitType records an empty limitType and undefined optional fields', async () => {
    vi.stubGlobal('fetch', reply429({}));
    const err = await generateError();
    expect(err.limitType).toBe('');
    expect(err.rateLimitSource).toBeUndefined();
    expect(err.limit).toBeUndefined();
    expect(err.current).toBeUndefined();
    expect(err.nextSteps).toEqual([WAIT, OWN_KEY]);
  });

  it('per_user_rpm drops the own-key step', async () => {
    vi.stubGlobal('fetch', reply429({ rate_limit_source: 'per_user_rpm', retryAfterMs: 1000 }));
    const err = await generateError();
    expect(err.nextSteps).toEqual([WAIT]);
    expect(err.rateLimitSource).toBe('per_user_rpm');
  });

  it('an unparseable 429 body is treated as an empty object', async () => {
    vi.stubGlobal('fetch', reply(429, 'not json'));
    const err = await generateError();
    expect(err.httpStatus).toBe(429);
    expect(err.problem).toBe('Rate limit exceeded. Retry in 60s.');
    expect(err.limitType).toBe('');
    expect(onQuotaMilestone).not.toHaveBeenCalled();
  });
});
