// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1906 part B: the hosted generateText sends opts.maxTokens to /api/ai/generate and hands back the response's stopReason and
// servedModel (the route side is TaxonomyServer's half of the same PR). Without them the synthesis budget, the one retry and the
// visible "cut short" failure never ran on the website.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';
import { aiPacer } from './aiPacer';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function stubFetch(generateBody: unknown) {
  const fetchMock = vi.fn(async (url: unknown) => String(url).includes('/api/auth/me')
    ? json({ anonymous: false })
    : json(generateBody));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function generateRequestBody(fetchMock: ReturnType<typeof stubFetch>): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/api/ai/generate'));
  expect(call).toBeDefined();
  return JSON.parse(String((call![1] as RequestInit).body));
}

beforeEach(() => aiPacer.reset());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('web-bridge generateText: maxTokens out, stopReason and servedModel back (t/1906)', () => {
  it('sends opts.maxTokens in the request body', async () => {
    const fetchMock = stubFetch({ text: 'ok' });
    await api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8, { maxTokens: 24_576 });
    expect(generateRequestBody(fetchMock).maxTokens).toBe(24_576);
  });

  it('omits maxTokens when the caller gave none (the server default applies)', async () => {
    const fetchMock = stubFetch({ text: 'ok' });
    await api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8);
    expect('maxTokens' in generateRequestBody(fetchMock)).toBe(false);
  });

  it('returns the response stopReason and servedModel', async () => {
    stubFetch({ text: 'cut', stopReason: 'max_tokens', servedModel: 'gemini-3.5-flash-lite' });
    const result = await api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8, { maxTokens: 100 });
    expect(result).toMatchObject({ text: 'cut', stopReason: 'max_tokens', servedModel: 'gemini-3.5-flash-lite' });
  });

  it('leaves stopReason undefined when the server sent none (never fabricated)', async () => {
    stubFetch({ text: 'ok' });
    const result = await api.generateText('hello', 'gemini-3.5-flash-lite');
    expect(result.stopReason).toBeUndefined();
  });
});
