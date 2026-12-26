// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3432: the /api/chat call. What is sent, which context window is asked for, how the streamed reply and its
// failures are read, and when a silent server is given up on (t/3439).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ActionableError } from '../../debate/errors.js';
import { clearDynamicModels, registerDynamicModels } from '../registry.js';
import { CLI_RETRY_CONFIG, withRetry } from '../retry.js';
import type { FetchFn, GenerateOptions } from '../types.js';
import { generateViaOllama, resetOllamaThinkingMemo } from './ollama.js';
import { clearGlobalRecorder, setGlobalRecorder } from '../../flight-recorder/index.js';
import type { FlightRecorder } from '../../flight-recorder/flightRecorder.js';
import { listOllamaModels } from '../../electron-shared/modelDiscovery.js';
import { OLLAMA_MAX_REPLY_BYTES, OLLAMA_SILENCE_MS } from './ollamaChat.js';

const BASE = 'http://box:11434';

interface Reply { status?: number; lines?: unknown[]; text?: string }
const done = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ model: 'm', done: true, done_reason: 'stop', prompt_eval_count: 5, eval_count: 2, ...extra });
const answer: Reply = { lines: [{ message: { content: 'o' } }, { message: { content: 'k' } }, done()] };
const refusal = (status: number, error: string): Reply => ({ status, text: JSON.stringify({ error }) });

interface Body { model: string; stream: boolean; truncate: boolean; shift: boolean; think?: unknown; format?: unknown; options: { num_ctx: number; num_predict: number; temperature: number } }
let sent: Body[] = [];
let urls: string[] = [];

function server(replies: Reply[], loaded: { name: string; context_length: number }[] = []): FetchFn {
  return (async (url: string, init?: { body?: string }) => {
    if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: loaded }));
    urls.push(url);
    sent.push(JSON.parse(init!.body!) as Body);
    const r = replies[Math.min(sent.length, replies.length) - 1];
    return new Response(r.text ?? r.lines!.map((l) => JSON.stringify(l)).join('\n') + '\n', { status: r.status ?? 200 });
  }) as unknown as FetchFn;
}

const call = (fetchFn: FetchFn, opts: GenerateOptions = {}, prompt = 'q', model = 'm') =>
  generateViaOllama(fetchFn, prompt, model, '', { baseUrl: BASE, timeoutMs: 1000, ...opts });
const failure = (p: Promise<unknown>): Promise<ActionableError> => p.then(() => { throw new Error('expected a failure'); }, (e: ActionableError) => e);
/** A prompt of `tokens` estimated tokens (3.5 characters each). */
const promptOf = (tokens: number): string => 'x'.repeat(Math.floor(tokens * 3.5));
const reasoner = (num_ctx?: number): void => { registerDynamicModels('ollama', [{ name: 'm', thinking: true, ...(num_ctx ? { num_ctx } : {}) }], { baseUrl: BASE }); };

beforeEach(() => { sent = []; urls = []; resetOllamaThinkingMemo(); clearDynamicModels(); });

describe('what is sent', () => {
  it('asks /api/chat to stream, and never to cut the prompt or the context silently', async () => {
    const result = await call(server([answer]), { temperature: 0.2 });
    expect(urls).toEqual([`${BASE}/api/chat`]);
    expect(sent[0]).toMatchObject({ model: 'm', stream: true, truncate: false, shift: false, think: 'low', options: { num_ctx: 32_768, num_predict: 8192, temperature: 0.2 } });
    expect(sent[0]).not.toHaveProperty('format');
    expect(result).toMatchObject({ text: 'ok', stopReason: 'stop', usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 }, providerReportedModel: 'm' });
    expect(result.diagnostics).toMatchObject({ httpStatus: 200 });
  });

  it('sends a schema or JSON mode as `format`, with thinking off', async () => {
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    await call(server([answer]), { responseSchema: schema, jsonMode: true });
    await call(server([answer]), { jsonMode: true });
    expect(sent.map((b) => [b.format, b.think])).toEqual([[schema, false], ['json', false]]);
  });

  it('drops the thinking setting for a model that refuses it, and remembers', async () => {
    const fetchFn = server([refusal(400, '"m" does not support thinking'), answer]);
    expect((await call(fetchFn)).text).toBe('ok');
    await call(fetchFn);
    expect(sent.map((b) => b.think)).toEqual(['low', undefined, undefined]);
  });
});

