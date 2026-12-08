// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1551: a provider billing failure (402, credits depleted) is account-level. One clear error, and the engine stops.
import { describe, it, expect, vi } from 'vitest';

vi.mock('./calibrationLogger.js', async (importOriginal) =>
  (await import('./__tests__/hermeticCalibration.js')).hermeticCalibrationLogger(importOriginal));
import { DebateEngine } from './debateEngine.js';
import { detectBillingFailure, BillingFailureError, isBillingFailureError, BILLING_FAILURE_CODE } from './billingFailure.js';
import { ActionableError } from './errors.js';
import type { ExtendedAIAdapter } from './aiAdapter.js';
import { createMinimalTaxonomy, createDefaultConfig } from './debateEngine.testHelpers.js';

const GEMINI_402 = new Error('Gemini API error 402: {"error":{"code":402,"message":"Your prepayment credits are depleted. Please go to AI Studio","status":"RESOURCE_EXHAUSTED"}}');

describe('detectBillingFailure', () => {
  it('recognises the Gemini 402 and names the backend', () => {
    expect(detectBillingFailure(GEMINI_402)).toMatchObject({ backend: 'Gemini' });
  });

  it.each([
    ['Claude credit balance', new Error('Anthropic API error 400: Your credit balance is too low to access the API')],
    ['payment required', new Error('OpenAI API error: Payment Required')],
    ['a status property', Object.assign(new Error('boom'), { status: 402 })],
    ['an httpStatus property', Object.assign(new Error('boom'), { httpStatus: 402 })],
  ])('recognises %s', (_label, err) => {
    expect(detectBillingFailure(err)).not.toBeNull();
  });

  it.each([
    ['a rate limit', new Error('Gemini API error 429: You exceeded your current quota, please check your plan')],
    ['a 503', new Error('Gemini API error 503: unavailable')],
    ['a 402 inside a sequence number', new Error('stage seq 402 failed to parse')],
    ['a timeout', new Error('Request timed out after 120s')],
    ['a non-error value', 'plain string'],
    ['undefined', undefined],
  ])('does not treat %s as billing', (_label, err) => {
    expect(detectBillingFailure(err)).toBeNull();
  });
});

describe('BillingFailureError', () => {
  it('carries the stable code, 402, a message a user can act on, and is an ActionableError', () => {
    const e = new BillingFailureError({ backend: 'Gemini', detail: 'x' }, GEMINI_402);
    expect(e).toBeInstanceOf(ActionableError);
    expect(e.code).toBe(BILLING_FAILURE_CODE);
    expect(e.httpStatus).toBe(402);
    expect(e.problem).toContain('Gemini credits are depleted');
    expect(e.nextSteps.join(' ')).toContain('AI Studio');
    expect(isBillingFailureError(e)).toBe(true);
    expect(isBillingFailureError(new ActionableError({ goal: 'g', problem: 'p', location: 'l', nextSteps: [] }))).toBe(false);
  });

  it('is detected as itself and keeps its backend', () => {
    const e = new BillingFailureError({ backend: 'Claude', detail: 'd' });
    expect(detectBillingFailure(e)).toEqual({ backend: 'Claude', detail: 'd' });
  });
});

describe('engine stops on a billing failure (t/1551)', () => {
  const make = (over: Parameters<typeof createDefaultConfig>[0] = {}) => {
    let calls = 0;
    const adapter: ExtendedAIAdapter = {
      async generateText() { calls++; throw GEMINI_402; },
      registry: { backends: [], models: [] },
    };
    const engine = new DebateEngine(createDefaultConfig({ rounds: 1, ...over }), adapter, createMinimalTaxonomy());
    return { engine: engine as unknown as { generate: (p: string, l: string) => Promise<string>; checkAborted: () => void }, calls: () => calls };
  };

  it('a 402 becomes one BillingFailureError, and the next checkAborted throws that same error', async () => {
    const { engine } = make();
    const first = await engine.generate('p', 'label').catch(e => e);
    expect(first).toBeInstanceOf(BillingFailureError);
    let stop: unknown;
    try { engine.checkAborted(); } catch (e) { stop = e; }
    expect(stop).toBe(first);
  });

  it('with a fallback chain configured the debate is not stopped (failover may still succeed)', async () => {
    const { engine } = make({ fallbackChain: ['other-model'] });
    const first = await engine.generate('p', 'label').catch(e => e);
    expect(first).toBeInstanceOf(BillingFailureError); // still classified
    expect(() => engine.checkAborted()).not.toThrow();
  });

  it('other failures do not stop the debate', async () => {
    const adapter: ExtendedAIAdapter = { async generateText() { throw new Error('Gemini API error 503: unavailable'); }, registry: { backends: [], models: [] } };
    const engine = new DebateEngine(createDefaultConfig({ rounds: 1 }), adapter, createMinimalTaxonomy()) as unknown as { generate: (p: string, l: string) => Promise<string>; checkAborted: () => void };
    await expect(engine.generate('p', 'label')).rejects.toThrow(/503/);
    expect(() => engine.checkAborted()).not.toThrow();
  });
});
