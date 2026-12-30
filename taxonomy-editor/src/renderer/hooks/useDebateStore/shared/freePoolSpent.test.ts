// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3730: a spent free pool pauses the debate with its own line and is never retried; a short rate limit still is.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ generateText: vi.fn() }));
vi.mock('@bridge', () => ({ api: { generateText: h.generateText, onGenerateTextProgress: () => () => {} }, setActiveDebateId: vi.fn(), isElectronMode: () => false }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

await import('../store');
const { generateTextWithProgress, makeStageGenerate } = await import('./generation');
const { isPauseError, pauseMessageFor } = await import('./guards');
const { classifyAiRetry } = await import('../../../utils/retryClassifier');
const { anonRefusalFromBody, FREE_POOL_DEBATE_LINES_SIGNED_IN } = await import('../../../bridge/anonLimit');
const { setSessionAnonymous } = await import('../../../bridge/sessionAnonymity');

const body = { error: 'free_pool_exhausted', message: 'server words', resetsAt: '2026-12-31T00:00:00.000Z' };
/** Shaped as web-bridge's 429 interceptor throws it. */
const spent = () => Object.assign(new Error('server words'), { httpStatus: 429, retryAfterS: 60, limitType: '', resetsAt: body.resetsAt, anonRefusal: anonRefusalFromBody(429, body)! });
const short = () => Object.assign(new Error('Rate limit exceeded. Retry in 3s.'), { httpStatus: 429, retryAfterS: 3, limitType: '' });

beforeEach(() => { h.generateText.mockReset(); setSessionAnonymous(true); });
afterEach(() => setSessionAnonymous(true));

describe('a spent free pool (t/3730)', () => {
  it('is not retried, and pauses with Design\'s line naming the reset time', () => {
    expect(classifyAiRetry(spent())).toEqual({ retryable: false, reason: 'non_retryable' });
    expect(isPauseError(spent())).toBe(true);
    expect(pauseMessageFor(spent())).toMatch(/^Free debates are used up for now\. Sign in and add your own Gemini key, or try again after .+\.$/);
    setSessionAnonymous(false);
    expect(pauseMessageFor(spent())).toMatch(/^Free AI access is used up for now\. Add your own Gemini key, or try again after .+\.$/);
    expect(pauseMessageFor(Object.assign(spent(), { resetsAt: undefined }))).toBe(FREE_POOL_DEBATE_LINES_SIGNED_IN.free_pool_exhausted);
  });

  it.each([
    ['a plain call', (set: () => void) => generateTextWithProgress('p', 'gemini-3.5-flash-lite', 'a', set)],
    ['a stage call', (set: () => void) => makeStageGenerate(set, 'gemini-3.5-flash-lite')('p', '', {}, 'a')],
  ])('pauses the debate at once on %s', async (_name, call) => {
    h.generateText.mockRejectedValue(spent());
    const set = vi.fn();
    await expect(call(set)).rejects.toThrow('server words');
    expect(h.generateText).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ dailyLimitPaused: true, debateError: expect.stringMatching(/used up for now/) }));
  });

  it('leaves a short rate limit retrying as before', () => {
    expect(classifyAiRetry(short())).toEqual({ retryable: true, reason: 'rate_limit' });
    expect(isPauseError(short())).toBe(false);
  });
});
