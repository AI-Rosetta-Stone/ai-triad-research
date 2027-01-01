// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { withTimeout, withRetry, parseRateLimitHeaders, parseRateLimitType, retryableFetch, makeFetchSignal, CLI_RETRY_CONFIG } from './retry.js';
import type { RetryConfig } from './retry.js';
import { KeyRoutingRefusal } from './apiKeyFallback.js';

const FAST_CONFIG: RetryConfig = {
  maxRetries: 3,
  strategy: 'fixed',
  fixedDelays: [0, 0, 0],
};

describe('withRetry — auth error fast-fail', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not retry HTTP 401 errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('API error 401: Invalid API key');
    }, FAST_CONFIG, 'test')).rejects.toThrow('401');
    expect(calls).toBe(1);
  });

  it('does not retry HTTP 403 errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('API error 403: Permission denied. The service is currently unavailable for this key.');
    }, FAST_CONFIG, 'test')).rejects.toThrow('403');
    expect(calls).toBe(1);
  });

  it('does not retry 403 even when message contains "unavailable"', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('DeepSeek API error 403: This resource is unavailable');
    }, FAST_CONFIG, 'test')).rejects.toThrow('403');
    expect(calls).toBe(1);
  });

  it('does not retry status 401 format', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('Gemini status 401: Unauthorized');
    }, FAST_CONFIG, 'test')).rejects.toThrow('401');
    expect(calls).toBe(1);
  });

  it('still retries 429 rate limit errors', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('API error 429: Rate limited');
    }, FAST_CONFIG, 'test')).rejects.toThrow('429');
    expect(calls).toBe(3);
  });

  it('still retries 503 unavailable errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('API error 503: Service unavailable');
    }, FAST_CONFIG, 'test')).rejects.toThrow('503');
    expect(calls).toBe(3);
  });

  it('still retries network errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('fetch failed: ECONNRESET');
    }, FAST_CONFIG, 'test')).rejects.toThrow('ECONNRESET');
    expect(calls).toBe(3);
  });

  it('still retries "rate limit" errors', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('rate limit exceeded');
    }, FAST_CONFIG, 'test')).rejects.toThrow('rate limit');
    expect(calls).toBe(3);
  });

  it('still retries "rate_limit" errors', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('rate_limit: too many requests');
    }, FAST_CONFIG, 'test')).rejects.toThrow('rate_limit');
    expect(calls).toBe(3);
  });

  it('does NOT retry errors that merely contain "generate" (rate substring bug)', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('Failed to generate text: invalid schema');
    }, FAST_CONFIG, 'test')).rejects.toThrow('generate');
    expect(calls).toBe(1);
  });

  it('does NOT retry generic errors without retryable keywords', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('JSON parse error: unexpected token');
    }, FAST_CONFIG, 'test')).rejects.toThrow('JSON parse');
    expect(calls).toBe(1);
  });
});

describe('withRetry — a key-routing refusal is never retried, by kind (t/4105 SO cond 6)', () => {
  it('rethrows on the first attempt even when the wording looks transient', async () => {
    let calls = 0;
    // The wording carries retryable tokens on purpose: only the KIND check stops the retry.
    const refusal = new KeyRoutingRefusal('AIApiKeyGeminiOnlyRefused', {
      goal: 'g', problem: 'network unavailable 503', location: 'test', nextSteps: [],
    });
    await expect(withRetry(async () => { calls++; throw refusal; }, FAST_CONFIG, 'test')).rejects.toBe(refusal);
    expect(calls).toBe(1);
  });

  it('CONTROL: the same wording on an ordinary error is retried', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new Error('network unavailable 503'); }, FAST_CONFIG, 'test')).rejects.toThrow();
    expect(calls).toBeGreaterThan(1);
  });
});

