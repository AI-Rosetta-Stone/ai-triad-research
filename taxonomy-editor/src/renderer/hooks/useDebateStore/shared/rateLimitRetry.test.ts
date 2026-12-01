// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/916 (TL ruling t/914#2): the turn pipeline retries a short 429 (retry_after <= 10 s, at most 2 retries per
// call), honouring retry_after, with a visible retrying state; anything else fails as before.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ record: vi.fn(), generateText: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('@bridge', () => ({ api: { generateText: (...a: unknown[]) => h.generateText(...a), onGenerateTextProgress: () => () => {} } }));
vi.mock('../store', () => ({ useDebateStore: { getState: () => ({ debateWarnings: [] }), setState: vi.fn() } }));
vi.mock('@lib/debate/helpers', () => ({ parseAIJson: () => null }));
vi.mock('../../../prompts/debate', () => ({ entrySummarizationPrompt: () => 'prompt' }));
vi.mock('./taxonomyContext', () => ({ findNodeMetaInStore: () => undefined }));
vi.mock('./docTitles', () => ({ getDocTitles: () => ({}) }));

import { withShort429Retry, shortRetryAfterS, abortableSleep, debateGenerateText, SHORT_429_MAX_RETRIES } from './rateLimitRetry';
import { generateTextWithProgress, makeStageGenerate } from './generation';
import { cancelAndResetAbort, newAbortController } from './guards';

/** The error web-bridge's 429 interceptor throws (handleRateLimitResponse + throwHttpError). */
const rateLimited = (retryAfterS: number, limitType = 'requests_per_minute') =>
  Object.assign(new Error(`Rate limit exceeded. Retry in ${retryAfterS}s.`), { httpStatus: 429, retryAfterS, limitType, rateLimitSource: 'per_ip_rpm' });

beforeEach(() => {
  h.record.mockClear();
  h.generateText.mockReset();
  cancelAndResetAbort();
});

describe('shortRetryAfterS (t/916)', () => {
  it('accepts a 429 with retry_after up to 10 s', () => {
    expect(shortRetryAfterS(rateLimited(1))).toBe(1);
    expect(shortRetryAfterS(rateLimited(10))).toBe(10);
  });
  it('rejects a longer wait, a daily-token limit, other statuses and plain errors', () => {
    expect(shortRetryAfterS(rateLimited(11))).toBeNull();
    expect(shortRetryAfterS(rateLimited(3, 'tokens_per_day'))).toBeNull();
    expect(shortRetryAfterS(Object.assign(new Error('x'), { httpStatus: 503, retryAfterS: 2 }))).toBeNull();
    expect(shortRetryAfterS(new Error('boom'))).toBeNull();
  });
});

describe('withShort429Retry (t/916)', () => {
  const sleep = vi.fn(async () => {});
  beforeEach(() => sleep.mockClear());

  it('waits the server retry_after, shows the retrying state, records a WARN and succeeds', async () => {
    const call = vi.fn().mockRejectedValueOnce(rateLimited(4)).mockResolvedValueOnce('ok');
    const onRetrying = vi.fn();
    await expect(withShort429Retry(call, { label: 'Drafting', onRetrying, sleep })).resolves.toBe('ok');
    expect(sleep).toHaveBeenCalledWith(4000, undefined);
    expect(onRetrying).toHaveBeenCalledWith(expect.stringContaining('retrying in 4s (1/2)'));
    expect(h.record.mock.calls[0][0]).toMatchObject({ type: 'ai.retry', level: 'warn', data: { retry_after_s: 4, retry: 1 } });
  });

  it('retries at most twice, then fails with the third 429', async () => {
    const third = rateLimited(2);
    const call = vi.fn().mockRejectedValueOnce(rateLimited(2)).mockRejectedValueOnce(rateLimited(2)).mockRejectedValueOnce(third);
    await expect(withShort429Retry(call, { label: 'x', onRetrying: vi.fn(), sleep })).rejects.toBe(third);
    expect(call).toHaveBeenCalledTimes(SHORT_429_MAX_RETRIES + 1);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('a long retry_after, a daily-token 429 and a non-429 fail at once, with no wait', async () => {
    for (const err of [rateLimited(30), rateLimited(2, 'tokens_per_day'), new Error('upstream 500')]) {
      const call = vi.fn().mockRejectedValue(err);
      await expect(withShort429Retry(call, { label: 'x', onRetrying: vi.fn(), sleep })).rejects.toBe(err);
      expect(call).toHaveBeenCalledTimes(1);
    }
    expect(sleep).not.toHaveBeenCalled();
  });

  it('a cancel during the wait rejects as a cancellation and makes no further call', async () => {
    const ctrl = new AbortController();
    const call = vi.fn().mockRejectedValueOnce(rateLimited(5)).mockResolvedValue('late');
    const p = withShort429Retry(call, { label: 'x', onRetrying: vi.fn(), signal: ctrl.signal });
    await Promise.resolve();
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ cancelled: true });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('abortableSleep resolves after the wait', async () => {
    vi.useFakeTimers();
    const p = abortableSleep(3000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(p).resolves.toBeUndefined();
    vi.useRealTimers();
  });
});

describe('the turn pipeline uses it (t/916)', () => {
  it('makeStageGenerate retries a short 429 and returns the retried text; the activity line shows the retry, then resets', async () => {
    vi.useFakeTimers();
    newAbortController();
    h.generateText.mockRejectedValueOnce(rateLimited(2)).mockResolvedValueOnce({ text: 'draft' });
    const set = vi.fn();
    const gen = makeStageGenerate(set, 'model');
    const p = gen('prompt', 'model', {}, 'Drafting');
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toBe('draft');
    const activities = set.mock.calls.map(c => (c[0] as { debateActivity?: unknown }).debateActivity).filter(a => a !== undefined);
    expect(activities).toContain('Drafting: rate limited by this server, retrying in 2s (1/2)');
    expect(activities.at(-1)).toBeNull(); // the finally block clears it, as before
    expect(h.generateText).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('generateTextWithProgress fails as before on a long retry_after', async () => {
    const err = rateLimited(45);
    h.generateText.mockRejectedValue(err);
    await expect(generateTextWithProgress('p', 'm', 'Moderator', vi.fn())).rejects.toBe(err);
    expect(h.generateText).toHaveBeenCalledTimes(1);
  });
});

// Quality survivor from #5718: nothing pinned guards.ts's mirror into debateAbortSignal.ts, so removing both
// setDebateAbortSignal calls (or passing an undefined signal in debateGenerateText) stayed green.
describe('a debate cancel ends the retry wait of a background AI call (t/916)', () => {
  it('debateGenerateText stops waiting when the debate AbortController is cancelled', async () => {
    newAbortController();
    h.generateText.mockRejectedValue(rateLimited(8));
    const p = debateGenerateText('claim extraction', 'prompt', 'model');
    await vi.waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    cancelAndResetAbort();
    await expect(p).rejects.toMatchObject({ cancelled: true });
    expect(h.generateText).toHaveBeenCalledTimes(1); // no second call after the cancel
  });

  it('with no active debate controller a short 429 is still retried', async () => {
    vi.useFakeTimers();
    cancelAndResetAbort();
    h.generateText.mockRejectedValueOnce(rateLimited(2)).mockResolvedValueOnce({ text: 'ok' });
    const p = debateGenerateText('claim extraction', 'prompt', 'model');
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toMatchObject({ text: 'ok' });
    vi.useRealTimers();
  });
});
