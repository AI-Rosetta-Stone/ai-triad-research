// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1551: a provider billing failure (402, credits depleted) is account-level. One clear error, and the engine stops.
import { describe, it, expect, vi } from 'vitest';

vi.mock('./calibrationLogger.js', async (importOriginal) =>
  (await import('./__tests__/hermeticCalibration.js')).hermeticCalibrationLogger(importOriginal));
vi.mock('../ai-client/usageRegistry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai-client/usageRegistry.js')>()),
  callByUsage: vi.fn(async () => { throw new Error('Gemini API error 402: Your prepayment credits are depleted'); }),
}));
import { DebateEngine } from './debateEngine.js';
import { detectBillingFailure, BillingFailureError, isBillingFailureError, BILLING_FAILURE_CODE } from './billingFailure.js';
import { ActionableError } from './errors.js';
import type { ExtendedAIAdapter } from './aiAdapter.js';
import { createMinimalTaxonomy, createDefaultConfig } from './debateEngine.testHelpers.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the engine's topic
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
    const engine = new DebateEngine(createDefaultConfig({ rounds: 1, ...over }), adapter, createMinimalTaxonomy(), BUILTIN_AI_CONTEXT);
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
    const engine = new DebateEngine(createDefaultConfig({ rounds: 1 }), adapter, createMinimalTaxonomy(), BUILTIN_AI_CONTEXT) as unknown as { generate: (p: string, l: string) => Promise<string>; checkAborted: () => void };
    await expect(engine.generate('p', 'label')).rejects.toThrow(/503/);
    expect(() => engine.checkAborted()).not.toThrow();
  });
});

describe('detection patterns, one at a time (t/1558)', () => {
  it.each([
    ['error 402', 'Gemini API error 402: x'],
    ['status 402', 'request failed with status 402'],
    ['status: 402', 'status: 402 from upstream'],
    ['http 402', 'HTTP 402 returned'],
    ['json code 402', 'Gemini API error {"error":{"code":402,"message":"m"}}'],
    ['code 402', 'provider replied code 402'],
    ['payment required', 'Payment Required'],
    ['prepayment credits depleted', 'Your prepayment credits are depleted'],
    ['credit balance too low', 'Your credit balance is too low'],
    ['insufficient credits', 'Insufficient credits on the account'],
    ['insufficient funds', 'insufficient funds'],
  ])('matches %s', (_label, msg) => {
    expect(detectBillingFailure(new Error(msg))).not.toBeNull();
  });

  it('does not match prose that merely contains 402 and a colon (Claim 402: ...)', () => {
    expect(detectBillingFailure(new Error('Claim 402: the policy is unclear'))).toBeNull();
    expect(detectBillingFailure(new Error('node 402: failed to extract'))).toBeNull();
  });

  it('names the provider from "<Name> API error", and falls back to "the AI provider"', () => {
    expect(detectBillingFailure(new Error('Anthropic API error 402: x'))?.backend).toBe('Anthropic');
    expect(detectBillingFailure(new Error('payment required'))?.backend).toBe('the AI provider');
  });

  it('bounds the detail to 300 characters and collapses whitespace', () => {
    const d = detectBillingFailure(new Error('Gemini API error 402: ' + 'x   '.repeat(200)))!.detail;
    expect(d.length).toBeLessThanOrEqual(300);
    expect(d).not.toContain('  ');
  });
});

describe('every engine call site classifies a 402 (t/1558)', () => {
  const adapter402: ExtendedAIAdapter = { async generateText() { throw GEMINI_402; }, registry: { backends: [], models: [] } };
  type Private = Record<string, (...a: unknown[]) => Promise<unknown>> & { _billingFailure?: unknown; checkAborted: () => void };
  const make = (over: Parameters<typeof createDefaultConfig>[0] = {}) =>
    new DebateEngine(createDefaultConfig({ rounds: 1, ...over }), adapter402, createMinimalTaxonomy(), BUILTIN_AI_CONTEXT) as unknown as Private;

  it.each([
    ['generateWithModel', (e: Private) => e.generateWithModel('p', 'label', 'm')],
    ['generate', (e: Private) => e.generate('p', 'label')],
    ['generateWithEvaluator', (e: Private) => e.generateWithEvaluator('p', 'label')],
    ['stageGenerate', (e: Private) => e.stageGenerate('p', 'm', {}, 'label')],
  ])('%s throws a BillingFailureError and records it', async (_name, call) => {
    const e = make();
    const err = await call(e).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(BillingFailureError);
    expect(e._billingFailure).toBe(err);
  });

  it('generateViaUsage throws a BillingFailureError and records it', async () => {
    const e = make({ usageDeps: {} as never });
    const err = await e.generateViaUsage('synthesis.glossary', 'p', 'label').catch((x: unknown) => x);
    expect(err).toBeInstanceOf(BillingFailureError);
    expect(e._billingFailure).toBe(err);
  });

  it('only the first billing failure is kept (a later 402 does not replace it)', async () => {
    const e = make();
    const first = await e.generate('p', 'l1').catch((x: unknown) => x);
    const second = await e.generateWithEvaluator('p', 'l2').catch((x: unknown) => x);
    expect(second).toBe(first);
    expect(e._billingFailure).toBe(first);
  });

  it('a rate limit still starts the backoff through noteCallFailure', async () => {
    const adapter429: ExtendedAIAdapter = { async generateText() { throw new Error('Gemini API error 429: rate limited'); }, registry: { backends: [], models: [] } };
    const e = new DebateEngine(createDefaultConfig({ rounds: 1 }), adapter429, createMinimalTaxonomy(), BUILTIN_AI_CONTEXT) as unknown as Private & { _rateLimitBackoffMs: number };
    await e.generate('p', 'label').catch(() => undefined);
    expect(e._rateLimitBackoffMs).toBeGreaterThan(0);
    expect(() => e.checkAborted()).not.toThrow();
  });
});
