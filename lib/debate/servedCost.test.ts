// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelRegistry } from '../ai-client/registry.js';
import { limitCost } from './servedCost.js';
import { spendLedger } from './draftTest/spendLedger.js';
import { meterCall } from './tools/resynthesizeMeter.js';
import { makePricedRelationCall } from './claimMapping/runner.js';

vi.mock('../ai-client/usageRegistry.js', () => ({
  callByUsage: async () => ({ text: 'ok', usage: { promptTokens: 1_000_000, completionTokens: 0 }, providerReportedModel: 'new-model' }),
}));

const azure = (id: string) => ({ id, apiModelId: id, backend: 'azure' });
const registry = {
  models: [azure('old-model'), azure('new-model'), { id: 'other', apiModelId: 'other', backend: 'gemini' }, { id: 'unpriced', apiModelId: 'unpriced', backend: 'gemini' }],
  pricing: { 'old-model': { inputPer1M: 1, outputPer1M: 1 }, 'new-model': { inputPer1M: 5, outputPer1M: 5 }, other: { inputPer1M: 2, outputPer1M: 2 } },
  backends: [],
} as unknown as ModelRegistry;
const usage = { promptTokens: 1_000_000, completionTokens: 0 };

const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'served-cost-'));
afterAll(() => { quiet.mockRestore(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('what a spending limit counts for one reply (t/3912)', () => {
  it.each([
    ['the model named', 'old-model', undefined, 1],
    ['the same model with a date', 'old-model', 'old-model-2026-01-01', 1],
    ['the newer model that answered', 'old-model', 'new-model-2026-01-01', 5],
    ['the highest Azure price for a model with none', 'old-model', 'unheard-of', 5],
    ['the model named, off Azure', 'other', 'new-model', 2],
  ])('%s', (_case, model, served, usd) => {
    expect(limitCost(registry, model, served, usage)).toBeCloseTo(usd);
  });

  it('is unknown, not $0, when nothing can price the call', () => {
    expect(limitCost(registry, 'unpriced', undefined, usage)).toBeUndefined();
  });

  it('the draft ledger prices by the model that answered', () => {
    const ledger = spendLedger(path.join(dir, 'ledger.jsonl'), 10, (model, tokensIn, tokensOut, served) => limitCost(registry, model, served, { promptTokens: tokensIn, completionTokens: tokensOut }));
    ledger.record({}, 'old-model', 'p', { inputTokens: 1_000_000, outputTokens: 0, served: 'new-model' });
    expect(ledger.spent()).toBeCloseTo(5);
  });

  it('the claim-mapping call counts the price of the model that answered', async () => {
    let spent = 0;
    const call = makePricedRelationCall('a-usage', { repoRoot: dir, fetch: globalThis.fetch as never, resolveApiKey: () => 'k' }, registry, 'old-model', usd => { spent += usd; });
    await call({ system: 's', user: 'u' } as never);
    expect(spent).toBeCloseTo(5);
  });

  it('the resynthesis meter prices by the model that answered, and does not call an unpriced one metered', () => {
    const reply = (served: string) => meterCall(registry, 'old-model', 'Phase 1', { usage, providerReportedModel: served }, 99, () => {});
    expect(reply('new-model')).toMatchObject({ costUsd: 5, source: 'metered' });
    expect(reply('unheard-of')).toMatchObject({ costUsd: 5, source: 'worst-case' });
  });
});
