// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1554 (t/1551): the first billing failure (Gemini 402 "prepayment credits are depleted") on any stage call pauses the debate with ONE message, even
// when the caller swallows the error, instead of every later stage failing separately. The pause is the daily limit's (dailyLimitPaused: the loops stop on
// it), the error becomes the one BillingFailureError, and a second billing failure while paused sets nothing again.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const generateText = vi.fn();
const state: { dailyLimitPaused: boolean; activeDebate?: { id: string } } = { dailyLimitPaused: false, activeDebate: { id: 'd1' } };
const record = vi.fn();
vi.mock('@bridge', () => ({ api: { generateText: (...a: unknown[]) => generateText(...a), onGenerateTextProgress: () => () => {} } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../store', () => ({ useDebateStore: { getState: () => state, setState: vi.fn() } }));
vi.mock('@lib/debate/helpers', () => ({ parseAIJson: () => null }));
vi.mock('../../../prompts/debate', () => ({ entrySummarizationPrompt: () => 'prompt' }));
vi.mock('./taxonomyContext', () => ({ findNodeMetaInStore: () => undefined }));
vi.mock('./docTitles', () => ({ getDocTitles: () => ({}) }));

import { makeStageGenerate, generateTextWithProgress } from './generation';
import { isPauseError, isBillingFailure, pauseMessageFor, DAILY_LIMIT_MESSAGE } from './guards';
import { BillingFailureError, BILLING_FAILURE_CODE } from '@lib/debate/billingFailure';
import { ActionableError } from '@lib/debate/errors';

const GEMINI_402 = new Error('Gemini API error 402: Your prepayment credits are depleted. Please go to AI Studio to manage your project.');

beforeEach(() => {
  generateText.mockReset();
  record.mockReset();
  state.dailyLimitPaused = false;
});

describe('makeStageGenerate on a billing failure (t/1554)', () => {
  it('pauses the debate once with the error\'s problem and next steps, and throws the one BillingFailureError', async () => {
    generateText.mockRejectedValue(GEMINI_402);
    const set = vi.fn((partial: Record<string, unknown>) => { if ('dailyLimitPaused' in partial) state.dailyLimitPaused = partial.dailyLimitPaused as boolean; });
    const gen = makeStageGenerate(set, 'gemini-3.8-flash');
    const err = await gen('p', 'gemini-3.8-flash', {}, 'neutral evaluation').catch((e) => e);
    expect(err).toBeInstanceOf(BillingFailureError);
    expect(err.code).toBe('BILLING_FAILURE');
    const pause = set.mock.calls.map(c => c[0]).find(p => p.dailyLimitPaused === true) as { debateError: string };
    expect(pause.debateError).toMatch(/^Gemini credits are depleted/);
    expect(pause.debateError).toMatch(/Top up the Gemini account/);
    expect(pause.debateError).toMatch(/partial transcript is kept/);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ message: 'debate.paused', data: expect.objectContaining({ reason: 'billing_failure', stage: 'neutral evaluation' }) }));
  });

  it('a second billing failure while paused sets no new pause message (no cascade of messages)', async () => {
    generateText.mockRejectedValue(GEMINI_402);
    const set = vi.fn((partial: Record<string, unknown>) => { if ('dailyLimitPaused' in partial) state.dailyLimitPaused = partial.dailyLimitPaused as boolean; });
    const gen = makeStageGenerate(set, 'gemini-3.8-flash');
    await gen('p', 'm', {}, 'turn').catch(() => {});
    await gen('p', 'm', {}, 'moderator selection').catch(() => {});
    expect(set.mock.calls.filter(c => c[0].dailyLimitPaused === true)).toHaveLength(1);
  });

  it('a non-billing failure (429 quota, 503) does not pause', async () => {
    const set = vi.fn();
    const gen = makeStageGenerate(set, 'm');
    generateText.mockRejectedValue(new Error('Gemini API error 429: You exceeded your current quota'));
    await gen('p', 'm', {}, 'turn').catch(() => {});
    generateText.mockRejectedValue(Object.assign(new Error('Service unavailable'), { httpStatus: 503 }));
    await gen('p', 'm', {}, 'turn').catch(() => {});
    expect(set.mock.calls.some(c => c[0].dailyLimitPaused === true)).toBe(false);
  });
});

