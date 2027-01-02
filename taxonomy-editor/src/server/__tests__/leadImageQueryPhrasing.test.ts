// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2364: the production collaborators of the lead image phrase call: the usage and prices resolved on the server, and `generate` on the usage's own model only.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const gen = vi.hoisted(() => ({ calls: [] as unknown[][], reply: { text: '{"phrases":[]}', servedModel: 'flash-lite', tokenUsage: { inputTokens: 120, outputTokens: 30 } } as Record<string, unknown> }));
vi.mock('../ai/aiBackends.js', async (orig) => ({
  ...(await orig<typeof import('../ai/aiBackends.js')>()),
  generateText: async (...a: unknown[]) => { gen.calls.push(a); return gen.reply; },
}));
vi.mock('../logger.js', () => ({ log: { api: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));

import { planLeadImageQuery, buildPhraseCallDeps } from '../ai/leadImageQueryPhrasing.js';
import { actualPhraseMicroUsd } from '../ai/leadImageQueryPick.js';
import { estimateCost } from '../../../../lib/ai-client/registry.js';
import { LEAD_IMAGE_QUERY_MAX_COST_USD } from '../../../../lib/debate/leadImagePhrases.js';
import { getConfig, validateAndMerge } from '../runtimeConfig.js';

beforeEach(() => { gen.calls.length = 0; });

describe('planLeadImageQuery', () => {
  it('resolves the usage debate.lead-image-query to a priced model whose estimate is under the per-debate cap', () => {
    const plan = planLeadImageQuery('Should AI be paused?');
    expect(plan.model).toBeTruthy();
    expect(plan.maxTokens).toBe(256);
    expect(plan.pricing).toBeDefined();
    expect(plan.estimateMicroUsd).toBeGreaterThan(0);
    expect(plan.estimateMicroUsd! / 1_000_000).toBeLessThanOrEqual(LEAD_IMAGE_QUERY_MAX_COST_USD);
  });
});

describe('buildPhraseCallDeps', () => {
  it('generate calls the usage model with noFallback (no other model may serve it), the usage cap, and adds the reported tokens', async () => {
    const plan = planLeadImageQuery('a title');
    const tokens = { inputTokens: 0, outputTokens: 0 };
    const deps = buildPhraseCallDeps(plan, tokens);
    const out = await deps.generate('PROMPT');
    expect(out).toEqual({ text: '{"phrases":[]}', model: 'flash-lite' });
    const [prompt, model, , , apiKey, opts] = gen.calls[0] as [string, string, unknown, unknown, unknown, { noFallback?: boolean; maxTokens?: number }];
    expect(prompt).toBe('PROMPT');
    expect(model).toBe(plan.model);
    expect(apiKey).toBeUndefined(); // the server's key, never a request value
    expect(opts.noFallback).toBe(true);
    expect(opts.maxTokens).toBe(256);
    expect(tokens).toEqual({ inputTokens: 120, outputTokens: 30 });
    await deps.generate('P2');
    expect(tokens).toEqual({ inputTokens: 240, outputTokens: 60 });
  });
});

describe('the budget config and the hosted wiring', () => {
  it('the defaults are $0.50 a day and 20 calls a user a day (PI D-188)', () => {
    expect(getConfig().leadImageQuery).toEqual({ perUserPerDay: 20, dailyUsdCap: 0.5 });
  });
  it('a config edit cannot lift the $0.50 a day ceiling (PI D-188): above it the value is refused and the default stays; at it is accepted', () => {
    const over = validateAndMerge({ leadImageQuery: { dailyUsdCap: 1 } }, getConfig());
    expect(over.config.leadImageQuery.dailyUsdCap).toBe(0.5);
    expect(over.errors.join(' ')).toContain('leadImageQuery.dailyUsdCap');
    const at = validateAndMerge({ leadImageQuery: { dailyUsdCap: 0.5, perUserPerDay: 5 } }, getConfig());
    expect(at.errors).toEqual([]);
    expect(at.config.leadImageQuery).toEqual({ perUserPerDay: 5, dailyUsdCap: 0.5 });
    expect(validateAndMerge({ leadImageQuery: { dailyUsdCap: 0.25 } }, getConfig()).config.leadImageQuery.dailyUsdCap).toBe(0.25);
  });
  it('the hosted trigger reaches the phrase call only through the budgeted pick, with its own budget instance', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../leadImageTriggerHosted.ts'), 'utf-8');
    expect(src).toMatch(/pick: \(pickDeps, input\) => pickWithPhraseBudget\(/);
    expect(src).toMatch(/admit: .*leadImageQueryBudget\.admit/);
    expect(src).toMatch(/settle: .*leadImageQueryBudget\.settle/);
    expect(src).toMatch(/limits: \(\) => getConfig\(\)\.leadImageQuery/);
    expect(src).not.toMatch(/pick: pickAndStoreLeadImage/);
  });
});

describe('t/4018: a Claude phrase call with stored input', () => {
  it('the real plan carries what is needed to price each part at its own rate', async () => {
    const plan = planLeadImageQuery('a title');
    const tokens = { inputTokens: 0, outputTokens: 0 };
    const before = gen.reply;
    gen.reply = { text: '{"phrases":[]}', servedModel: 'claude-haiku-5-5', tokenUsage: { inputTokens: 7000, outputTokens: 200, totalTokens: 7200, priced: { promptTokens: 1000, completionTokens: 200, cachedTokens: 4000, cacheWriteTokens: 2000 } } };
    try { await buildPhraseCallDeps(plan, tokens).generate('P'); } finally { gen.reply = before; }
    const pricing = plan.registry!.pricing!['claude-haiku-5-5'];
    const usd = estimateCost(plan.registry!, 'claude-haiku-5-5', { promptTokens: 1000, completionTokens: 200, cachedTokens: 4000, cacheWriteTokens: 2000 })!;
    expect(tokens.inputTokens).toBe(7000);
    expect(actualPhraseMicroUsd({ ...plan, model: 'claude-haiku-5-5', pricing }, tokens)).toBe(Math.max(1, Math.round(usd * 1_000_000)));
    expect(Math.round(usd * 1_000_000)).not.toBe(Math.round(7000 * pricing.inputPer1M + 200 * pricing.outputPer1M));
  });
});