describe('withRetry — AbortSignal (t/2507)', () => {
  it('throws AbortError immediately without calling fn when signal is pre-aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    await expect(withRetry(async () => { calls++; return 'ok'; }, FAST_CONFIG, 'test', undefined, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(0);
  });

  it('does not retry AbortError thrown from fn', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new DOMException('Aborted', 'AbortError');
    }, FAST_CONFIG, 'test')).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });

  it('stops retrying and throws AbortError when signal fires during backoff', async () => {
    const controller = new AbortController();
    let calls = 0;
    const p = withRetry(async () => {
      calls++;
      if (calls === 1) {
        // abort while the first retry backoff would be sleeping
        setTimeout(() => controller.abort(), 0);
        throw new Error('fetch failed: ECONNRESET');
      }
      return 'ok';
    }, FAST_CONFIG, 'test', undefined, controller.signal);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });
});

describe('retryableFetch — AbortSignal (t/2507)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('throws AbortError immediately when signal is pre-aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchFn = vi.fn();
    await expect(retryableFetch({
      label: 'test', url: 'https://example.com', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: FAST_CONFIG, signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('does not retry when fetch throws AbortError', async () => {
    let calls = 0;
    const fetchFn = vi.fn().mockImplementation(() => {
      calls++;
      throw new DOMException('Aborted', 'AbortError');
    });
    await expect(retryableFetch({
      label: 'test', url: 'https://example.com', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: FAST_CONFIG,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });
});

describe('makeFetchSignal (t/2507)', () => {
  it('returns a signal that fires after the timeout with no caller signal', () => {
    const sig = makeFetchSignal(100);
    expect(sig).toBeInstanceOf(AbortSignal);
    expect(sig.aborted).toBe(false);
  });

  it('returns an already-aborted signal when caller signal is pre-aborted', () => {
    const controller = new AbortController();
    controller.abort();
    const sig = makeFetchSignal(30_000, controller.signal);
    expect(sig.aborted).toBe(true);
  });

  it('combines caller signal and timeout — fires when caller aborts', async () => {
    const controller = new AbortController();
    const sig = makeFetchSignal(30_000, controller.signal);
    expect(sig.aborted).toBe(false);
    controller.abort();
    expect(sig.aborted).toBe(true);
  });
});

describe('parseRateLimitHeaders', () => {
  it('returns empty object when no rate-limit headers present', () => {
    const headers = new Headers();
    expect(parseRateLimitHeaders(headers)).toEqual({});
  });

  it('parses Retry-After as integer seconds', () => {
    const headers = new Headers({ 'retry-after': '30' });
    expect(parseRateLimitHeaders(headers).retryAfterSeconds).toBe(30);
  });

  it('parses Retry-After as zero', () => {
    const headers = new Headers({ 'retry-after': '0' });
    expect(parseRateLimitHeaders(headers).retryAfterSeconds).toBe(0);
  });

  it('parses Retry-After as HTTP-date', () => {
    const futureDate = new Date(Date.now() + 45_000);
    const headers = new Headers({ 'retry-after': futureDate.toUTCString() });
    const result = parseRateLimitHeaders(headers);
    expect(result.retryAfterSeconds).toBeGreaterThanOrEqual(44);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(46);
  });

  it('clamps Retry-After HTTP-date in the past to 0', () => {
    const pastDate = new Date(Date.now() - 10_000);
    const headers = new Headers({ 'retry-after': pastDate.toUTCString() });
    expect(parseRateLimitHeaders(headers).retryAfterSeconds).toBe(0);
  });

  it('ignores non-numeric non-date Retry-After values', () => {
    const headers = new Headers({ 'retry-after': 'not-a-number-or-date' });
    expect(parseRateLimitHeaders(headers).retryAfterSeconds).toBeUndefined();
  });

  it('parses X-RateLimit-Remaining', () => {
    const headers = new Headers({ 'x-ratelimit-remaining': '12' });
    expect(parseRateLimitHeaders(headers).remaining).toBe(12);
  });

  it('parses X-RateLimit-Reset as epoch seconds', () => {
    const headers = new Headers({ 'x-ratelimit-reset': '1719792000' });
    expect(parseRateLimitHeaders(headers).resetAtEpochSeconds).toBe(1719792000);
  });

  it('parses all three headers together', () => {
    const headers = new Headers({
      'retry-after': '10',
      'x-ratelimit-remaining': '5',
      'x-ratelimit-reset': '1719792000',
    });
    expect(parseRateLimitHeaders(headers)).toEqual({
      retryAfterSeconds: 10,
      remaining: 5,
      resetAtEpochSeconds: 1719792000,
    });
  });

  it('ignores non-numeric X-RateLimit-Remaining', () => {
    const headers = new Headers({ 'x-ratelimit-remaining': 'abc' });
    expect(parseRateLimitHeaders(headers).remaining).toBeUndefined();
  });

  it('ignores non-numeric X-RateLimit-Reset', () => {
    const headers = new Headers({ 'x-ratelimit-reset': 'tomorrow' });
    expect(parseRateLimitHeaders(headers).resetAtEpochSeconds).toBeUndefined();
  });
});

describe('parseRateLimitType', () => {
  it('detects RPM from error message', () => {
    const body = JSON.stringify({ error: { message: 'Rate limit exceeded: 10 requests per minute' } });
    expect(parseRateLimitType(body).limitType).toBe('RPM');
  });

  it('detects RPD from error message', () => {
    const body = JSON.stringify({ error: { message: 'Exceeded daily quota (RPD)' } });
    expect(parseRateLimitType(body).limitType).toBe('RPD');
  });

  it('returns unknown for non-JSON body', () => {
    expect(parseRateLimitType('not json').limitType).toBe('unknown');
  });
});

describe('retryableFetch — Retry-After header integration', () => {
  const RETRY_CONFIG: RetryConfig = { maxRetries: 2, strategy: 'exponential', maxBackoffS: 60 };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses Retry-After header for backoff delay on 429', async () => {
    const retryProgress: { backoffSeconds: number; rateLimitHeaders?: unknown }[] = [];
    let callCount = 0;
    const fetchFn = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          ok: false, status: 429,
          headers: new Headers({ 'retry-after': '5' }),
          text: () => Promise.resolve(JSON.stringify({ error: { message: 'rate limit per minute' } })),
        });
      }
      return Promise.resolve({
        ok: true, status: 200, headers: new Headers(),
        text: () => Promise.resolve('{"result":"ok"}'),
      });
    });

    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });

    await retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: RETRY_CONFIG,
      onRetry: (p) => retryProgress.push({ backoffSeconds: p.backoffSeconds, rateLimitHeaders: p.rateLimitHeaders }),
    });

    expect(retryProgress).toHaveLength(1);
    expect(retryProgress[0].backoffSeconds).toBe(5);
    expect(retryProgress[0].rateLimitHeaders).toEqual({ retryAfterSeconds: 5 });
  });

  it('respects Retry-After unconditionally (no maxBackoffS cap)', async () => {
    const retryProgress: { backoffSeconds: number }[] = [];
    let callCount = 0;
    const cappedConfig: RetryConfig = { maxRetries: 2, strategy: 'exponential', maxBackoffS: 10 };
    const fetchFn = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          ok: false, status: 429,
          headers: new Headers({ 'retry-after': '60' }),
          text: () => Promise.resolve('{}'),
        });
      }
      return Promise.resolve({
        ok: true, status: 200, headers: new Headers(),
        text: () => Promise.resolve('{"ok":true}'),
      });
    });

    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });

    await retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: cappedConfig,
      onRetry: (p) => retryProgress.push({ backoffSeconds: p.backoffSeconds }),
    });

    expect(retryProgress[0].backoffSeconds).toBe(60);
  });

  it('applies 120s rate-limit floor when no Retry-After header on 503', async () => {
    const retryProgress: { backoffSeconds: number; rateLimitHeaders?: unknown }[] = [];
    let callCount = 0;
    const fetchFn = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          ok: false, status: 503, headers: new Headers(),
          text: () => Promise.resolve('Service unavailable'),
        });
      }
      return Promise.resolve({
        ok: true, status: 200, headers: new Headers(),
        text: () => Promise.resolve('{"ok":true}'),
      });
    });

    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });

    await retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: RETRY_CONFIG,
      onRetry: (p) => retryProgress.push({ backoffSeconds: p.backoffSeconds, rateLimitHeaders: p.rateLimitHeaders }),
    });

    expect(retryProgress[0].backoffSeconds).toBe(120);
    expect(retryProgress[0].rateLimitHeaders).toEqual({});
  });

  it('surfaces rateLimitHeaders with remaining and reset in onRetry', async () => {
    const retryProgress: { rateLimitHeaders?: unknown }[] = [];
    let callCount = 0;
    const fetchFn = vi.fn().mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve({
          ok: false, status: 429,
          headers: new Headers({
            'retry-after': '3',
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': '1719792000',
          }),
          text: () => Promise.resolve('{}'),
        });
      }
      return Promise.resolve({
        ok: true, status: 200, headers: new Headers(),
        text: () => Promise.resolve('{"ok":true}'),
      });
    });

    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });

    await retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: RETRY_CONFIG,
      onRetry: (p) => retryProgress.push({ rateLimitHeaders: p.rateLimitHeaders }),
    });

    expect(retryProgress[0].rateLimitHeaders).toEqual({
      retryAfterSeconds: 3,
      remaining: 0,
      resetAtEpochSeconds: 1719792000,
    });
  });
});

