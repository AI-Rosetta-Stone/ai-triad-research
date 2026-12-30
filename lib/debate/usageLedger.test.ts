// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3340: the usage a command-line debate reports equals the requests it sent to the provider, whether it finishes or fails part-way.
// The provider is stubbed at fetch: nothing leaves the machine.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./calibrationLogger.js', async (importOriginal) =>
  (await import('./__tests__/hermeticCalibration.js')).hermeticCalibrationLogger(importOriginal));

import { createCLIAdapter } from './aiAdapter.js';
import { DebateEngine, type DebateConfig } from './debateEngine.js';
import { loadTaxonomyFor } from './taxonomyLoader.js';
import { selectTopic } from './topicSelect.js';
import { createUsageLedger } from './usageLedger.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const PACK = path.join(HERE, '..', 'topic', '__fixtures__', 'two-pack', 'pack-a');
const MODEL = 'gemini-3.5-flash-lite';

let sent = 0;
let answered = 0;
let refuseAfter = Infinity;

beforeEach(() => {
  sent = 0; answered = 0; refuseAfter = Infinity;
  vi.stubEnv('GEMINI_API_KEY', 'stub-key-not-real');
  vi.stubGlobal('fetch', async (input: unknown) => {
    if (!String(input).includes('generativelanguage.googleapis.com')) throw new Error(`unexpected request: ${String(input).split('?')[0]}`);
    sent++;
    if (sent > refuseAfter) return new Response('{"error":{"message":"400 refused by the stub"}}', { status: 400 });
    answered++;
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"response":"stub","statement":"The array has to be judged on what it delivers."}' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function debate(): Promise<{ usage: ReturnType<NonNullable<ReturnType<typeof createCLIAdapter>['usageTotals']>>; failed: boolean }> {
  const topic = await selectTopic(PACK, PACK);
  const adapter = createCLIAdapter(REPO, 'stub-key-not-real');   // a user's own key is not paced
  const config: DebateConfig = {
    topic: topic.ctx.issue, sourceType: 'topic', activePovers: topic.defaultSeats, model: MODEL, rounds: 1, responseLength: 'medium',
    domainPhrase: topic.domainPhrase, personas: topic.personas,
  };
  // Embeddings are local and are not what is measured here; the real ones start a model per call under vitest.
  adapter.computeQueryEmbedding = async () => ({ vector: [1, 0, 0] });
  adapter.computeEmbeddings = async (texts: string[]) => texts.map(() => [1, 0, 0]);
  let failed = false;
  try { await new DebateEngine(config, adapter, loadTaxonomyFor(topic.ctx), topic.ctx).run(); } catch { failed = true; }
  return { usage: adapter.usageTotals!(), failed };
}
const sum = (rows: { [k: string]: unknown }[], key: string): number => rows.reduce((n, r) => n + (r[key] as number), 0);

describe('usage reported for a debate (t/3340)', () => {
  it('counts every request of a debate that finishes, with its tokens', async () => {
    const { usage, failed } = await debate();
    expect(failed).toBe(false);
    expect(sent).toBeGreaterThan(5);
    expect(sum(usage, 'calls')).toBe(sent);
    expect(sum(usage, 'callsWithoutUsage')).toBe(0);
    expect(sum(usage, 'inputTokens')).toBe(100 * answered);
    expect(sum(usage, 'outputTokens')).toBe(10 * answered);
  }, 120_000);

  it('counts the requests that failed, marked as having no usage, when the debate fails part-way', async () => {
    refuseAfter = 4;
    const { usage, failed } = await debate();
    expect(failed).toBe(true);
    expect(sent).toBeGreaterThan(4);
    expect(sum(usage, 'calls')).toBe(sent);
    expect(sum(usage, 'failedCalls')).toBe(sent - answered);
    expect(sum(usage, 'callsWithoutUsage')).toBe(sent - answered);
    expect(sum(usage, 'inputTokens')).toBe(100 * answered);
  }, 120_000);
});

describe('createUsageLedger', () => {
  const target = { model: 'm', apiModelId: 'a', backend: 'b' };
  const reply = async (): Promise<Response> => new Response('{}');

  it('marks an answer with no usage as having none', async () => {
    const ledger = createUsageLedger();
    await ledger.track(target, reply, async send => { await send('https://example.invalid'); return { text: 'x' }; });
    expect(ledger.totals()).toEqual([{ model: 'm', apiModelId: 'a', backend: 'b', calls: 1, callsWithoutUsage: 1, failedCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 }]);
  });

  it('counts nothing for a call refused before its request left', async () => {
    const ledger = createUsageLedger();
    await expect(ledger.track(target, reply, async () => { throw new Error('key refused'); })).rejects.toThrow('key refused');
    expect(ledger.totals()).toEqual([]);
  });
});

describe('cached input has one meaning for every provider', () => {
  it.each([['claude', 150], ['gemini', 100]])('%s: 100 reported with 40 cached and 10 written counts %i input', async (backend, input) => {
    const ledger = createUsageLedger();
    await ledger.track({ model: 'm', apiModelId: 'a', backend }, (async () => new Response('')) as typeof fetch, async f => {
      await f('http://stub');
      return { usage: { promptTokens: 100, completionTokens: 5, cachedTokens: 40, cacheWriteTokens: 10 } };
    });
    expect(ledger.totals()[0]).toMatchObject({ inputTokens: input, cachedTokens: 40 });
  });
});

describe('thinking tokens are billed output', () => {
  it('counts Gemini thinking once: the completion count already holds it', async () => {
    const ledger = createUsageLedger();
    await ledger.track({ model: 'm', apiModelId: 'a', backend: 'gemini' }, (async () => new Response('')) as typeof fetch, async f => {
      await f('http://stub');
      return { usage: { promptTokens: 100, completionTokens: 45 }, diagnostics: { thoughtsTokenCount: 40 } };
    });
    expect(ledger.totals()[0]).toMatchObject({ outputTokens: 45 });
  });
});

describe("Ollama's loaded-models query (t/3432)", () => {
  it('is passed to the server and not counted as a request', async () => {
    const ledger = createUsageLedger();
    const seen: string[] = [];
    const base = (async (input: unknown) => { seen.push(String(input)); return new Response('{}'); }) as typeof globalThis.fetch;
    await ledger.track({ model: 'ollama-gemma', apiModelId: 'gemma4', backend: 'ollama' }, base, async send => {
      await send('http://localhost:11434/api/ps');
      await send('http://localhost:11434/api/chat', { method: 'POST' });
      return { usage: { promptTokens: 7, completionTokens: 3 } };
    });
    expect(seen).toHaveLength(2);
    expect(ledger.totals()).toMatchObject([{ calls: 1, callsWithoutUsage: 0, inputTokens: 7, outputTokens: 3 }]);
  });
});
