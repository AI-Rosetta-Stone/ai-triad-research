// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateViaAzure, _resetAzureNewerFormMemoForTests } from './azure.js';
import type { GenerateOptions } from '../types.js';

const record = vi.fn();
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));

const OPTS: GenerateOptions = { timeoutMs: 30_000 };

function mockFetch(status: number, body: unknown): ReturnType<typeof vi.fn> {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  });
}

describe('generateViaAzure', () => {
  const savedEndpoint = process.env.AZURE_OPENAI_ENDPOINT;

  beforeEach(() => {
    process.env.AZURE_OPENAI_ENDPOINT = 'https://my-resource.openai.azure.com';
  });

  afterEach(() => {
    if (savedEndpoint !== undefined) {
      process.env.AZURE_OPENAI_ENDPOINT = savedEndpoint;
    } else {
      delete process.env.AZURE_OPENAI_ENDPOINT;
    }
  });

  it('sends request with correct URL and api-key header', async () => {
    const fetchFn = mockFetch(200, {
      choices: [{ message: { content: 'Hello' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });

    await generateViaAzure(fetchFn, 'test prompt', 'gpt-4o', 'test-key', OPTS);

    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://my-resource.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21');
    expect(init.headers['api-key']).toBe('test-key');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('returns text and usage from successful response', async () => {
    const fetchFn = mockFetch(200, {
      choices: [{ message: { content: 'Generated text' } }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    });

    const result = await generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS);

    expect(result.text).toBe('Generated text');
    expect(result.usage).toEqual({
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
    });
  });

  it('includes system message when provided', async () => {
    const fetchFn = mockFetch(200, {
      choices: [{ message: { content: 'ok' } }],
    });

    await generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', {
      ...OPTS,
      systemMessage: 'You are a helpful assistant',
    });

    const body = JSON.parse(fetchFn.mock.calls[0][1].body);
    expect(body.messages[0]).toEqual({ role: 'system', content: 'You are a helpful assistant' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'prompt' });
  });

  it('enables JSON mode when jsonMode is set', async () => {
    const fetchFn = mockFetch(200, {
      choices: [{ message: { content: '{"key": "value"}' } }],
    });

    await generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', {
      ...OPTS,
      jsonMode: true,
    });

    const body = JSON.parse(fetchFn.mock.calls[0][1].body);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });

  it('strips trailing slashes from endpoint', async () => {
    process.env.AZURE_OPENAI_ENDPOINT = 'https://my-resource.openai.azure.com///';
    const fetchFn = mockFetch(200, {
      choices: [{ message: { content: 'ok' } }],
    });

    await generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS);

    const url = fetchFn.mock.calls[0][0] as string;
    expect(url.startsWith('https://my-resource.openai.azure.com/openai/')).toBe(true);
  });

  it('throws ActionableError when endpoint is not set', async () => {
    delete process.env.AZURE_OPENAI_ENDPOINT;
    const fetchFn = mockFetch(200, {});

    await expect(generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS))
      .rejects.toThrow('AZURE_OPENAI_ENDPOINT');
  });

  it('throws ActionableError on 429 rate limit', async () => {
    const fetchFn = mockFetch(429, 'Rate limited');

    await expect(generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS))
      .rejects.toThrow('429');
  });

  it('throws ActionableError on 401 auth error', async () => {
    const fetchFn = mockFetch(401, 'Unauthorized');

    await expect(generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS))
      .rejects.toThrow('401');
  });

  it('throws ActionableError on invalid JSON response', async () => {
    const fetchFn = mockFetch(200, 'not json {{{');

    await expect(generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS))
      .rejects.toThrow('invalid JSON');
  });

  it('throws ActionableError when no choices in response', async () => {
    const fetchFn = mockFetch(200, { choices: [] });

    await expect(generateViaAzure(fetchFn, 'prompt', 'gpt-4o', 'key', OPTS))
      .rejects.toThrow('No choices');
  });

  it('uses deployment name from apiModelId in URL', async () => {
    const fetchFn = mockFetch(200, {
      choices: [{ message: { content: 'ok' } }],
    });

    await generateViaAzure(fetchFn, 'prompt', 'my-custom-deployment', 'key', OPTS);

    const url = fetchFn.mock.calls[0][0] as string;
    expect(url).toContain('/deployments/my-custom-deployment/');
  });
});