describe('retryableFetch — response size cap (t/2719)', () => {
  // Mirror MAX_RESPONSE_BYTES in retry.ts. A runaway provider/proxy response previously
  // OOM-crashed the whole Node server in JsonParser::ParseJson (one bad response → server
  // down for every user); the cap rejects it cleanly instead of buffering + parsing it.
  const CAP = 25 * 1024 * 1024;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects an over-cap body by Content-Length WITHOUT reading it', async () => {
    let textRead = false;
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      headers: new Headers({ 'content-length': String(CAP + 1) }),
      text: () => { textRead = true; return Promise.resolve('unused'); },
    });
    await expect(retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: FAST_CONFIG,
    })).rejects.toThrow(/safety cap/);
    expect(textRead).toBe(false); // pre-check fires before the body is buffered
  });

  it('rejects an over-cap chunked body (no Content-Length) before parsing it', async () => {
    const huge = 'x'.repeat(CAP + 1);
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true, status: 200, headers: new Headers(),
      text: () => Promise.resolve(huge),
    });
    await expect(retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: FAST_CONFIG,
    })).rejects.toThrow(/safety cap/);
  });

  it('returns the body for an under-cap response', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true, status: 200,
      headers: new Headers({ 'content-length': '15' }),
      text: () => Promise.resolve('{"result":"ok"}'),
    });
    const result = await retryableFetch({
      label: 'test', url: 'https://example.com/api', init: { method: 'POST' },
      timeoutMs: 5000, fetchFn, config: FAST_CONFIG,
    });
    expect(result.bodyText).toBe('{"result":"ok"}');
  });
});

