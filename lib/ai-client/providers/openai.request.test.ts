// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3872: the request built for GPT-6 Luna and GPT-6.1 Terra, against OpenAI's published Responses API parameters:
// https://developers.openai.com/api/reference/resources/responses/methods/create
// https://developers.openai.com/api/docs/guides/reasoning
// Neither model has been called live yet, so this holds only what the documentation says.

import path from 'path';
import { fileURLToPath } from 'url';
import { describe, it, expect } from 'vitest';
import { createAIClient } from '../client.js';
import { loadModelRegistry } from '../registry.js';
import type { FetchFn, GenerateOptions } from '../types.js';

const registry = loadModelRegistry(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'));
const reply = { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] }] };

async function sent(model: string, opts: GenerateOptions = {}): Promise<{ url: string; body: Record<string, unknown>; text: string }> {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetch: FetchFn = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) });
    return new Response(JSON.stringify(reply), { status: 200 });
  };
  const { text } = await createAIClient({ fetch, resolveApiKey: () => 'k' }, registry).generateText('Reply in JSON.', model, opts);
  return { ...calls[0], text };
}

describe.each([
  ['openai-gpt-6-luna', 'gpt-6-luna'],
  ['openai-gpt-6.1-terra', 'gpt-6.1-terra'],
])('the request built for %s', (model, apiModelId) => {
  it('goes to the Responses API with documented parameters only: no temperature, no top_p', async () => {
    const { url, body, text } = await sent(model, { temperature: 0.2, jsonMode: true, systemMessage: 'Be brief.' });
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(body).toEqual({ model: apiModelId, input: 'Reply in JSON.', instructions: 'Be brief.', max_output_tokens: 16384 });
    expect(text).toBe('{"ok":true}'); // the reply is read past the reasoning item
  });

  it('leaves room for reasoning under a small cap, and stays within the model\'s output limit', async () => {
    expect((await sent(model, { maxTokens: 80 })).body.max_output_tokens).toBe(16384);
    expect((await sent(model, { maxTokens: 30000 })).body.max_output_tokens).toBe(30000);
    expect(16384).toBeLessThanOrEqual(registry.modelCapabilities![model]!.maxOutputTokens!);
  });
});

describe('a saved retired id (t/3872)', () => {
  it('sends the replacement\'s wire name', async () => {
    expect((await sent('openai-gpt-4.1-mini')).body.model).toBe('gpt-6-luna');
    expect((await sent('openai-gpt-4.1')).body.model).toBe('gpt-6.1-terra');
  });
});
