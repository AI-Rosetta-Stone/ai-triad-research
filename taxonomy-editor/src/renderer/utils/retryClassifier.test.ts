// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { classifyAiRetry, retryReasonLabel, parseRetryAfterMs } from './retryClassifier';

// Helper: build an error carrying an httpStatus (as the bridge attaches it).
function httpErr(status: number, message = 'boom'): Error & { httpStatus: number } {
  return Object.assign(new Error(message), { httpStatus: status });
}

describe('classifyAiRetry (t/2492) — transient failures retry, terminal ones do not', () => {
  it('429 rate-limit is retryable (reason: rate_limit)', () => {
    expect(classifyAiRetry(httpErr(429))).toEqual({ retryable: true, reason: 'rate_limit' });
  });

  it('a billing failure (Gemini 402 credits depleted) is NOT retryable and has its own reason (t/1554)', () => {
    const gemini = new Error('Gemini API error 402: Your prepayment credits are depleted.');
    expect(classifyAiRetry(gemini)).toEqual({ retryable: false, reason: 'billing' });
    expect(classifyAiRetry(Object.assign(new Error('x'), { httpStatus: 402 }))).toEqual({ retryable: false, reason: 'billing' });
    expect(classifyAiRetry(new Error('Claude API error: Your credit balance is too low'))).toEqual({ retryable: false, reason: 'billing' });
    // a 429 quota is a rate limit that clears by waiting: still retryable, not billing
    expect(classifyAiRetry(Object.assign(new Error('You exceeded your current quota'), { httpStatus: 429 }))).toEqual({ retryable: true, reason: 'rate_limit' });
  });

  it('daily-limit is NOT retryable even though it surfaces as 429', () => {
    const err = Object.assign(new Error('Daily limit'), { httpStatus: 429, limitType: 'tokens_per_day' });
    expect(classifyAiRetry(err)).toEqual({ retryable: false, reason: 'non_retryable' });
  });

  it.each([502, 503, 504, 529])('transient 5xx %i is retryable (reason: server)', (status) => {
    expect(classifyAiRetry(httpErr(status))).toEqual({ retryable: true, reason: 'server' });
  });

  it.each([400, 401, 403, 422, 500])('terminal HTTP %i is NOT retryable', (status) => {
    expect(classifyAiRetry(httpErr(status))).toEqual({ retryable: false, reason: 'non_retryable' });
  });

  // The PI-reported case: a ~3-minute failure with no httpStatus.
  it('AbortError (request timeout) is retryable (reason: timeout)', () => {
    const err = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(classifyAiRetry(err)).toEqual({ retryable: true, reason: 'timeout' });
  });

  it.each([
    'Request timed out after 180s',
    'ETIMEDOUT',
    'deadline exceeded',
  ])('timeout message %j is retryable (reason: timeout)', (message) => {
    expect(classifyAiRetry(new Error(message))).toEqual({ retryable: true, reason: 'timeout' });
  });

  it.each([
    'TypeError: Failed to fetch',
    'fetch failed',
    'ECONNRESET',
    'socket hang up',
  ])('network message %j is retryable (reason: network)', (message) => {
    expect(classifyAiRetry(new Error(message))).toEqual({ retryable: true, reason: 'network' });
  });

  it('content/schema errors (no httpStatus, not timeout/network) are NOT retryable', () => {
    expect(classifyAiRetry(new Error('Cannot parse JSON after all repair attempts'))).toEqual({
      retryable: false, reason: 'non_retryable',
    });
  });

  it('an unrecognized bare error is NOT retryable (fail closed)', () => {
    expect(classifyAiRetry('something odd')).toEqual({ retryable: false, reason: 'non_retryable' });
    expect(classifyAiRetry(undefined)).toEqual({ retryable: false, reason: 'non_retryable' });
  });
});

describe('retryReasonLabel (t/2492)', () => {
  it('words the billing reason (t/1560)', () => {
    expect(retryReasonLabel('billing')).toBe('could not run because the account has no credits');
  });
  it('produces distinct human labels per reason', () => {
    expect(retryReasonLabel('rate_limit')).toMatch(/rate limited/i);
    expect(retryReasonLabel('server')).toMatch(/server error/i);
    expect(retryReasonLabel('timeout')).toMatch(/timed out/i);
    expect(retryReasonLabel('network')).toMatch(/network/i);
    expect(retryReasonLabel('non_retryable')).toMatch(/failed/i);
  });
});

describe('parseRetryAfterMs (t/3048) — structured retry window for FR data + backoff', () => {
  it.each([
    ['Rate limited. Retry in 8s', 8000],
    ['429 Too Many Requests — Retry in 11s before the next attempt', 11000],
    ['Retry in 120s', 120000],
  ])('parses %j → %ims', (message, expected) => {
    expect(parseRetryAfterMs(new Error(message))).toBe(expected);
    expect(parseRetryAfterMs(message)).toBe(expected); // also works on a bare string
  });

  it('returns undefined when no retry window is advertised', () => {
    expect(parseRetryAfterMs(new Error('Rate limited, please slow down'))).toBeUndefined();
    expect(parseRetryAfterMs(new Error('boom'))).toBeUndefined();
    expect(parseRetryAfterMs(undefined)).toBeUndefined();
  });
});
