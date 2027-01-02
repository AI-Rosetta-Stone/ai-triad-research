// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293: the production side of the hosted round titles pass: the plan (model, prices, spend estimate), the cost of a run, and the ONE model call.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  usage: { model: 'gemini-3.5-flash-lite', maxTokens: 2048, timeoutMs: 30000, temperature: 0.2 } as Record<string, unknown> | null,
  registry: { backends: [], models: [{ id: 'gemini-3.5-flash-lite', apiModelId: 'gemini-3.5-flash-lite', label: 'L', backend: 'gemini' }], pricing: { 'gemini-3.5-flash-lite': { inputPer1M: 0.3, outputPer1M: 2.5 } } } as Record<string, unknown>,
  generateCalls: [] as unknown[][],
  generateImpl: null as null | ((...a: unknown[]) => Promise<unknown>),
  runInput: null as null | { topic: string; transcript: unknown[]; model?: string; pricing?: unknown; maxTokens: number; generate: (p: string) => Promise<unknown>; warn: (...a: unknown[]) => void },
  warn: vi.fn(),
  callsInRun: 0,
}));

vi.mock('../logger.js', () => ({ log: { api: { warn: h.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../config.js', () => ({ getProjectRoot: () => '/repo' }));
vi.mock('../../../../lib/ai-client/usageRegistry.js', () => ({ getUsage: () => { if (!h.usage) throw Object.assign(new Error('Unknown UsageID'), { code: 'UNKNOWN_USAGE' }); return h.usage; } }));
vi.mock('../ai/aiBackends.js', () => ({
  getModelRegistry: () => h.registry,
  generateText: async (...a: unknown[]) => { h.generateCalls.push(a); return h.generateImpl ? h.generateImpl(...a) : { text: '[]', tokenUsage: { inputTokens: 100, outputTokens: 20 }, servedModel: 'gemini-3.5-flash-lite' }; },
}));
vi.mock('../../../../lib/debate/roundTitles.js', async (orig) => {
  const actual = await orig<typeof import('../../../../lib/debate/roundTitles.js')>();
  return { ...actual, runRoundTitles: async (input: never) => { h.runInput = input; for (let i = 0; i < h.callsInRun; i++) await (input as { generate: (p: string) => Promise<unknown> }).generate(`p${i}`); return { round_titles_attempt: { at: 't', outcome: 'stored' } }; } };
});

import { planRoundTitles, actualMicroUsd, runRoundTitlesPass } from '../ai/roundTitlesPass.js';
import { roundTitlesTokenEstimate } from '../../../../lib/debate/roundTitles.js';

const TRANSCRIPT = [
  { id: 'e1', type: 'opening', speaker: 'accelerationist', content: 'Pausing costs lives.' },
  { id: 'e2', type: 'opening', speaker: 'safetyist', content: 'Racing costs lives.' },
  { id: 'e3', type: 'concluding', speaker: 'system', content: 'done' },
] as never;
const INPUT = { topic: 'Should AI be paused?', transcript: TRANSCRIPT };

beforeEach(() => {
  h.usage = { model: 'gemini-3.5-flash-lite', maxTokens: 2048, timeoutMs: 30000, temperature: 0.2 };
  h.registry = { backends: [], models: [{ id: 'gemini-3.5-flash-lite', apiModelId: 'gemini-3.5-flash-lite', label: 'L', backend: 'gemini' }], pricing: { 'gemini-3.5-flash-lite': { inputPer1M: 0.3, outputPer1M: 2.5 } } };
  h.generateCalls.length = 0; h.generateImpl = null; h.runInput = null; h.callsInRun = 0; h.warn.mockClear();
});

describe('planRoundTitles', () => {
  it('resolves the model, the output cap, the timeout, the registry prices, and the spend estimate in micro-dollars', () => {
    const plan = planRoundTitles(INPUT);
    expect(plan).toMatchObject({ model: 'gemini-3.5-flash-lite', maxTokens: 2048, timeoutMs: 30000, temperature: 0.2, pricing: { inputPer1M: 0.3, outputPer1M: 2.5 } });
    const t = roundTitlesTokenEstimate(INPUT.topic, TRANSCRIPT, 2048);
    expect(Math.abs(plan.estimateMicroUsd! - Math.round(t.inputTokens * 0.3 + t.outputTokens * 2.5))).toBeLessThanOrEqual(1); // estimateCost rounds the dollars
  });

  it('the estimate follows the registry price (a price change tightens the gate with no code change)', () => {
    const before = planRoundTitles(INPUT).estimateMicroUsd!;
    (h.registry.pricing as Record<string, unknown>)['gemini-3.5-flash-lite'] = { inputPer1M: 0.6, outputPer1M: 5 };
    expect(planRoundTitles(INPUT).estimateMicroUsd!).toBeGreaterThan(before);
  });

  it('an unresolvable usage is model undefined (the pass records disabled), no estimate, and a WARN with the code only', () => {
    h.usage = null;
    const plan = planRoundTitles(INPUT);
    expect(plan.model).toBeUndefined();
    expect(plan.estimateMicroUsd).toBeNull();
    expect(plan.pricing).toBeUndefined();
    expect(JSON.stringify(h.warn.mock.calls)).toContain('UNKNOWN_USAGE');
  });

  it('a model with no registry price has no pricing and no estimate (the pass records skipped, nothing is reserved)', () => {
    h.registry = { ...h.registry, pricing: {} };
    const plan = planRoundTitles(INPUT);
    expect(plan.model).toBe('gemini-3.5-flash-lite');
    expect(plan.pricing).toBeUndefined();
    expect(plan.estimateMicroUsd).toBeNull();
  });

  it('a usage without maxTokens gets the 2048 cap, so the spend estimate is never zero-output', () => {
    h.usage = { model: 'gemini-3.5-flash-lite' };
    expect(planRoundTitles(INPUT).maxTokens).toBe(2048);
  });
});

describe('actualMicroUsd', () => {
  const plan = { model: 'm', maxTokens: 1, timeoutMs: undefined, temperature: undefined, pricing: { inputPer1M: 0.3, outputPer1M: 2.5 }, estimateMicroUsd: 1 };
  it('is USD per 1M tokens times tokens (exactly micro-dollars), at least 1', () => {
    expect(actualMicroUsd(plan, { inputTokens: 1000, outputTokens: 400 })).toBe(1300);
    expect(actualMicroUsd(plan, { inputTokens: 1, outputTokens: 0 })).toBe(1);
  });
  it('is null with no tokens reported or no prices', () => {
    expect(actualMicroUsd(plan, { inputTokens: 0, outputTokens: 0 })).toBeNull();
    expect(actualMicroUsd({ ...plan, pricing: undefined }, { inputTokens: 5, outputTokens: 5 })).toBeNull();
  });
});

describe('runRoundTitlesPass', () => {
  it('hands the pass the model, prices, cap and the STORED topic and transcript, and returns its result with the tokens the call used', async () => {
    const plan = planRoundTitles(INPUT);
    const out = await runRoundTitlesPass(INPUT, plan);
    expect(h.runInput).toMatchObject({ topic: INPUT.topic, model: 'gemini-3.5-flash-lite', pricing: { inputPer1M: 0.3, outputPer1M: 2.5 }, maxTokens: 2048 });
    expect(h.runInput!.transcript).toBe(TRANSCRIPT);
    expect(out.result.round_titles_attempt.outcome).toBe('stored');
    await h.runInput!.generate('PROMPT ONE');
    await h.runInput!.generate('PROMPT TWO');
    expect(h.generateCalls).toHaveLength(2);
  });

  it('the ONE model call: the usage\'s own model, its timeout, temperature and cap, the caller\'s key, and NO fallback chain', async () => {
    const plan = planRoundTitles(INPUT);
    const out = await runRoundTitlesPass(INPUT, plan, 'MY-OWN-KEY');
    const text = await h.runInput!.generate('A PROMPT');
    expect(h.generateCalls[0]).toEqual(['A PROMPT', 'gemini-3.5-flash-lite', undefined, 30000, 'MY-OWN-KEY', { temperature: 0.2, maxTokens: 2048, noFallback: true }]);
    expect(text).toEqual({ text: '[]', model: 'gemini-3.5-flash-lite' });
    void out;
  });

  it('the tokens of every call are summed and the serving model is reported', async () => {
    h.callsInRun = 2;
    h.generateImpl = async () => ({ text: 'x', tokenUsage: { inputTokens: 100, outputTokens: 20 }, servedModel: 'served-model' });
    const out = await runRoundTitlesPass(INPUT, planRoundTitles(INPUT));
    expect(out.usage).toEqual({ inputTokens: 200, outputTokens: 40 });
    expect(out.servedModel).toBe('served-model');
  });

  it('a call that reports no usage adds nothing', async () => {
    h.callsInRun = 1;
    h.generateImpl = async () => ({ text: 'x', servedModel: 'm' });
    expect((await runRoundTitlesPass(INPUT, planRoundTitles(INPUT))).usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('a usage with no temperature does not send one', async () => {
    h.usage = { model: 'gemini-3.5-flash-lite', maxTokens: 500 };
    const plan = planRoundTitles(INPUT);
    await runRoundTitlesPass(INPUT, plan);
    await h.runInput!.generate('p');
    expect(h.generateCalls[0][5]).toEqual({ maxTokens: 500, noFallback: true });
  });

  it('the pass warnings go to the log with the operation and a cut error, never the prompt', async () => {
    const plan = planRoundTitles(INPUT);
    await runRoundTitlesPass(INPUT, plan);
    h.runInput!.warn('Round titles', new Error('x'.repeat(500)), 'skipped');
    const logged = JSON.stringify(h.warn.mock.calls);
    expect(logged).toContain('Round titles');
    expect(logged.length).toBeLessThan(900);
  });
});

describe('t/4018: a Claude run with stored input', () => {
  it('adds up the split and prices each part at its own rate', async () => {
    h.usage = { model: 'claude-x', maxTokens: 2048 };
    h.registry = { backends: [], models: [{ id: 'claude-x', apiModelId: 'claude-x', label: 'C', backend: 'claude' }], pricing: { 'claude-x': { inputPer1M: 10, outputPer1M: 50, cachedInputPer1M: 1 } } };
    h.generateImpl = async () => ({ text: '[]', servedModel: 'claude-x', tokenUsage: { inputTokens: 7000, outputTokens: 200, totalTokens: 7200, priced: { promptTokens: 1000, completionTokens: 200, cachedTokens: 4000, cacheWriteTokens: 2000 } } });
    h.callsInRun = 2;
    const plan = planRoundTitles(INPUT);
    const out = await runRoundTitlesPass(INPUT, plan);
    expect(out.usage.inputTokens).toBe(14_000);
    expect(actualMicroUsd(plan, out.usage)).toBe(2 * (10_000 + 4_000 + 25_000 + 10_000));
  });
});
