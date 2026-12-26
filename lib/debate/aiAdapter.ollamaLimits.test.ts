// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3442: the adapter's total timer does not apply to Ollama; the provider's own signal and the caller's abort reach the request.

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

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('fetch', mockFetch);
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

  it("treat the provider's own time limit as a timeout: one more try, then the plain message", async () => {
    mockFetch.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    const failed = expect((await adapter()).generateText('p', 'ollama-gemma')).rejects.toThrow(/AI call timed out/);
    await vi.advanceTimersByTimeAsync(10);
    await failed;
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
