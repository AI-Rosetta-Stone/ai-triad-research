// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The cost of a relation call (t/1272, 2026-12-10): the first real run reported $0 because callByUsage does not price a call. */

import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ActionableError } from '../errors.js';
import { callByUsage } from '../../ai-client/usageRegistry.js';
import { estimateCost, loadModelRegistry } from '../../ai-client/registry.js';
import { costOfCall, makePricedRelationCall } from './runner.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const JUDGE = 'gemini-3.1-pro-preview';

describe('costOfCall', () => {
  const price = (u: { promptTokens?: number; completionTokens?: number }) => (u.promptTokens ?? 0) * 1e-6 + (u.completionTokens ?? 0) * 10e-6;
  it('prices the usage', () => {
    expect(costOfCall({ promptTokens: 1000, completionTokens: 100 }, price, 'm')).toBeCloseTo(0.001 + 0.001, 10);
  });
  it('counts thinking tokens as output: the larger of completionTokens and totalTokens - promptTokens', () => {
    expect(costOfCall({ promptTokens: 1000, completionTokens: 100, totalTokens: 5100 }, price, 'm')).toBeCloseTo(0.001 + 0.041, 10);
  });
  it('WARNs on a call priced at zero (the cap would not see it) and still returns 0', () => {
    const lines: string[] = [];
    expect(costOfCall({ promptTokens: 0, completionTokens: 0 }, price, 'm', l => lines.push(l))).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('WARN');
    expect(lines[0]).toContain('m');
    costOfCall({ promptTokens: 5 }, price, 'm', l => lines.push(l));
    expect(lines).toHaveLength(1); // a non-zero cost logs nothing
  });
  it('a price that is NaN or infinite is an error, never a cost', () => {
    expect(() => costOfCall({ promptTokens: 1 }, () => NaN, 'm')).toThrow(ActionableError);
    expect(() => costOfCall({ promptTokens: 1 }, () => Infinity, 'm')).toThrow(ActionableError);
  });
  it('FAILS CLOSED: no usage, or no price, is an error and never a free call', () => {
    expect(() => costOfCall(undefined, price, 'm')).toThrow(ActionableError);
    expect(() => costOfCall({ promptTokens: 1 }, () => undefined, 'm')).toThrow(ActionableError);
  });
});

describe('the real callByUsage path prices a relation call (the bug: estimatedCostUsd is never set there)', () => {
  it('the result carries usage but no estimatedCostUsd, and costOfCall with the registry price is above zero', async () => {
    const body = { candidates: [{ content: { parts: [{ text: '{"relations":[]}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8000, candidatesTokenCount: 20, thoughtsTokenCount: 3000, totalTokenCount: 11020 } };
    const fetchFn = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const r = await callByUsage('claims.relation', { system: 's', user: 'u' }, { repoRoot: REPO_ROOT, fetch: fetchFn as never, resolveApiKey: () => 'k' });
    expect(r.estimatedCostUsd).toBeUndefined(); // so the CLI must price it itself
    expect(r.usage).toBeTruthy();
    const registry = loadModelRegistry(REPO_ROOT);
    const cost = costOfCall(r.usage as never, u => estimateCost(registry, JUDGE, u as never), JUDGE);
    expect(cost).toBeGreaterThan(0);
    // 3,020 output tokens (thinking included) cost more than the 20 the answer alone reports
    expect(cost).toBeGreaterThan(estimateCost(registry, JUDGE, { promptTokens: 8000, completionTokens: 20 } as never)!);
  });
  it('makePricedRelationCall (the call the CLI makes) adds a cost above zero BEFORE returning the text, through the real callByUsage', async () => {
    const body = { candidates: [{ content: { parts: [{ text: '{"relations":[]}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 8000, candidatesTokenCount: 20, thoughtsTokenCount: 3000, totalTokenCount: 11020 } };
    const fetchFn = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const spends: number[] = [];
    const call = makePricedRelationCall('claims.relation', { repoRoot: REPO_ROOT, fetch: fetchFn as never, resolveApiKey: () => 'k' }, loadModelRegistry(REPO_ROOT), JUDGE, usd => spends.push(usd));
    const text = await call({ model: JUDGE, system: 's', user: 'u' });
    expect(text).toBe('{"relations":[]}');
    expect(spends).toHaveLength(1);
    expect(spends[0]).toBeGreaterThan(0);
  });
  it('makePricedRelationCall adds nothing and throws when the reply carries no usage', async () => {
    const body = { candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'STOP' }] };
    const fetchFn = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const spends: number[] = [];
    const call = makePricedRelationCall('claims.relation', { repoRoot: REPO_ROOT, fetch: fetchFn as never, resolveApiKey: () => 'k' }, loadModelRegistry(REPO_ROOT), JUDGE, usd => spends.push(usd));
    await expect(call({ model: JUDGE, system: 's', user: 'u' })).rejects.toThrow(ActionableError);
    expect(spends).toEqual([]);
  });
});