describe('the context window', () => {
  const windowFor = async (tokens: number, loaded?: { name: string; context_length: number }[]): Promise<number> => {
    sent = [];
    await call(server([answer], loaded), {}, promptOf(tokens));
    return sent[0].options.num_ctx;
  };

  it('is 32768 while the prompt and the answer room fit, then 65536, and does not shrink again', async () => {
    expect(await windowFor(24_000)).toBe(32_768);
    expect(await windowFor(25_000)).toBe(65_536);
    expect(await windowFor(10)).toBe(65_536);
  });

  it('keeps more room for a model that reasons', async () => {
    reasoner();
    expect(await windowFor(17_000)).toBe(65_536);
  });

  it("stops at the model's maximum, and refuses a prompt that can't fit before sending", async () => {
    reasoner(8192);
    expect(await windowFor(100)).toBe(8192);
    sent = [];
    const error = await failure(call(server([answer]), {}, promptOf(8000)));
    expect(error.problem).toContain('too long for the context window');
    expect(sent).toHaveLength(0);
  });

  it('refuses a prompt over 65536 tokens', async () => {
    await expect(call(server([answer]), {}, promptOf(66_000))).rejects.toThrow(/too long for the context window/);
    expect(sent).toHaveLength(0);
  });

  it('uses the window the model is already loaded with when that is larger', async () => {
    expect(await windowFor(10, [{ name: 'other', context_length: 200_000 }])).toBe(32_768);
    expect(await windowFor(10, [{ name: 'm', context_length: 131_072 }])).toBe(131_072);
  });

  const noMemory = refusal(500, 'model requires more system memory (20.1 GiB) than is available (8.0 GiB)');

  it('tries the smaller window once when the server lacks memory and the prompt fits it', async () => {
    const result = await call(server([noMemory, answer]), {}, promptOf(26_000));
    expect(result.text).toBe('ok');
    expect(sent.map((b) => b.options.num_ctx)).toEqual([65_536, 32_768]);
  });

  it('names the window it tried when there is no smaller one to use', async () => {
    const error = await failure(call(server([noMemory]), {}, promptOf(40_000)));
    expect(error.problem).toContain('does not have the memory');
    expect(error.problem).toContain('65536');
    expect(sent).toHaveLength(1);
  });
});

describe('the reply', () => {
  it('reads lines split across network chunks', async () => {
    const bytes = new TextEncoder().encode(answer.lines!.map((l) => JSON.stringify(l)).join('\n'));
    const fetchFn = (async (url: string) => url.endsWith('/api/ps') ? new Response('{}') : new Response(new ReadableStream({
      start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close(); },
    }))) as unknown as FetchFn;
    expect((await call(fetchFn)).text).toBe('ok');
  });

  it('is an error when it ends before `done`, never a partial answer', async () => {
    await expect(call(server([{ lines: [{ message: { content: 'half' } }] }]))).rejects.toThrow(/ended before the model finished/);
  });

  it('is an error when the server reports one mid-stream', async () => {
    await expect(call(server([{ lines: [{ message: { content: 'half' } }, { error: 'llama runner process has terminated' }] }]))).rejects.toThrow(/runner process has terminated/);
  });

  it('returns a cut-off answer that has text; one that is all reasoning is an error', async () => {
    const cut = done({ done_reason: 'length' });
    expect(await call(server([{ lines: [{ message: { content: 'half' } }, cut] }]))).toMatchObject({ text: 'half', stopReason: 'max_tokens' });
    await expect(call(server([{ lines: [{ message: { thinking: 'hmm' } }, cut] }]))).rejects.toThrow(/exhausted its token budget on reasoning/);
  });

  it('says a too-long prompt is too long, with no talk of whether Ollama is running', async () => {
    const error = await failure(call(server([refusal(400, 'request (5635 tokens) exceeds the available context size (2048 tokens), try increasing it')])));
    expect(error.problem).toContain('too long for the context window');
    expect(error.nextSteps.join(' ')).not.toContain('running');
  });
});

describe('a server without /api/chat', () => {
  const v1: Reply = { text: JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };

  it('gets the /v1 call, then and afterwards', async () => {
    const fetchFn = server([{ status: 404, text: '404 page not found' }, v1]);
    expect((await call(fetchFn)).text).toBe('ok');
    await call(fetchFn);
    expect(urls.map((u) => u.slice(BASE.length))).toEqual(['/api/chat', '/v1/chat/completions', '/v1/chat/completions']);
  });

  it('is not what a missing model means', async () => {
    await expect(call(server([refusal(404, "model 'm' not found")]))).rejects.toThrow(/not found/);
    expect(urls).toHaveLength(1);
  });
});

