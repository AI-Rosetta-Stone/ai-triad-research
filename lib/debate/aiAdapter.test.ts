// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Tests for the retry, fallback, and timeout logic in aiAdapter.ts
 * (T4 from the 2026-05-01 code review).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';

// ── Helpers ───────────────────────────────────────────────

function makeRegistry(overrides: Record<string, unknown> = {}) {
  return {
    backends: [
      { id: 'gemini', label: 'Google Gemini' },
      { id: 'claude', label: 'Anthropic Claude' },
      { id: 'groq', label: 'Groq' },
      { id: 'openai', label: 'OpenAI' },
      { id: 'zai', label: 'Z.AI' },
    ],
    models: [
      { id: 'gemini-2.5-flash', apiModelId: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', backend: 'gemini' },
      { id: 'claude-sonnet-4-5', apiModelId: 'claude-sonnet-4-5', label: 'Sonnet 4.5', backend: 'claude' },
      { id: 'groq-llama-3.3-70b-versatile', apiModelId: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70b', backend: 'groq' },
      { id: 'openai-gpt-5.5', apiModelId: 'gpt-5.5', label: 'GPT-5.5', backend: 'openai' },
      { id: 'zai-glm-5-2', apiModelId: 'glm-5-2', label: 'GLM-5.2', backend: 'zai' },
    ],
    fallbackChains: {
      'gemini-2.5-flash': ['claude-sonnet-4-5', 'groq-llama-3.3-70b-versatile'],
      'claude-sonnet-4-5': ['gemini-2.5-flash'],
    },
    contextWindows: { gemini: 1048576, claude: 200000, groq: 131072, openai: 131072 },
    ...overrides,
  };
}

/** Build a fresh Response each call so .text() is never double-read. */
function freshResponse(body: object | string, status = 200): Response {
  const bodyStr = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(bodyStr, {
    status,
    headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' },
  });
}

function geminiOkBody(text = 'Hello from Gemini') {
  return {
    candidates: [{ content: { parts: [{ text }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
  };
}

function claudeOkBody(text = 'Hello from Claude') {
  return {
    content: [{ type: 'text', text }],
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

function groqOkBody(text = 'Hello from Groq') {
  return {
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function openaiOkBody(text = 'Hello from OpenAI') {
  return {
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  };
}

function zaiOkBody(text = 'Hello from Z.AI') {
  return {
    choices: [{ message: { content: text } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

// ── Mock flight recorder ─────────────────────────────────

const { mockRecord, mockAddContextContributor } = vi.hoisted(() => ({
  mockRecord: vi.fn(),
  // attachServedIdentitySummary (t/4023) checks for this method and emits a second
  // ai.model_identity event when absent — provide it to keep the count at exactly 1.
  mockAddContextContributor: vi.fn(),
}));

vi.mock('../flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: mockRecord, addContextContributor: mockAddContextContributor }),
}));

// ── Mock fs to control registry loading ─────────────────

const mockExistsSync = vi.fn();
const mockReadFileSync = vi.fn();

vi.mock('fs', () => ({
  default: {
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
    readFileSync: (...args: unknown[]) => mockReadFileSync(...args),
  },
  existsSync: (...args: unknown[]) => mockExistsSync(...args),
  readFileSync: (...args: unknown[]) => mockReadFileSync(...args),
}));

vi.mock('../search/tavily', () => ({
  tavilySearch: vi.fn(),
  buildSearchAugmentedPrompt: vi.fn(),
}));

vi.mock('../embeddings/onnxEmbedding.js', () => ({
  computeEmbedding: vi.fn(),
  computeEmbeddings: vi.fn(),
  tryWarmup: vi.fn().mockResolvedValue(false),
  isReady: vi.fn().mockReturnValue(false),
}));

// ── Setup / teardown ────────────────────────────────────

const savedEnvKeys = ['GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'GROQ_API_KEY', 'OPENAI_API_KEY', 'ZAI_API_KEY', 'AI_API_KEY', 'DEBATE_ENVELOPE'];
const savedEnv: Record<string, string | undefined> = {};
const mockFetch = vi.fn<(...args: unknown[]) => Promise<Response>>();

// Suppress unhandled rejections from withTimeout's Promise.race losers.
// When Promise.race settles, the losing timeout promise still rejects,
// causing spurious unhandled rejection warnings in Node.
const suppressedRejections = new Set<Promise<unknown>>();
function onUnhandledRejection(event: PromiseRejectionEvent) {
  // Suppress ActionableError and timeout rejections from retry/timeout logic
  const msg = event.reason instanceof Error ? event.reason.message : String(event.reason);
  if (msg.includes('timed out') || msg.includes('ActionableError') || msg.includes('Goal:')) {
    event.preventDefault();
  }
}

beforeEach(() => {
  // Always use fake timers so retry delays don't block tests
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('fetch', mockFetch);
  mockFetch.mockReset();
  mockExistsSync.mockReset();
  mockReadFileSync.mockReset();
  mockRecord.mockReset();
  mockAddContextContributor.mockReset();

  mockExistsSync.mockReturnValue(true);
  mockReadFileSync.mockReturnValue(JSON.stringify(makeRegistry()));

  for (const key of savedEnvKeys) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }

  // Suppress dangling rejections from Promise.race in withTimeout
  if (typeof globalThis.addEventListener === 'function') {
    globalThis.addEventListener('unhandledrejection', onUnhandledRejection);
  }
  // Node.js style
  process.on('unhandledRejection', () => {});
});

afterEach(async () => {
  // Run timers one more time to flush any pending retry/timeout callbacks
  await vi.advanceTimersByTimeAsync(300_000);
  await vi.runAllTimersAsync().catch(() => {});

  if (typeof globalThis.removeEventListener === 'function') {
    globalThis.removeEventListener('unhandledrejection', onUnhandledRejection);
  }
  process.removeAllListeners('unhandledRejection');

  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const key of savedEnvKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.resetModules();
});

async function getModule() {
  return await import('./aiAdapter');
}

/**
 * Helper: start an adapter call, advance fake timers past all possible
 * retry delays. Rate-limit retries (429) now wait 120s each (RATE_LIMIT_MIN_DELAY_S);
 * 4 retries × 120s = 480s. With up to 3 cascades worst case is ~2000s.
 * Use 120s steps to fire each rate-limit timer in one advance, keeping
 * real-time overhead low (same iteration count as before).
 */
async function runWithTimers<T>(promise: Promise<T>): Promise<T> {
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(120_000);
  }
  return promise;
}

// ══════════════════════════════════════════════════════════

describe('aiAdapter', () => {

  // ── withRetry ─────────────────────────────────────────

  describe('the model that answered (t/3912)', () => {
    it('is reported with the token counts, so a caller can price the call by it', async () => {
      process.env.OPENAI_API_KEY = 'test-key';
      mockReadFileSync.mockReturnValue(JSON.stringify(makeRegistry()));
      mockFetch.mockImplementation(async () => freshResponse({ ...openaiOkBody(), model: 'gpt-4o-2099-01-01' }, 200));

      const adapter = (await getModule()).createCLIAdapter('/fake/root');
      const served: (string | undefined)[] = [];
      await adapter.generateText('test', 'openai-gpt-4o', { onUsage: u => served.push(u.served) });

      expect(served).toEqual(['gpt-4o-2099-01-01']);
    });
  });

  describe('a retired model id (t/3872)', () => {
    it('runs, reports and records the replacement, on the plain and envelope calls', async () => {
      process.env.OPENAI_API_KEY = 'test-key';
      mockReadFileSync.mockReturnValue(JSON.stringify(makeRegistry({ retiredModels: { 'openai-gpt-4o': 'openai-gpt-5.5' } })));
      mockFetch.mockImplementation(async () => freshResponse(openaiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const used: string[] = [];
      await adapter.generateText('test', 'openai-gpt-4o', { onUsage: u => used.push(u.model) });
      await adapter.generate!({ model: 'openai-gpt-4o', envelope: { layer1_static: 'a', layer2_persona: 'b', layer3_turn: 'c', layer4_variable: 'd', meta: { promptType: 'brief' } } });

      const sent = mockFetch.mock.calls.map(c => JSON.parse((c[1] as RequestInit).body as string).model);
      expect(sent).toEqual(['gpt-5.5', 'gpt-5.5']);
      expect(used).toEqual(['gpt-5.5']);
      expect(adapter.usageTotals!().map(m => [m.model, m.calls])).toEqual([['openai-gpt-5.5', 2]]);
    });
  });

  describe('withRetry (via generateText retry behavior)', () => {
    it('retries on 429 rate-limit and succeeds on next attempt', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) return freshResponse({ error: 'rate limited' }, 429);
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      // 120s rate-limit floor equals Gemini timeout (120s), so the outer
      // callWithTimeout may fire alongside the retry delay, adding one extra attempt.
      expect(callCount).toBeGreaterThanOrEqual(2);
      expect(callCount).toBeLessThanOrEqual(3);
    });

    it('retries on 503 unavailable error', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) return freshResponse({ error: 'service unavailable' }, 503);
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      expect(callCount).toBe(2);
    });

    it('retries on network errors (fetch failed)', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error('fetch failed');
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      expect(callCount).toBe(2);
    });

    it('retries on ECONNRESET error', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error('ECONNRESET');
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      expect(callCount).toBe(2);
    });

    it('retries on ETIMEDOUT error', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error('ETIMEDOUT');
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      expect(callCount).toBe(2);
    });

    it('retries on "socket hang up" error', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error('socket hang up');
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      expect(callCount).toBe(2);
    });

    it('retries on "timed out" error message', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) throw new Error('Request timed out after 120s');
        return freshResponse(geminiOkBody(), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));

      expect(result).toBe('Hello from Gemini');
      expect(callCount).toBe(2);
    });

    it('exhausts maxRetries and throws on persistent 429', { timeout: 30_000 }, async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ error: 'rate limited' }, 429));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash')))
        .rejects.toThrow(/429|timed out/);
    });

    it('uses exponential backoff delays', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      const fetchTimes: number[] = [];
      mockFetch.mockImplementation(async () => {
        fetchTimes.push(Date.now());
        throw new Error('fetch failed');
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash').catch(() => {}));

      // 2 outer attempts × 5 withRetry calls = 10 total
      expect(fetchTimes).toHaveLength(10);
      // First batch (attempt 0) shows exponential backoff: 2^1=2s, 2^2=4s, …
      const delay1 = fetchTimes[1] - fetchTimes[0];
      const delay2 = fetchTimes[2] - fetchTimes[1];
      expect(delay1).toBeGreaterThanOrEqual(1_500);
      expect(delay1).toBeLessThan(4_000);
      expect(delay2).toBeGreaterThanOrEqual(3_000);
      expect(delay2).toBeLessThan(6_000);
    });

    it('does not retry 401 auth errors — fails fast', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ error: 'unauthorized' }, 401));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash')))
        .rejects.toThrow(/401/);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  // ── withTimeout ───────────────────────────────────────

  describe('withTimeout (via generateText timeout behavior)', () => {
    it('rejects with timeout error when fetch hangs', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(() => new Promise(() => {}));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(
        runWithTimers(adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 5_000 })),
      ).rejects.toThrow(/timed out/i);
    });

    it('returns result when response arrives before timeout', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody('fast response'), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const result = await runWithTimers(
        adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 30_000 }),
      );
      expect(result).toBe('fast response');
    });

    it('timeout message includes the label and duration', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(() => new Promise(() => {}));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(
        runWithTimers(adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 10_000 })),
      ).rejects.toThrow(/timed out after 10s/);
    });
  });

  // ── AbortController timeout + retry ───────────────────

  describe('retryTimeout: false (t/3974)', () => {
    it('sends a call that times out once only, with the limit asked for', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => new Promise(() => {}));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const err = await runWithTimers(
        adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 300_000, retryTimeout: false, noFallback: true }),
      ).catch((e: unknown) => e);
      expect((err as Error).message).toMatch(/timed out after 300s|300/i);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('AbortController timeout with one retry (t/1068)', () => {
    it('retries once on timeout then throws ActionableError', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        return new Promise(() => {});
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const err = await runWithTimers(
        adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 10_000 }),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/timed out/i);
      expect((err as Error).name).toBe('ActionableError');
      // Outer loop retries once; inner withRetry may add background retries
      expect(callCount).toBeGreaterThanOrEqual(2);
    });

    it('does not retry on 4xx errors (callCount === 1)', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        return freshResponse({ error: 'not found' }, 404);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(
        runWithTimers(adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 10_000 })),
      ).rejects.toThrow(/404/);
      expect(callCount).toBe(1);
    });

    it('succeeds on first attempt when call resolves within timeout', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      let callCount = 0;
      mockFetch.mockImplementation(async () => {
        callCount++;
        return freshResponse(geminiOkBody('fast result'), 200);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const result = await runWithTimers(
        adapter.generateText('test', 'gemini-2.5-flash', { timeoutMs: 10_000 }),
      );
      expect(result).toBe('fast result');
      expect(callCount).toBe(1);
    });
  });

  // ── resolveApiKey ─────────────────────────────────────

  describe('noFallback (t/3563)', () => {
    it('lets no other model answer when the named one fails', async () => {
      process.env.GEMINI_API_KEY = 'g';
      process.env.ANTHROPIC_API_KEY = 'c';
      process.env.GROQ_API_KEY = 'q';
      mockFetch.mockImplementation(async (url: string) => String(url).includes('googleapis')
        ? freshResponse('bad request', 400)
        : freshResponse(claudeOkBody(), 200));
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash', { noFallback: true }))).rejects.toThrow(/400/);
      expect(mockFetch.mock.calls.every(c => String(c[0]).includes('googleapis'))).toBe(true);
    });
  });

  describe('resolveApiKey (via createCLIAdapter)', () => {
    it('uses backend-specific env var (GEMINI_API_KEY)', async () => {
      process.env.GEMINI_API_KEY = 'gemini-specific-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'gemini-2.5-flash');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect(mockFetch.mock.calls[0][0] as string).toContain('generateContent');
      expect((fetchOpts.headers as Record<string, string>)['x-goog-api-key']).toBe('gemini-specific-key');
    });

    it('uses ANTHROPIC_API_KEY for claude backend', async () => {
      process.env.ANTHROPIC_API_KEY = 'claude-specific-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'claude-sonnet-4-5');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect((fetchOpts.headers as Record<string, string>)['x-api-key']).toBe('claude-specific-key');
    });

    it('uses GROQ_API_KEY for groq backend', async () => {
      process.env.GROQ_API_KEY = 'groq-specific-key';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'groq-llama-3.3-70b-versatile');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect((fetchOpts.headers as Record<string, string>)['Authorization']).toBe('Bearer groq-specific-key');
    });

    it('uses OPENAI_API_KEY for openai backend', async () => {
      process.env.OPENAI_API_KEY = 'openai-specific-key';
      mockFetch.mockImplementation(async () => freshResponse(openaiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'openai-gpt-5.5');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect((fetchOpts.headers as Record<string, string>)['Authorization']).toBe('Bearer openai-specific-key');
    });

    it('uses ZAI_API_KEY for zai backend (not AI_API_KEY fallback)', async () => {
      process.env.ZAI_API_KEY = 'zai-specific-key';
      process.env.AI_API_KEY = 'universal-fallback-key';
      mockFetch.mockImplementation(async () => freshResponse(zaiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'zai-glm-5-2');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect((fetchOpts.headers as Record<string, string>)['Authorization']).toBe('Bearer zai-specific-key');
    });

    it('names ZAI_API_KEY in error nextSteps when no key is present for zai backend', async () => {
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'zai-glm-5-2')))
        .rejects.toThrow(/ZAI_API_KEY/);
    });

    it('falls back to AI_API_KEY when backend-specific key is missing', async () => {
      process.env.AI_API_KEY = 'universal-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'gemini-2.5-flash');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect((fetchOpts.headers as Record<string, string>)['x-goog-api-key']).toBe('universal-key');
    });

    it('REFUSES AI_API_KEY for a non-gemini backend: names ZAI_API_KEY, and nothing is sent (t/4105)', async () => {
      process.env.AI_API_KEY = 'universal-key'; // no ZAI_API_KEY
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('test', 'zai-glm-5-2')))
        .rejects.toThrow(/fallback for the gemini backend only/);
      const sentKey = mockFetch.mock.calls.some(([, opts]) => JSON.stringify((opts as RequestInit | undefined)?.headers ?? {}).includes('universal-key'));
      expect(sentKey).toBe(false);
    });

    it('throws ActionableError when no API key is available', async () => {
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash')))
        .rejects.toThrow(/No API key/);
    });

    it('prefers explicit key over env vars', async () => {
      process.env.GEMINI_API_KEY = 'env-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root', 'explicit-key');
      await adapter.generateText('test', 'gemini-2.5-flash');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      expect((fetchOpts.headers as Record<string, string>)['x-goog-api-key']).toBe('explicit-key');
    });
  });

  // ── resolveModel ──────────────────────────────────────

  describe('resolveModel (via generateText backend routing)', () => {
    it('resolves registered model IDs to correct Gemini backend', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'gemini-2.5-flash');

      const fetchUrl = mockFetch.mock.calls[0][0] as string;
      expect(fetchUrl).toContain('gemini-2.5-flash');
      expect(fetchUrl).toContain('generativelanguage.googleapis.com');
    });

    it('routes claude models to Anthropic API', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'claude-sonnet-4-5');

      const fetchUrl = mockFetch.mock.calls[0][0] as string;
      expect(fetchUrl).toContain('api.anthropic.com');
    });

    // t/3942: a Claude safety refusal (HTTP 200, stop_reason "refusal", often no content) used to
    // normalize to 'other' and return as an empty debate turn. It must raise the content-policy error.
    it('raises the content-policy ActionableError on a Claude refusal instead of returning empty text', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key'; // no other keys: the fallback chain cannot answer
      mockFetch.mockImplementation(async () => freshResponse({ content: [], stop_reason: 'refusal', usage: { input_tokens: 10, output_tokens: 0 } }, 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('test', 'claude-sonnet-4-5')))
        .rejects.toThrow(/content policy \(refusal\)/);
      const errorEvents = mockRecord.mock.calls.map(c => c[0] as { type: string; message: string }).filter(e => e.type === 'ai.error');
      expect(errorEvents.some(e => e.message.includes('refusal'))).toBe(true);
    });

    it('other arm: a normal Claude end_turn response still returns its text', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ ...claudeOkBody('fine'), stop_reason: 'end_turn' }, 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(adapter.generateText('test', 'claude-sonnet-4-5')).resolves.toBe('fine');
    });

    it('routes groq models to Groq API', async () => {
      process.env.GROQ_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'groq-llama-3.3-70b-versatile');

      const fetchUrl = mockFetch.mock.calls[0][0] as string;
      expect(fetchUrl).toContain('api.groq.com');
    });

    it('routes openai models to OpenAI API', async () => {
      process.env.OPENAI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(openaiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'openai-gpt-5.5');

      const fetchUrl = mockFetch.mock.calls[0][0] as string;
      expect(fetchUrl).toContain('api.openai.com');
    });

    it('infers gemini backend from prefix for unknown models', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'gemini-999-unknown');

      const fetchUrl = mockFetch.mock.calls[0][0] as string;
      expect(fetchUrl).toContain('generativelanguage.googleapis.com');
      expect(fetchUrl).toContain('gemini-999-unknown');
    });

    it('infers claude backend from prefix for unknown models', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'claude-unknown-model');

      const fetchUrl = mockFetch.mock.calls[0][0] as string;
      expect(fetchUrl).toContain('api.anthropic.com');
    });

    it('REFUSES an unknown model id (no known prefix) instead of defaulting to gemini (t/4101)', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('test', 'totally-unknown-model'))).rejects.toThrow(/refusing to guess/);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('maps registered model ID to correct apiModelId', async () => {
      process.env.GROQ_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'groq-llama-3.3-70b-versatile');

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      expect(fetchBody.model).toBe('llama-3.3-70b-versatile');
    });
  });

  // ── loadRegistry ──────────────────────────────────────

  describe('loadRegistry (via createCLIAdapter)', () => {
    it('throws ActionableError when ai-models.json does not exist', async () => {
      mockExistsSync.mockReturnValue(false);

      const mod = await getModule();
      expect(() => mod.createCLIAdapter('/fake/root'))
        .toThrow(/Model registry not found/);
    });

    it('throws ActionableError when ai-models.json contains invalid JSON', async () => {
      mockExistsSync.mockReturnValue(true);
      mockReadFileSync.mockReturnValue('{ invalid json');

      const mod = await getModule();
      expect(() => mod.createCLIAdapter('/fake/root'))
        .toThrow(/Failed to parse model registry/);
    });

    it('loads registry from correct path', async () => {
      const mod = await getModule();
      mod.createCLIAdapter('/my/repo');

      expect(mockReadFileSync).toHaveBeenCalledWith(
        path.join('/my/repo', 'ai-models.json'),
        'utf-8',
      );
    });

    it('caches registry after first load (singleton)', async () => {
      const mod = await getModule();
      mod.createCLIAdapter('/fake/root');
      mod.createCLIAdapter('/fake/root');

      expect(mockReadFileSync).toHaveBeenCalledTimes(1);
    });
  });

  // ── Fallback chains ───────────────────────────────────

  describe('fallback chains', () => {
    it('cascades to first fallback when primary fails', async () => {
      process.env.GEMINI_API_KEY = 'gemini-key';
      process.env.ANTHROPIC_API_KEY = 'claude-key';

      mockFetch.mockImplementation(async (url: string) => {
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('generativelanguage.googleapis.com')) {
          return freshResponse({ error: 'model not found' }, 404);
        }
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('api.anthropic.com')) {
          return freshResponse(claudeOkBody('fallback response'), 200);
        }
        return freshResponse({ error: 'unknown' }, 500);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));
      expect(result).toBe('fallback response');

      // t/3176: a caller that records spending gets the answering model's counts, not zero under the model it asked for.
      const onUsage = vi.fn();
      await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash', { onUsage }));
      expect(onUsage.mock.calls).toEqual([[{ inputTokens: 10, outputTokens: 5, model: 'claude-sonnet-4-5' }]]);
    });

    // t/4017: a spending limit fed by these counts would see almost nothing of a stored prompt without them.
    it('hands onUsage what Claude stored and re-read', async () => {
      process.env.ANTHROPIC_API_KEY = 'claude-key';
      mockFetch.mockImplementation(async () => freshResponse({ ...claudeOkBody(), usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 700, cache_creation_input_tokens: 900 } }, 200));
      const mod = await getModule();
      const onUsage = vi.fn();
      await runWithTimers(mod.createCLIAdapter('/fake/root').generateText('test', 'claude-sonnet-4-5', { onUsage }));
      expect(onUsage.mock.calls[0][0]).toMatchObject({ inputTokens: 10, outputTokens: 5, cachedTokens: 700, cacheWriteTokens: 900 });
    });

    it('cascades to second fallback when first fallback also fails', async () => {
      process.env.GEMINI_API_KEY = 'gemini-key';
      process.env.ANTHROPIC_API_KEY = 'claude-key';
      process.env.GROQ_API_KEY = 'groq-key';

      mockFetch.mockImplementation(async (url: string) => {
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('generativelanguage.googleapis.com')) {
          return freshResponse({ error: 'model not found' }, 404);
        }
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('api.anthropic.com')) {
          return freshResponse({ error: 'overloaded' }, 500);
        }
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('api.groq.com')) {
          return freshResponse(groqOkBody('second fallback'), 200);
        }
        return freshResponse({ error: 'unknown' }, 500);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));
      expect(result).toBe('second fallback');
    });

    it('throws original error when all fallbacks fail', async () => {
      process.env.GEMINI_API_KEY = 'gemini-key';
      process.env.ANTHROPIC_API_KEY = 'claude-key';
      process.env.GROQ_API_KEY = 'groq-key';

      mockFetch.mockImplementation(async () => freshResponse({ error: 'not found' }, 404));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash')))
        .rejects.toThrow(/404/);
    });

    it('skips same-backend fallbacks on auth errors (401)', async () => {
      const customRegistry = makeRegistry({
        fallbackChains: {
          'gemini-2.5-flash': ['gemini-2.5-flash', 'groq-llama-3.3-70b-versatile'],
        },
      });
      mockReadFileSync.mockReturnValue(JSON.stringify(customRegistry));

      process.env.GEMINI_API_KEY = 'bad-key';
      process.env.GROQ_API_KEY = 'groq-key';

      const urls: string[] = [];
      mockFetch.mockImplementation(async (url: string) => {
        urls.push(url);
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('generativelanguage.googleapis.com')) {
          return freshResponse({ error: 'API key not valid' }, 401);
        }
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('api.groq.com')) {
          return freshResponse(groqOkBody('groq fallback'), 200);
        }
        return freshResponse({ error: 'unknown' }, 500);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      const result = await runWithTimers(adapter.generateText('test', 'gemini-2.5-flash'));
      expect(result).toBe('groq fallback');

      // Gemini fallback should have been skipped (auth error, same backend)
      const groqCalls = urls.filter(u => u.includes('groq'));
      expect(groqCalls.length).toBeGreaterThanOrEqual(1);
    });

    it('skips fallback when no API key is available for that backend', async () => {
      process.env.GEMINI_API_KEY = 'gemini-key';

      mockFetch.mockImplementation(async () => freshResponse({ error: 'not found' }, 404));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash')))
        .rejects.toThrow();
    });

    it('does not cascade when model has no fallbackChains entry', async () => {
      process.env.OPENAI_API_KEY = 'openai-key';

      mockFetch.mockImplementation(async () => freshResponse({ error: 'server error' }, 500));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'openai-gpt-5.5')))
        .rejects.toThrow(/500/);
    });

    it('fallback retries use maxRetries=2 (not 3)', async () => {
      process.env.GEMINI_API_KEY = 'gemini-key';
      process.env.ANTHROPIC_API_KEY = 'claude-key';

      let claudeCallCount = 0;
      mockFetch.mockImplementation(async (url: string) => {
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('generativelanguage.googleapis.com')) {
          return freshResponse({ error: 'not found' }, 404);
        }
        // codeql[js/incomplete-url-substring-sanitization] test mock routing, not a security check
        if (url.includes('api.anthropic.com')) {
          claudeCallCount++;
          return freshResponse({ error: 'rate limited' }, 429);
        }
        return freshResponse({ error: 'unknown' }, 500);
      });

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');

      await expect(runWithTimers(adapter.generateText('test', 'gemini-2.5-flash')))
        .rejects.toThrow();
      // Fallback uses maxRetries=2
      expect(claudeCallCount).toBe(2);
    });
  });

  // ── End-to-end backend responses ──────────────────────

  describe('end-to-end mock: Gemini response parsing', () => {
    it('extracts text from valid Gemini response', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody('Gemini says hello'), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await adapter.generateText('prompt', 'gemini-2.5-flash');
      expect(result).toBe('Gemini says hello');
    });

    it('throws on empty candidates', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ candidates: [] }, 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('prompt', 'gemini-2.5-flash')))
        .rejects.toThrow(/No candidates/);
    });

    it('throws on invalid JSON response body', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse('not json at all', 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('prompt', 'gemini-2.5-flash')))
        .rejects.toThrow(/invalid JSON/);
    });
  });

  describe('end-to-end mock: Claude response parsing', () => {
    it('extracts text from valid Claude response', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody('Claude says hello'), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await adapter.generateText('prompt', 'claude-sonnet-4-5');
      expect(result).toBe('Claude says hello');
    });

    it('sends correct headers for Claude', async () => {
      process.env.ANTHROPIC_API_KEY = 'my-claude-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'claude-sonnet-4-5');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      const headers = fetchOpts.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('my-claude-key');
      expect(headers['anthropic-version']).toBe('2023-06-01');
    });

    it('throws on empty content', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ content: [] }, 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('prompt', 'claude-sonnet-4-5')))
        .rejects.toThrow(/No content/);
    });
  });

  describe('end-to-end mock: Groq response parsing', () => {
    it('extracts text from valid Groq response', async () => {
      process.env.GROQ_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody('Groq says hello'), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await adapter.generateText('prompt', 'groq-llama-3.3-70b-versatile');
      expect(result).toBe('Groq says hello');
    });

    it('sends correct auth header for Groq', async () => {
      process.env.GROQ_API_KEY = 'my-groq-key';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'groq-llama-3.3-70b-versatile');

      const fetchOpts = mockFetch.mock.calls[0][1] as RequestInit;
      const headers = fetchOpts.headers as Record<string, string>;
      expect(headers['Authorization']).toBe('Bearer my-groq-key');
    });

    it('throws on empty choices', async () => {
      process.env.GROQ_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ choices: [] }, 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('prompt', 'groq-llama-3.3-70b-versatile')))
        .rejects.toThrow(/No choices/);
    });
  });

  describe('end-to-end mock: OpenAI response parsing', () => {
    it('extracts text from valid OpenAI response', async () => {
      process.env.OPENAI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(openaiOkBody('OpenAI says hello'), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await adapter.generateText('prompt', 'openai-gpt-5.5');
      expect(result).toBe('OpenAI says hello');
    });

    it('throws on missing message output', async () => {
      process.env.OPENAI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse({ output: [] }, 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await expect(runWithTimers(adapter.generateText('prompt', 'openai-gpt-5.5')))
        .rejects.toThrow(/No message output/);
    });
  });

  // ── createCLIAdapter factory ──────────────────────────

  describe('createCLIAdapter', () => {
    it('returns an object implementing AIAdapter interface', async () => {
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      expect(adapter.generateText).toBeTypeOf('function');
    });

    it('returns ExtendedAIAdapter with generate when DEBATE_ENVELOPE is not "0"', async () => {
      process.env.DEBATE_ENVELOPE = '1';
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      expect(adapter.generate).toBeTypeOf('function');
    });

    it('returns ExtendedAIAdapter without generate when DEBATE_ENVELOPE is "0"', async () => {
      process.env.DEBATE_ENVELOPE = '0';
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      expect(adapter.generate).toBeUndefined();
    });

    it('includes generateTextWithSearch method', async () => {
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      expect(adapter.generateTextWithSearch).toBeTypeOf('function');
    });
  });

  // ── generateTextWithSearch fallback logging ───────────

  describe('generateTextWithSearch — no-Tavily WARN', () => {
    async function getModule() {
      vi.resetModules();
      return import('./aiAdapter.js');
    }

    it('emits ai.fallback WARN when TAVILY_API_KEY is unset and backend is non-gemini', async () => {
      process.env.GROQ_API_KEY = 'test-key';
      delete process.env.TAVILY_API_KEY;
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody('result'), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      const result = await adapter.generateTextWithSearch('test prompt', 'groq-llama-3.3-70b-versatile');

      expect(result.text).toBe('result');
      const warnCall = mockRecord.mock.calls.find(
        (c: unknown[]) => (c[0] as { level?: string })?.level === 'warn' &&
          (c[0] as { message?: string })?.message?.includes('TAVILY_API_KEY not set'),
      );
      expect(warnCall).toBeDefined();
      expect((warnCall![0] as { type: string }).type).toBe('ai.fallback');
      expect((warnCall![0] as { message: string }).message).toContain('model=groq-llama-3.3-70b-versatile');
      expect((warnCall![0] as { message: string }).message).toContain('backend=groq');
    });
  });

  // t/3511: a separate search engine is asked the claim, not the start of the request's fixed wording.
  describe('the Tavily search query', () => {
    it.each([
      ['the query given', 'the claim itself', 'the claim itself'],
      ['the start of the prompt when none is given', undefined, 'p'.repeat(400)],
    ])('is %s', async (_name, query, expected) => {
      process.env.GROQ_API_KEY = 'test-key';
      process.env.TAVILY_API_KEY = 'tvly-test';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody('result'), 200));
      vi.resetModules();
      const tavily = await import('../search/tavily.js');
      vi.mocked(tavily.tavilySearch).mockResolvedValue({ results: [] } as never);
      vi.mocked(tavily.buildSearchAugmentedPrompt).mockReturnValue({ augmentedPrompt: 'a', searchQueries: [] });
      const adapter = (await import('./aiAdapter.js')).createCLIAdapter('/fake/root');

      await adapter.generateTextWithSearch!('p'.repeat(900), 'groq-llama-3.3-70b-versatile', query);

      expect(vi.mocked(tavily.tavilySearch).mock.calls.at(-1)![0]).toBe(expected);
      delete process.env.TAVILY_API_KEY;
    });
  });

  // ── Request body construction ─────────────────────────

  describe('request body construction', () => {
    it('passes temperature and maxTokens to Gemini', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'gemini-2.5-flash', {
        temperature: 0.3, maxTokens: 4096,
      });

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      expect(fetchBody.generationConfig.temperature).toBe(0.3);
      expect(fetchBody.generationConfig.maxOutputTokens).toBe(4096);
    });

    it('passes temperature and maxTokens to Claude', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'claude-sonnet-4-5', {
        temperature: 0.1, maxTokens: 2048,
      });

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      expect(fetchBody.temperature).toBe(0.1);
      expect(fetchBody.max_tokens).toBe(2048);
    });

    it('enables JSON mode for Gemini', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'gemini-2.5-flash', { jsonMode: true });

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      expect(fetchBody.generationConfig.responseMimeType).toBe('application/json');
    });

    it('enables JSON mode for Groq', async () => {
      process.env.GROQ_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(groqOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'groq-llama-3.3-70b-versatile', { jsonMode: true });

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      expect(fetchBody.response_format).toEqual({ type: 'json_object' });
    });

    it('uses default temperature 0.7 when not specified', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(geminiOkBody(), 200));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'gemini-2.5-flash');

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      expect(fetchBody.generationConfig.temperature).toBe(0.7);
    });

    it('appends responseSchema instruction to Claude prompt', async () => {
      process.env.ANTHROPIC_API_KEY = 'test-key';
      mockFetch.mockImplementation(async () => freshResponse(claudeOkBody(), 200));

      const schema = { type: 'object', properties: { result: { type: 'string' } } };
      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('prompt', 'claude-sonnet-4-5', { responseSchema: schema });

      const fetchBody = JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string);
      const userContent = fetchBody.messages[0].content;
      expect(userContent).toContain('JSON object conforming to this schema');
      expect(userContent).toContain('"result"');
    });
  });

  // ── Served-identity classifier integration (t/4017) ─────
  // Verifies that aiAdapter passes the loaded registry as identityRegistry to callProvider,
  // enabling the Phase-3 divergence classifier (t/3731) on the CLI path.

  describe('served-identity classifier integration (t/4017)', () => {
    // Identity tracker lives in module scope; ensure a fresh import for each test
    // independent of outer afterEach timing (t/4112).
    beforeEach(() => { vi.resetModules(); });
    it('warns on divergent served identity and reports registryPresent on firstSeen', async () => {
      // Registry with two distinct Gemini entries so the classifier can detect divergence.
      const divergentRegistry = makeRegistry({
        models: [
          { id: 'gemini-3.5-flash', apiModelId: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash', backend: 'gemini' },
          { id: 'gemini-3.5-flash-lite', apiModelId: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite', backend: 'gemini' },
        ],
        fallbackChains: {},
      });
      mockReadFileSync.mockReturnValue(JSON.stringify(divergentRegistry));
      process.env.GEMINI_API_KEY = 'test-key';

      // Provider serves gemini-3.5-flash-lite when we sent gemini-3.5-flash (load-bearing fixture, t/3731#11).
      mockFetch.mockResolvedValue(freshResponse({
        ...geminiOkBody('response text'),
        modelVersion: 'gemini-3.5-flash-lite',
      }));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test prompt', 'gemini-3.5-flash');

      const identityEvents = mockRecord.mock.calls
        .map(([e]: [{ type: string; level: string; data?: Record<string, unknown> }]) => e)
        .filter(e => e.type === 'ai.model_identity');

      expect(identityEvents).toHaveLength(1);
      expect(identityEvents[0].level).toBe('warn');
      expect(identityEvents[0].data).toMatchObject({
        state: 'divergent',
        firstSeen: true,
        registryPresent: true,
      });
    });

    it('emits info (not warn) when served id matches sent id', async () => {
      process.env.GEMINI_API_KEY = 'test-key';
      // Provider echoes back the same model id — agree state, stays info.
      mockFetch.mockResolvedValue(freshResponse({
        ...geminiOkBody(),
        modelVersion: 'gemini-2.5-flash',
      }));

      const mod = await getModule();
      const adapter = mod.createCLIAdapter('/fake/root');
      await adapter.generateText('test', 'gemini-2.5-flash');

      const identityEvents = mockRecord.mock.calls
        .map(([e]: [{ type: string; level: string; data?: Record<string, unknown> }]) => e)
        .filter(e => e.type === 'ai.model_identity');

      expect(identityEvents).toHaveLength(1);
      expect(identityEvents[0].level).toBe('info');
      expect(identityEvents[0].data).toMatchObject({ state: 'agree' });
    });
  });

});
