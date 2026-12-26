// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3442: the adapter's total timer does not apply to Ollama; the provider's own signal and the caller's abort reach the request.
// t/3443: a stopped call is not sent again, and an Ollama error that explains itself is not retried for its wording.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), addContextContributor: vi.fn() }) }));
vi.mock('../embeddings/onnxEmbedding.js', () => ({ computeEmbedding: vi.fn(), computeEmbeddings: vi.fn(), tryWarmup: vi.fn().mockResolvedValue(false), isReady: vi.fn().mockReturnValue(false) }));

const registry = {
  backends: [{ id: 'ollama', label: 'Ollama' }],
  models: [{ id: 'ollama-gemma', apiModelId: 'gemma4', label: 'Gemma', backend: 'ollama' }],
  fallbackChains: {},
  contextWindows: { ollama: 8192 },
};
vi.mock('fs', () => {
  const existsSync = () => true;
  const readFileSync = () => JSON.stringify(registry);
  return { default: { existsSync, readFileSync }, existsSync, readFileSync };
});

const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: 'written slowly' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const mockFetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>();
/** The server here has no `/api/chat`, so the provider uses `/v1` (t/3432). `mockFetch` sees only the `/v1` calls. */
const server = async (url: unknown, init?: RequestInit): Promise<Response> => {
  if (String(url).endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
  if (String(url).endsWith('/api/chat')) return new Response('404 page not found', { status: 404 });
  return mockFetch(url, init);
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('fetch', server);
  mockFetch.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const adapter = async () => (await import('./aiAdapter')).createCLIAdapter('/fake/root');

/** A request that answers only when the test says, and rejects if its signal aborts. */
function heldRequest() {
  let answer!: (r: Response) => void;
  let signal: AbortSignal | undefined;
  mockFetch.mockImplementation((_url, init) => new Promise<Response>((resolve, reject) => {
    signal = init?.signal ?? undefined;
    answer = resolve;
    if (signal?.aborted) reject(signal.reason);   // as real fetch does
    signal?.addEventListener('abort', () => reject(signal!.reason), { once: true });
  }));
  return { answer: () => answer(ok()), signal: () => signal };
}

describe('Ollama calls in the command-line adapter (t/3442)', () => {
  it('are not cut off by a total timer in the adapter', async () => {
    const held = heldRequest();
    const call = (await adapter()).generateText('p', 'ollama-gemma', { timeoutMs: 1_000 });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(held.signal()?.aborted).toBe(false);
    held.answer();
    await expect(call).resolves.toBe('written slowly');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("still stop when the caller's signal aborts", async () => {
    const held = heldRequest();
    const caller = new AbortController();
    const call = (await adapter()).generateText('p', 'ollama-gemma', { signal: caller.signal });
    const failed = expect(call).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10);
    caller.abort();
    await failed;
    expect(held.signal()?.aborted).toBe(true);
  });

  it('are sent once when the caller stops them, and end with the abort (t/3443)', async () => {
    heldRequest();
    const caller = new AbortController();
    const failed = expect((await adapter()).generateText('p', 'ollama-gemma', { signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(10);
    caller.abort();
    await failed;
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('are not sent at all when already stopped (t/3443)', async () => {
    const caller = new AbortController();
    caller.abort();
    await expect((await adapter()).generateText('p', 'ollama-gemma', { signal: caller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // ECONNREFUSED is a word only the adapter's retry reads (not withRetry's), so one request means the adapter did not retry.
  it('are not retried for the wording of an error that explains itself (t/3443)', async () => {
    const cli = await adapter();
    const { ActionableError } = await import('./errors.js');   // the class the adapter just loaded: modules are reset between tests
    mockFetch.mockRejectedValue(new ActionableError({ goal: 'g', problem: 'connect ECONNREFUSED, as explained', location: 'l', nextSteps: ['n'] }));
    const failed = expect(cli.generateText('p', 'ollama-gemma')).rejects.toThrow(/connect ECONNREFUSED, as explained/);
    await vi.advanceTimersByTimeAsync(600_000);
    await failed;
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("treat the provider's own time limit as a timeout: one more try, then the plain message", async () => {
    mockFetch.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    const failed = expect((await adapter()).generateText('p', 'ollama-gemma')).rejects.toThrow(/AI call timed out/);
    await vi.advanceTimersByTimeAsync(10);
    await failed;
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