describe('a reply that is all reasoning is asked for once more (t/3423)', () => {
  const thought = (reason = 'stop'): Reply => ({ lines: [{ message: { thinking: 'hmm' } }, done({ done_reason: reason, prompt_eval_count: 10, eval_count: 100 })] });
  const warnings: { message: string; data?: Record<string, unknown> }[] = [];
  beforeEach(() => {
    warnings.length = 0;
    setGlobalRecorder({ record: (e: { message: string; data?: Record<string, unknown> }) => { warnings.push(e); } } as unknown as FlightRecorder);
  });
  afterEach(() => { clearGlobalRecorder(); });

  it.each(['stop', 'length'])('with thinking off, when it ended %s; both calls are counted and a WARN says what was lost', async (reason) => {
    const result = await call(server([thought(reason), answer]));
    expect(result).toMatchObject({ text: 'ok', stopReason: 'stop', usage: { promptTokens: 15, completionTokens: 102, totalTokens: 117 } });
    expect(sent.map((b) => b.think)).toEqual(['low', false]);
    expect(sent[1].options).toEqual(sent[0].options);
    expect(warnings[0].message).toMatch(/reasoning and no answer/);
    expect(warnings[0].data).toMatchObject({ model: 'm', rawStopReason: reason, promptTokens: 10, completionTokens: 100, lostMs: expect.any(Number) });
  });

  it('but not when the answer has text, even cut off, or when there was no reasoning', async () => {
    await call(server([{ lines: [{ message: { thinking: 'hmm', content: 'half' } }, done({ done_reason: 'length' })] }]));
    await call(server([{ lines: [done()] }]));
    expect(sent).toHaveLength(2);
  });

  it('once only: a second empty reply that stopped is returned empty, as before, with both calls counted', async () => {
    const result = await call(server([thought(), thought()]));
    expect(result).toMatchObject({ text: '', stopReason: 'stop', usage: { promptTokens: 20, completionTokens: 200 } });
    expect(sent).toHaveLength(2);
  });

  it('once only: after a cut-off, the plain error, which is not retried', async () => {
    const fetchFn = server([thought('length'), { lines: [done({ done_reason: 'length' })] }]);
    const attempts = vi.fn(() => call(fetchFn));
    const error = await failure(withRetry(attempts, CLI_RETRY_CONFIG, 'x'));
    expect(error.problem).toContain('exhausted its token budget on reasoning');
    expect(error.problem).toContain('completion_tokens: 100');
    expect(attempts).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
  });

  it('keeps the first reply when the server refuses the second request', async () => {
    const result = await call(server([thought(), refusal(500, 'runner crashed')]));
    expect(result).toMatchObject({ text: '', usage: { promptTokens: 10, completionTokens: 100 } });
    expect(warnings[1].data).toMatchObject({ refusal: 'runner crashed' });
  });

  it("stops on the caller's Stop while asking again", async () => {
    const stop = new AbortController();
    let asked = 0;
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/api/ps')) return new Response('{}');
      if (++asked === 1) return new Response(thought().lines!.map((l) => JSON.stringify(l)).join('\n'));
      setTimeout(() => stop.abort(), 0);
      return new Response(new ReadableStream({ start() { /* never answers */ } }));
    }) as unknown as FetchFn;
    await expect(call(fetchFn, { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(asked).toBe(2);
  });

  it('has no total time limit over the two calls', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let asked = 0;
      const fetchFn = (async (url: string) => {
        if (url.endsWith('/api/ps')) return new Response('{}');
        const lines = (++asked === 1 ? thought() : answer).lines!;
        // Each reply begins just inside the time allowed for one.
        return new Response(new ReadableStream({
          start(c) { setTimeout(() => { c.enqueue(new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join('\n'))); c.close(); }, 900); },
        }));
      }) as unknown as FetchFn;
      let value: unknown;
      let error: unknown;
      void call(fetchFn, { timeoutMs: 1000 }).then((v) => { value = v; }, (e: unknown) => { error = e; });
      await vi.advanceTimersByTimeAsync(2000);
      expect(error).toBeUndefined();
      expect(value).toMatchObject({ text: 'ok' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('time limits (t/3439)', () => {
  let push: (line: unknown) => void;
  let finish: () => void;
  let cancelled = false;
  /** Sends only what the test pushes, and ignores the abort signal, so the provider must stop on its own. */
  const slow = (async (url: string) => url.endsWith('/api/ps') ? new Response('{}') : new Response(new ReadableStream({
    start(c) {
      push = (line) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
      finish = () => c.close();
    },
    cancel() { cancelled = true; },
  }))) as unknown as FetchFn;

  const settled = (p: Promise<unknown>): { value?: unknown; error?: Error } => {
    const out: { value?: unknown; error?: Error } = {};
    p.then((v) => { out.value = v; }, (e: Error) => { out.error = e; });
    return out;
  };

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); cancelled = false; });
  afterEach(() => { vi.useRealTimers(); });

  it('lets a model that keeps writing run far past any fixed total', async () => {
    const out = settled(call(slow, { timeoutMs: 900_000 }));
    await vi.advanceTimersByTimeAsync(800_000);
    for (let i = 0; i < 20; i++) {
      push({ message: { thinking: 'still' } });
      await vi.advanceTimersByTimeAsync(OLLAMA_SILENCE_MS - 1000);
    }
    push(done({ message: { content: 'ok' } }));
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(out.error).toBeUndefined();
    expect(out.value).toMatchObject({ text: 'ok' });
  });

  it('gives up after silence once the answer has started', async () => {
    const out = settled(call(slow, { timeoutMs: 900_000 }));
    await vi.advanceTimersByTimeAsync(0);
    push({ message: { content: 'o' } });
    await vi.advanceTimersByTimeAsync(OLLAMA_SILENCE_MS + 1);
    expect(out.error).toMatchObject({ name: 'TimeoutError', message: 'Ollama sent nothing for 180 s' });
    expect(cancelled).toBe(true);
  });

  it('waits the whole timeout for the first chunk', async () => {
    const out = settled(call(slow, { timeoutMs: 900_000 }));
    await vi.advanceTimersByTimeAsync(899_000);
    expect(out.error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(out.error).toMatchObject({ name: 'TimeoutError' });
  });

  it("stops at once on the caller's Stop", async () => {
    const stop = new AbortController();
    const out = settled(call(slow, { signal: stop.signal }));
    await vi.advanceTimersByTimeAsync(0);
    push({ message: { content: 'o' } });
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(out.error).toMatchObject({ name: 'AbortError' });
    expect(cancelled).toBe(true);
  });
});

describe("Node's 300 s limit on a reply beginning (t/3439)", () => {
  it.each([['/api/chat', false], ['/v1', true]])('is not retried on %s', async (_path, v1Only) => {
    let asked = 0;
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/api/ps')) return new Response('{}');
      if (v1Only && url.endsWith('/api/chat')) return new Response('404 page not found', { status: 404 });
      asked++;
      throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } });
    }) as unknown as FetchFn;
    const error = await failure(withRetry(() => call(fetchFn), CLI_RETRY_CONFIG, 'ollama/m'));
    expect(error.problem).toContain('had not begun to reply after 300 s');
    // The debate adapter retries by wording, over the whole message (p/264#128).
    expect(error.message).not.toMatch(/timed out|fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT/i);
    expect(asked).toBe(1);
  });

  it('leaves another failed fetch as it was', async () => {
    const down = (async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); }) as unknown as FetchFn;
    await expect(call(down)).rejects.toThrow(TypeError);
  });
});


