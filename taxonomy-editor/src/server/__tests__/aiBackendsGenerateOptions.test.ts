// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1124 (pilot, packet 1395563638e0): characterization of buildGenerateOptions, observed through generateText's
 * callProvider call (the options object is its 6th argument). aiBackendsFixedTemperature.test.ts pins fixedTemperature and
 * identityRegistry; this file pins the rest: temperature precedence, the conditional signal / responseSchema / maxTokens
 * spreads, and the timeout. Written on the ORIGINAL code, before the refactor. The registry fixture mirrors that file's.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Fake registry entries ─────────────────────────────────────────────────────

// moonshot-kimi-k3: has fixedTemperature
const FIXED_ENTRY = {
  id: 'moonshot-kimi-k3', apiModelId: 'kimi-k3',
  label: 'Kimi K3', backend: 'moonshot', fixedTemperature: 1,
};
// gemini-flash: no fixedTemperature
const FREE_ENTRY = {
  id: 'gemini-flash', apiModelId: 'gemini-2.0-flash',
  label: 'Gemini Flash', backend: 'gemini',
};
// gemini-2.0-fixed: versioned gemini-pattern id (parseVersionedModelId matches
// /^gemini-(\d+\.\d+)-(.+?)/ so the version MUST use X.Y dot notation).
// buildModelEntryMap synthesises alias "gemini-fixed-latest" carrying fixedTemperature.
// Included in the base registry so no per-test mock override is needed.
const ALIAS_SOURCE = {
  id: 'gemini-2.0-fixed', apiModelId: 'gemini-2.0-fixed',
  label: 'Gemini Fixed', backend: 'gemini', fixedTemperature: 1,
};

const REGISTRY_JSON = JSON.stringify({
  backends: [
    { id: 'gemini', label: 'Gemini' },
    { id: 'moonshot', label: 'Moonshot' },
  ],
  models: [FREE_ENTRY, FIXED_ENTRY, ALIAS_SOURCE],
  fallbackChains: {
    'moonshot-kimi-k3': ['gemini-flash'],
    'gemini-flash': ['moonshot-kimi-k3'],
  },
  defaults: { gemini: 'gemini-flash', moonshot: 'moonshot-kimi-k3' },
});

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock('../ai/fsCache.js', () => ({
  readFileWithMtime: vi.fn(() => ({ content: REGISTRY_JSON, mtimeMs: 1 })),
}));

vi.mock('../config.js', async (importActual) => {
  const actual = await importActual<typeof import('../config.js')>();
  return {
    ...actual,
    getProjectRoot: vi.fn(() => '/fake-root'),
    getApiKeys: vi.fn(async () => ['fake-api-key']),
    getApiKey: vi.fn(async () => 'fake-api-key'),
  };
});

vi.mock('../../../../lib/ai-client/index.js', async (importActual) => {
  const actual = await importActual<typeof import('../../../../lib/ai-client/index.js')>();
  return {
    ...actual,
    // No retries — call fn() once and propagate; makes fallback tests fast.
    withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
    callProvider: vi.fn(),
  };
});

// ── Imports after mocks ───────────────────────────────────────────────────────

import { generateText } from '../ai/aiBackends.js';
import * as aiClient from '../../../../lib/ai-client/index.js';
import { readFileWithMtime } from '../ai/fsCache.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

const OK_RESULT = { text: 'ok', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
const callProviderMock = () => vi.mocked(aiClient.callProvider);

beforeEach(() => {
  vi.mocked(aiClient.callProvider).mockResolvedValue(OK_RESULT);
  vi.mocked(readFileWithMtime).mockReturnValue({ content: REGISTRY_JSON, mtimeMs: Date.now() });
});

afterEach(() => {
  vi.clearAllMocks();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

const optsOf = (): Record<string, unknown> => callProviderMock().mock.calls[0][5] as Record<string, unknown>;
const run = (options?: Parameters<typeof generateText>[5], timeoutMs?: number, model = 'gemini-flash') =>
  generateText('hello', model, undefined, timeoutMs, 'fake-key', options);

describe('buildGenerateOptions: temperature (t/1124, t/3937)', () => {

  it('defaults to 0.7', async () => {
    await run();
    expect(optsOf().temperature).toBe(0.7);
  });

  it('takes the call\'s own temperature, keeps an explicit 0, and remembers neither for the next call', async () => {
    await run({ temperature: 0.9 });
    expect(optsOf().temperature).toBe(0.9);
    callProviderMock().mockClear();
    await run({ temperature: 0 });
    expect(optsOf().temperature).toBe(0);
    callProviderMock().mockClear();
    await run();
    expect(optsOf().temperature).toBe(0.7);
  });
});

describe('buildGenerateOptions: Claude\'s range (t/3937)', () => {
  it.each([['claude-sonnet-5', 1.5, 1], ['claude-sonnet-5', 0.4, 0.4], ['gemini-3.5-flash-lite', 1.5, 1.5]])('%s at %s sends %s', async (model, asked, sent) => {
    await run({ temperature: asked }, undefined, model);
    expect(optsOf().temperature).toBe(sent);
  });
});

describe('buildGenerateOptions: the conditional spreads (t/1124)', () => {
  it('with no options only the base keys are present', async () => {
    await run();
    const o = optsOf();
    expect(Object.keys(o).sort()).toEqual(['identityRegistry', 'temperature', 'timeoutMs']);
  });

  it('threads the abort signal by identity, and omits the key without one', async () => {
    const signal = new AbortController().signal;
    await run({ signal });
    expect(optsOf().signal).toBe(signal);
    callProviderMock().mockClear();
    await run({});
    expect('signal' in optsOf()).toBe(false);
  });

  it('threads the response schema by identity, and omits the key without one', async () => {
    const responseSchema = { type: 'object' };
    await run({ responseSchema });
    expect(optsOf().responseSchema).toBe(responseSchema);
    callProviderMock().mockClear();
    await run({});
    expect('responseSchema' in optsOf()).toBe(false);
  });

  it('threads maxTokens including 0, and omits the key when it is undefined', async () => {
    await run({ maxTokens: 512 });
    expect(optsOf().maxTokens).toBe(512);
    callProviderMock().mockClear();
    await run({ maxTokens: 0 });
    expect(optsOf().maxTokens).toBe(0);
    callProviderMock().mockClear();
    await run({ maxTokens: undefined });
    expect('maxTokens' in optsOf()).toBe(false);
  });

  it('fixedTemperature is present for a model that has one and absent for one that has none', async () => {
    await run(undefined, undefined, 'moonshot-kimi-k3');
    expect(optsOf().fixedTemperature).toBe(1);
    callProviderMock().mockClear();
    await run();
    expect('fixedTemperature' in optsOf()).toBe(false);
  });

  it('all optional keys together', async () => {
    const signal = new AbortController().signal;
    await run({ temperature: 0.2, signal, responseSchema: { a: 1 }, maxTokens: 9 }, undefined, 'moonshot-kimi-k3');
    expect(optsOf()).toMatchObject({ temperature: 0.2, signal, responseSchema: { a: 1 }, maxTokens: 9, fixedTemperature: 1 });
  });
});

describe('buildGenerateOptions: timeout (t/1124)', () => {
  it('resolves a numeric timeoutMs for the call whether or not the caller passed one', async () => {
    await run();
    expect(typeof optsOf().timeoutMs).toBe('number');
    const dflt = optsOf().timeoutMs as number;
    callProviderMock().mockClear();
    await run(undefined, 1_234_567);
    expect(optsOf().timeoutMs).toBe(1_234_567);
    expect(dflt).not.toBe(1_234_567);
  });
});