describe('generateViaAzure — a deployment upgraded to a newer model (t/3875)', () => {
  const savedEndpoint = process.env.AZURE_OPENAI_ENDPOINT;
  beforeEach(() => {
    process.env.AZURE_OPENAI_ENDPOINT = 'https://my-resource.openai.azure.com';
    _resetAzureNewerFormMemoForTests();
    record.mockClear();
  });
  afterEach(() => {
    if (savedEndpoint !== undefined) process.env.AZURE_OPENAI_ENDPOINT = savedEndpoint;
    else delete process.env.AZURE_OPENAI_ENDPOINT;
  });

  const reply = (status: number, body: unknown) => ({ ok: status < 300, status, text: () => Promise.resolve(JSON.stringify(body)) });
  const ok = (content: string | null = 'hi', finish = 'stop') => reply(200, { model: 'gpt-5.1', choices: [{ message: { content }, finish_reason: finish }] });
  const refusal = (param: string, code = 'unsupported_parameter') => reply(400, { error: { code, param, message: 'refused' } });
  const sent = (f: ReturnType<typeof vi.fn>, i: number) => JSON.parse(f.mock.calls[i][1].body);
  const call = (f: ReturnType<typeof vi.fn>, extra: Partial<GenerateOptions> = {}) =>
    generateViaAzure(f, 'p', 'gpt-4o', 'k', { ...OPTS, maxTokens: 500, ...extra });

  it('sends a model that accepts it the same request as before, once', async () => {
    const f = vi.fn().mockResolvedValue(ok());
    await call(f);
    expect(f).toHaveBeenCalledOnce();
    expect(sent(f, 0)).toEqual({ messages: [{ role: 'user', content: 'p' }], temperature: 0.7, max_tokens: 500 });
  });

  it.each([
    ['max_tokens', 'unsupported_parameter'],
    ['temperature', 'unsupported_value'],
  ])('resends without either when %s alone is refused (%s)', async (param, code) => {
    const f = vi.fn().mockResolvedValueOnce(refusal(param, code)).mockResolvedValue(ok());
    expect((await call(f)).text).toBe('hi');
    expect(sent(f, 1)).toEqual({ messages: [{ role: 'user', content: 'p' }], max_completion_tokens: 16384 });
  });

  it('reads the message when the error carries no code and param', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(reply(400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model." } }))
      .mockResolvedValue(ok());
    await call(f);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['another parameter', refusal('response_format')],
    ['max_tokens refused for another reason', refusal('max_tokens', 'integer_above_max_value')],
    ['a content filter', reply(400, { error: { code: 'content_filter', message: 'temperature of the debate' } })],
  ])('does not resend on a 400 for %s', async (_name, bad) => {
    const f = vi.fn().mockResolvedValue(bad);
    await expect(call(f)).rejects.toThrow('400');
    expect(f).toHaveBeenCalledOnce();
  });

  it('resends once at most', async () => {
    const f = vi.fn().mockResolvedValue(refusal('max_tokens'));
    await expect(call(f)).rejects.toThrow('400');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('uses the newer form straight away on the next call to that deployment only', async () => {
    const f = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(ok());
    await call(f);
    await call(f, { maxTokens: 20000 });
    expect(f).toHaveBeenCalledTimes(3);
    expect(sent(f, 2).max_completion_tokens).toBe(20000);
    await generateViaAzure(f, 'p', 'other', 'k', OPTS);
    expect(sent(f, 3).max_tokens).toBe(8192);
  });

  it('raises instead of returning empty text when the budget went on reasoning', async () => {
    const f = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(ok('', 'length'));
    await expect(call(f)).rejects.toThrow('spent its whole output budget on reasoning');
  });

  const warnings = () => record.mock.calls.map(c => c[0]).filter(e => e.component === 'ai-client.azure' && e.level === 'warn');

  it('logs one WARN naming the deployment and the model Azure served', async () => {
    const f = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(ok());
    await call(f);
    await call(f);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0].message).toContain('"gpt-4o" (serving gpt-5.1)');
  });

  it('logs the WARN even when the re-sent request fails', async () => {
    const f = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(reply(429, {}));
    await expect(call(f)).rejects.toThrow('429');
    expect(warnings()).toHaveLength(1);
  });

  it('keeps JSON mode in the newer form', async () => {
    const f = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(ok('{}'));
    await call(f, { jsonMode: true });
    expect(sent(f, 1).response_format).toEqual({ type: 'json_object' });
  });

  it('returns a cut-off answer that has text', async () => {
    const f = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(ok('partial', 'length'));
    expect((await call(f)).text).toBe('partial');
  });

  it('leaves an empty answer alone unless it was cut off in the newer form', async () => {
    const newer = vi.fn().mockResolvedValueOnce(refusal('max_tokens')).mockResolvedValue(ok('', 'stop'));
    expect((await call(newer)).text).toBe('');
    _resetAzureNewerFormMemoForTests();
    expect((await call(vi.fn().mockResolvedValue(ok('', 'length')))).text).toBe('');
  });

  it('reads the "does not support" wording', async () => {
    const f = vi.fn()
      .mockResolvedValueOnce(reply(400, { error: { message: "'temperature' does not support 0.7 with this model." } }))
      .mockResolvedValue(ok());
    await call(f);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('does not resend on another status that names the parameter', async () => {
    const f = vi.fn().mockResolvedValue(reply(500, { error: { code: 'unsupported_parameter', param: 'max_tokens' } }));
    await expect(call(f)).rejects.toThrow('500');
    expect(f).toHaveBeenCalledOnce();
  });
});
