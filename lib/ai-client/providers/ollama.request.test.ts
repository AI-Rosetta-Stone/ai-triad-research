// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3431: what is sent to /v1/chat/completions, the path for a server without /api/chat, and what a refusal or a
// thinking-only answer does there. The /api/chat path is in ollamaChat.test.ts.

import { describe, it, expect, beforeEach } from 'vitest';
import { ActionableError } from '../../debate/errors.js';
import type { FetchFn, GenerateOptions } from '../types.js';
import { generateViaOllama, resetOllamaThinkingMemo } from './ollama.js';

interface Reply { status?: number; body: unknown }
const answer: Reply = { body: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } };
const cannotThink: Reply = { status: 400, body: { error: { message: '"qwen2.5-coder" does not support thinking' } } };

let sent: Record<string, unknown>[] = [];
const server = (...replies: Reply[]): FetchFn => (async (url: string, init: { body: string }) => {
  if (!url.endsWith('/v1/chat/completions')) return new Response('404 page not found', { status: 404 });
  sent.push(JSON.parse(init.body) as Record<string, unknown>);
  const r = replies[Math.min(sent.length, replies.length) - 1];
  return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
}) as unknown as FetchFn;

const call = (fetchFn: FetchFn, opts: GenerateOptions = {}, model = 'qwen2.5-coder') =>
  generateViaOllama(fetchFn, 'q', model, '', { baseUrl: 'http://box:11434', timeoutMs: 1000, ...opts });

beforeEach(() => { sent = []; resetOllamaThinkingMemo(); });

describe('Ollama request body (t/3431)', () => {
  const schema = { type: 'object', properties: { a: { type: 'string' } } };

  it('sends a schema as response_format json_schema, never as `format`', async () => {
    await call(server(answer), { responseSchema: schema, jsonMode: true });
    expect(sent[0].response_format).toEqual({ type: 'json_schema', json_schema: { name: 'response', schema } });
    expect(sent[0]).not.toHaveProperty('format');
    expect(sent[0].reasoning_effort).toBe('none');
  });

  it('sends JSON mode as json_object, and neither when neither is asked', async () => {
    await call(server(answer), { jsonMode: true });
    await call(server(answer));
    expect(sent[0].response_format).toEqual({ type: 'json_object' });
    expect(sent[1]).not.toHaveProperty('response_format');
    expect(sent[1]).not.toHaveProperty('format');
    expect(sent.map((b) => b.reasoning_effort)).toEqual(['none', 'low']);
  });
});

describe('a model that cannot think (t/3431)', () => {
  it('is sent once more without reasoning_effort, and is remembered for that server and model only', async () => {
    const r = await call(server(cannotThink, answer), { jsonMode: true });
    expect(r.text).toBe('ok');
    expect(sent.map((b) => b.reasoning_effort)).toEqual(['none', undefined]);
    expect(sent[1].response_format).toEqual({ type: 'json_object' });

    await call(server(answer));
    await call(server(answer), {}, 'gemma4');
    await call(server(answer), { baseUrl: 'http://other:11434' });
    expect(sent.slice(2).map((b) => b.reasoning_effort)).toEqual([undefined, 'low', 'low']);
  });

  it('retries once only', async () => {
    await expect(call(server(cannotThink))).rejects.toThrow(ActionableError);
    expect(sent).toHaveLength(2);
  });

  it('does not retry another 400', async () => {
    await expect(call(server({ status: 400, body: { error: { message: 'invalid schema' } } }))).rejects.toThrow(/invalid schema/);
    expect(sent).toHaveLength(1);
  });
});

describe('an answer that is all reasoning (t/3431)', () => {
  const reply = (content: string, finish: string, reasoning?: string): Reply =>
    ({ body: { choices: [{ message: { content, reasoning }, finish_reason: finish }], usage: { completion_tokens: 8192 } } });

  it('says the budget went on thinking', async () => {
    await expect(call(server(reply('', 'length', 'Let me think'))))
      .rejects.toMatchObject({ problem: expect.stringContaining('exhausted its token budget on reasoning') });
  });

  it('returns a cut-off answer that has text, or an empty one without reasoning, as before', async () => {
    expect((await call(server(reply('half', 'length', 'thought')))).text).toBe('half');
    expect((await call(server(reply('', 'length')))).text).toBe('');
  });
});

describe('a prompt longer than the server window (t/3432)', () => {
  it('says so, and names the server setting, not "is Ollama running"', async () => {
    const reply: Reply = { status: 400, body: { error: { message: 'the prompt is longer than the context length currently available to the model' } } };
    const error = await call(server(reply)).then(() => null, (e: ActionableError) => e);
    expect(error?.problem).toContain('too long for the context window this Ollama server is using');
    expect(error?.nextSteps.join(' ')).toContain('OLLAMA_CONTEXT_LENGTH');
    expect(error?.nextSteps.join(' ')).not.toContain('running');
    expect(sent).toHaveLength(1);
  });
});