describe('the details of the pause (t/1560, Quality p/57#471)', () => {
  const pausing = () => vi.fn((partial: Record<string, unknown>) => { if ('dailyLimitPaused' in partial) state.dailyLimitPaused = partial.dailyLimitPaused as boolean; });

  it('the pause also clears debateGenerating, so the UI stops showing a running step', async () => {
    generateText.mockRejectedValue(GEMINI_402);
    const set = pausing();
    await makeStageGenerate(set, 'm')('p', 'm', {}, 'turn').catch(() => {});
    expect(set.mock.calls.map(c => c[0]).find(p => p.dailyLimitPaused === true)).toMatchObject({ debateGenerating: null });
  });

  it('an error that already is a BillingFailureError is rethrown as that same error, not wrapped', async () => {
    const already = new BillingFailureError({ backend: 'Gemini', detail: 'x' });
    generateText.mockRejectedValue(already);
    await expect(makeStageGenerate(pausing(), 'm')('p', 'm', {}, 'turn')).rejects.toBe(already);
  });

  it('an ActionableError that only carries the billing code (it crossed IPC) is rethrown as that same object, not wrapped', async () => {
    const coded = new ActionableError({ goal: 'g', problem: 'credits depleted', location: 'l', nextSteps: ['top up'], code: BILLING_FAILURE_CODE });
    generateText.mockRejectedValue(coded);
    const set = pausing();
    await expect(makeStageGenerate(set, 'm')('p', 'm', {}, 'turn')).rejects.toBe(coded);
    expect(set.mock.calls.some(c => c[0].dailyLimitPaused === true)).toBe(true);
  });

  it('a plain 402 Error is rethrown as a BillingFailureError whose cause is the original error', async () => {
    generateText.mockRejectedValue(GEMINI_402);
    const err = await makeStageGenerate(pausing(), 'm')('p', 'm', {}, 'turn').catch((e) => e);
    expect(err).toBeInstanceOf(BillingFailureError);
    expect(err).not.toBe(GEMINI_402);
    expect((err as BillingFailureError).innerError).toBe(GEMINI_402);
  });

  it('generateTextWithProgress (debateLoopSlice, debateReflectionSlice) pauses on a billing failure too', async () => {
    generateText.mockRejectedValue(GEMINI_402);
    const set = pausing();
    const err = await generateTextWithProgress('p', 'm', 'Safetyist is responding', set).catch((e) => e);
    expect(err).toBeInstanceOf(BillingFailureError);
    expect(set.mock.calls.map(c => c[0]).filter(p => p.dailyLimitPaused === true)).toHaveLength(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ message: 'debate.paused', data: expect.objectContaining({ reason: 'billing_failure', stage: 'Safetyist is responding' }) }));
  });

  it('generateTextWithProgress leaves a non-billing failure alone', async () => {
    generateText.mockRejectedValue(new Error('boom'));
    const set = pausing();
    await expect(generateTextWithProgress('p', 'm', 'a', set)).rejects.toThrow('boom');
    expect(set.mock.calls.some(c => c[0].dailyLimitPaused === true)).toBe(false);
  });
});

describe('pause guards (t/1554)', () => {
  it('classify billing and daily-limit as pauses, and give each its own message', () => {
    expect(isBillingFailure(GEMINI_402)).toBe(true);
    expect(isBillingFailure(new Error('Gemini API error 429: exceeded your current quota'))).toBe(false);
    const daily = Object.assign(new Error('limit'), { limitType: 'tokens_per_day' });
    expect(isPauseError(daily)).toBe(true);
    expect(pauseMessageFor(daily)).toBe(DAILY_LIMIT_MESSAGE);
    expect(isPauseError(GEMINI_402)).toBe(true);
    expect(pauseMessageFor(GEMINI_402)).toMatch(/^Gemini credits are depleted/);
    expect(isPauseError(new Error('boom'))).toBe(false);
  });
});
