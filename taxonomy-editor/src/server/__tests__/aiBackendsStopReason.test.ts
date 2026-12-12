// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1906: generateText returns the serving link's normalised stopReason (so the hosted route can tell a truncated answer from a
 * finished one), and generateTextByUsage hands the provider a maxTokens ONLY when the caller overrides it (the registry's own
 * maxTokens stays unused, as before), on both the AI-call-log and the plain path.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const S = vi.hoisted(() => ({ log: false }));
const REGISTRY_JSON = JSON.stringify({
  backends: [{ id: 'gemini', label: 'Gemini' }],
  models: [{ id: 'gemini-flash', apiModelId: 'gemini-2.0-flash', label: 'Gemini Flash', backend: 'gemini' }],
  fallbackChains: {},
  defaults: { gemini: 'gemini-flash' },
});

vi.mock('../ai/fsCache.js', () => ({ readFileWithMtime: vi.fn(() => ({ content: REGISTRY_JSON, mtimeMs: 1 })) }));
vi.mock('../ai/aiCallLog.js', async (importActual) => ({
  ...(await importActual<typeof import('../ai/aiCallLog.js')>()),
  isAICallLogEnabled: () => S.log,
  writeAICallLogEntry: vi.fn(),
}));
vi.mock('../config.js', async (importActual) => ({
  ...(await importActual<typeof import('../config.js')>()),
  getProjectRoot: vi.fn(() => '/fake-root'),
  getApiKeys: vi.fn(async () => ['fake-api-key']),
  getApiKey: vi.fn(async () => 'fake-api-key'),
}));
vi.mock('../../../../lib/ai-client/index.js', async (importActual) => ({
  ...(await importActual<typeof import('../../../../lib/ai-client/index.js')>()),
  withRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
  callProvider: vi.fn(),
  getUsage: vi.fn(() => ({ model: 'gemini-flash', message: 'hi', maxTokens: 111, timeoutMs: 5000 })),
}));

import { generateText, generateTextByUsage } from '../ai/aiBackends.js';
import * as aiClient from '../../../../lib/ai-client/index.js';

const callProviderMock = () => vi.mocked(aiClient.callProvider);
const optsOf = (): Record<string, unknown> => callProviderMock().mock.calls[0][5] as Record<string, unknown>;
const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };

beforeEach(() => { S.log = false; callProviderMock().mockResolvedValue({ text: 'ok', usage }); });
afterEach(() => { vi.clearAllMocks(); });

describe('t/1906: generateText returns the stop reason', () => {
  it('carries the provider\'s normalised stopReason, and none when the provider reports none', async () => {
    callProviderMock().mockResolvedValue({ text: 'cut', usage, stopReason: 'max_tokens' });
    expect((await generateText('p', 'gemini-flash', undefined, undefined, 'k')).stopReason).toBe('max_tokens');
    callProviderMock().mockResolvedValue({ text: 'done', usage });
    expect((await generateText('p', 'gemini-flash', undefined, undefined, 'k')).stopReason).toBeUndefined();
  });
});

describe.each([[false, 'plain path'], [true, 'AI-call-log path']])('t/1906: generateTextByUsage maxTokens (%s: %s)', (logOn) => {
  beforeEach(() => { S.log = logOn; });
  it('forwards an explicit maxTokens override to the provider', async () => {
    await generateTextByUsage('server.chat-response', { prompt: 'p' }, { maxTokens: 24_576 }, undefined, 'k');
    expect(optsOf().maxTokens).toBe(24_576);
  });
  it('sends no maxTokens without an override, though the registry entry has one', async () => {
    await generateTextByUsage('server.chat-response', { prompt: 'p' }, { model: 'gemini-flash' }, undefined, 'k');
    expect('maxTokens' in optsOf()).toBe(false);
    callProviderMock().mockClear();
    await generateTextByUsage('server.chat-response', { prompt: 'p' }, undefined, undefined, 'k');
    expect('maxTokens' in optsOf()).toBe(false);
  });
});