describe('a reply that never ends (t/3445)', () => {
  const chunk = 1024 * 1024;
  const endless = (piece: string, status = 200): { fetchFn: FetchFn; read: () => number; cancelled: () => boolean } => {
    let read = 0;
    let cancelled = false;
    const bytes = new TextEncoder().encode(piece);
    const fetchFn = (async (url: string) => {
      if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
      return new Response(new ReadableStream<Uint8Array>({
        pull: (controller) => { read += bytes.byteLength; controller.enqueue(bytes); },
        cancel: () => { cancelled = true; },
      }), { status });
    }) as unknown as FetchFn;
    return { fetchFn, read: () => read, cancelled: () => cancelled };
  };
  const stopsAtTheCap = async (piece: string, status?: number): Promise<void> => {
    const server = endless(piece, status);
    const attempts = vi.fn(() => call(server.fetchFn, { timeoutMs: 30_000 }));
    const error = await failure(withRetry(attempts, CLI_RETRY_CONFIG, 'x'));
    expect(error.problem).toMatch(/more than 32 MB/);
    expect(attempts).toHaveBeenCalledTimes(1);
    expect(server.cancelled()).toBe(true);
    expect(server.read()).toBeLessThan(OLLAMA_MAX_REPLY_BYTES + 3 * chunk);
  };

  it('stops an endless line', () => stopsAtTheCap('x'.repeat(chunk)));
  it('stops endless lines', () => stopsAtTheCap(`${JSON.stringify({ message: { content: 'x'.repeat(chunk) } })}\n`));
  it('stops an endless error body', () => stopsAtTheCap('x'.repeat(chunk), 500));

  describe('the model lists (t/3459)', () => {
    const only = (path: string, other: Record<string, unknown>): { fetchFn: FetchFn; big: ReturnType<typeof endless> } => {
      const big = endless('x'.repeat(chunk));
      const fetchFn = (async (url: string) => url.endsWith(path)
        ? big.fetchFn(`${BASE}/api/chat`)
        : new Response(JSON.stringify(other))) as unknown as FetchFn;
      return { fetchFn, big };
    };

    it('refuses an endless /api/tags reply', async () => {
      const { fetchFn, big } = only('/api/tags', {});
      const error = await failure(listOllamaModels(BASE, fetchFn));
      expect(error.problem).toMatch(/more than 4 MB/);
      expect(big.cancelled()).toBe(true);
      expect(big.read()).toBeLessThan(8 * chunk);
    });

    it('keeps the model, with no details, when its /api/show reply is endless', async () => {
      const { fetchFn, big } = only('/api/show', { models: [{ name: 'm' }] });
      expect((await listOllamaModels(BASE, fetchFn)).map((m) => m.name)).toEqual(['m']);
      expect(big.cancelled()).toBe(true);
    });

    it('carries on without an endless /api/ps reply', async () => {
      const big = endless('x'.repeat(chunk));
      const fetchFn = (async (url: string) => url.endsWith('/api/ps')
        ? big.fetchFn(`${BASE}/api/chat`)
        : new Response(`${JSON.stringify({ message: { content: 'ok' }, done: true })}\n`)) as unknown as FetchFn;
      expect((await call(fetchFn, { timeoutMs: 30_000 })).text).toBe('ok');
      expect(big.cancelled()).toBe(true);
    });
  });

  it('stops an endless reply on the /v1 path too (t/3452)', async () => {
    const big = endless('x'.repeat(chunk));
    const fetchFn = (async (url: string, init?: RequestInit) =>
      url.endsWith('/api/chat') ? new Response('404 page not found', { status: 404 }) : big.fetchFn(url, init)) as unknown as FetchFn;
    const attempts = vi.fn(() => call(fetchFn, { timeoutMs: 30_000 }));
    const error = await failure(withRetry(attempts, CLI_RETRY_CONFIG, 'x'));
    expect(error.problem).toMatch(/more than 32 MB/);
    expect(attempts).toHaveBeenCalledTimes(1);
    expect(big.cancelled()).toBe(true);
    expect(big.read()).toBeLessThan(OLLAMA_MAX_REPLY_BYTES + 3 * chunk);
  });
});

