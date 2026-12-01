// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/916 (TL p/10#384): claim extraction's AI call takes the same short-429 retry as the turn pipeline
// (an.extract.failed in the PI's dump came from a 429 with retry_after of a few seconds).

import { describe, it, expect, vi, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn(), record: vi.fn() }));
vi.mock('@bridge', async (importOriginal) => {
  const real = await importOriginal<typeof import('@bridge')>();
  return { ...real, api: { ...real.api, generateText: (...a: unknown[]) => h.generateText(...a) } };
});
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));

const { performExtractionCall } = await import('./argumentNetwork');

const rateLimited = (retryAfterS: number) =>
  Object.assign(new Error(`Rate limit exceeded. Retry in ${retryAfterS}s.`), { httpStatus: 429, retryAfterS, limitType: 'requests_per_minute', rateLimitSource: 'per_user_rpm' });

afterEach(() => { vi.useRealTimers(); h.generateText.mockReset(); h.record.mockClear(); });

describe('claim extraction retries a short 429 (t/916)', () => {
  it('waits the retry_after, retries once, returns the text and records the ai.retry WARN', async () => {
    vi.useFakeTimers();
    h.generateText.mockRejectedValueOnce(rateLimited(3)).mockResolvedValueOnce({ text: '{"claims":[]}' });
    const trace = {} as Parameters<typeof performExtractionCall>[6];
    const p = performExtractionCall('prompt', 'model', 'call-1', 'entry-1', 'accelerationist', { id: 'debate-1' } as Parameters<typeof performExtractionCall>[5], trace);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(p).resolves.toBe('{"claims":[]}');
    expect(h.generateText).toHaveBeenCalledTimes(2);
    expect(h.record.mock.calls.some(c => c[0].type === 'ai.retry' && c[0].data?.purpose === 'claim extraction')).toBe(true);
  });
});