describe('rate-limit retry budget cap (t/3232)', () => {
  // The server path is ACA-ingress-bound: a rate-limit must surface a retryable 429 FAST, not sleep
  // ~480s (120s floor × ~4) past the ingress timeout into an opaque 500. Config-driven so CLI is untouched.
  const SERVER_CAP: RetryConfig = {
    maxRetries: 5, strategy: 'exponential', maxBackoffS: 30,
    rateLimitMaxAttempts: 2, rateLimitMaxSleepS: 30,
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it('withRetry: caps rate-limit attempts (surfaces the 429 at rateLimitMaxAttempts, not maxRetries)', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new Error('API error 429: Rate limited'); }, SERVER_CAP, 'test'))
      .rejects.toThrow('429');
    expect(calls).toBe(2); // rateLimitMaxAttempts, NOT maxRetries(5) → surfaces fast
  });

  it('withRetry: fast-fails an exhausted key pool (no retry, no sleep)', async () => {
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new Error('429: api_key_exhausted — all keys rate limited'); }, SERVER_CAP, 'test'))
      .rejects.toThrow('exhausted');
    expect(calls).toBe(1);
  });

  it('withRetry: CLI config keeps the full rate-limit budget (unchanged — no cap)', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    let calls = 0;
    await expect(withRetry(async () => { calls++; throw new Error('API error 429: Rate limited'); }, CLI_RETRY_CONFIG, 'test'))
      .rejects.toThrow('429');
    expect(calls).toBe(5); // CLI maxRetries, unchanged by t/3232
  });

  it('retryableFetch: surfaces a 429 after rateLimitMaxAttempts (not maxRetries)', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    let calls = 0;
    const fetchFn = vi.fn().mockImplementation(() => { calls++; return Promise.resolve({
      ok: false, status: 429, headers: new Headers(),
      text: () => Promise.resolve('{"error":{"message":"rate limit per minute"}}'),
    }); });
    await expect(retryableFetch({ label: 'test', url: 'https://x', init: { method: 'POST' }, timeoutMs: 5000, fetchFn, config: SERVER_CAP }))
      .rejects.toThrow(/Rate limited/);
    expect(calls).toBe(2); // capped, not maxRetries(5)
  });

  it('retryableFetch: caps a long server Retry-After so ingress is not held', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((fn: Function) => { fn(); return 0 as unknown as ReturnType<typeof setTimeout>; });
    const backoffs: number[] = [];
    let calls = 0;
    const fetchFn = vi.fn().mockImplementation(() => {
      calls++;
      if (calls === 1) return Promise.resolve({ ok: false, status: 429, headers: new Headers({ 'retry-after': '300' }), text: () => Promise.resolve('{}') });
      return Promise.resolve({ ok: true, status: 200, headers: new Headers(), text: () => Promise.resolve('{"ok":true}') });
    });
    await retryableFetch({ label: 'test', url: 'https://x', init: { method: 'POST' }, timeoutMs: 5000, fetchFn, config: SERVER_CAP, onRetry: (p) => backoffs.push(p.backoffSeconds) });
    expect(backoffs[0]).toBe(30); // Retry-After 300 capped to rateLimitMaxSleepS
  });

  it('retryableFetch: fast-fails an exhausted key pool', async () => {
    let calls = 0;
    const fetchFn = vi.fn().mockImplementation(() => { calls++; return Promise.resolve({
      ok: false, status: 429, headers: new Headers(),
      text: () => Promise.resolve('{"error":{"message":"api_key_exhausted: all keys rate limited"}}'),
    }); });
    await expect(retryableFetch({ label: 'test', url: 'https://x', init: { method: 'POST' }, timeoutMs: 5000, fetchFn, config: SERVER_CAP }))
      .rejects.toThrow(/exhausted/);
    expect(calls).toBe(1);
  });
});

describe('withTimeout leaves no timer behind (t/3970)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('clears the timer when the work resolves or rejects first', async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve('ok'), 60_000, 'work')).resolves.toBe('ok');
    await expect(withTimeout(Promise.reject(new Error('boom')), 60_000, 'work')).rejects.toThrow('boom');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still rejects when the limit passes first', async () => {
    vi.useFakeTimers();
    const result = expect(withTimeout(new Promise(() => {}), 2000, 'work')).rejects.toThrow('work timed out after 2s');
    await vi.advanceTimersByTimeAsync(2000);
    await result;
    expect(vi.getTimerCount()).toBe(0);
  });
});