describe('follow-ups (t/3432#13)', () => {
  it('never retries a too-long refusal, even when its numbers read as 429 or 503', async () => {
    reasoner(8192);
    const attempts = vi.fn(() => call(server([answer]), {}, promptOf(42_900)));
    const error = await failure(withRetry(attempts, CLI_RETRY_CONFIG, 'x'));
    expect(error.problem).toContain('42900');
    expect(attempts).toHaveBeenCalledTimes(1);
  });

  it.each([
    'json: cannot unmarshal string into Go struct field ChatRequest.think of type bool',
    'invalid think value: "low"',
  ])('sends free text no level to a server that refuses one, and keeps `false` for a JSON shape: %s', async (message) => {
    const fetchFn = server([refusal(400, message), answer, answer, answer]);
    expect((await call(fetchFn)).text).toBe('ok');
    await call(fetchFn);
    await call(fetchFn, { jsonMode: true });
    expect(sent.map((b) => b.think)).toEqual(['low', undefined, undefined, false]);
  });

  const tooLong = refusal(400, 'request (40000 tokens) exceeds the available context size (32768 tokens)');

  it('tries 65536 once when the server says the prompt is too long at 32768, then stays there', async () => {
    const fetchFn = server([tooLong, answer, answer]);
    expect((await call(fetchFn)).text).toBe('ok');
    await call(fetchFn);
    expect(sent.map((b) => b.options.num_ctx)).toEqual([32_768, 65_536, 65_536]);
  });

  it('gives up if 65536 is too small as well', async () => {
    const error = await failure(call(server([tooLong])));
    expect(error.problem).toMatch(/too long/);
    expect(sent.map((b) => b.options.num_ctx)).toEqual([32_768, 65_536]);
  });

  it("does not go past the model's maximum", async () => {
    reasoner(32_768);
    await failure(call(server([tooLong])));
    expect(sent).toHaveLength(1);
  });
});
