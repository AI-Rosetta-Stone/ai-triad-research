// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/972 (Quality, #5792): an anonymous visitor's generateText and generateTextWithSearch go through the shared pacer,
// and a generate response's X-AI-Rpm-* headers reach it. (The signed-in side is webBridgeAiPacingSignedIn.test.ts: the
// bridge caches the auth state per module, so each state needs its own file.)

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';
import { aiPacer } from './aiPacer';

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...headers } });

function stubFetch(anonymous: boolean) {
  const fetchMock = vi.fn(async (url: unknown) => String(url).includes('/api/auth/me')
    ? json({ anonymous })
    : json({ text: 'ok' }, { 'X-AI-Rpm-Limit': '30', 'X-AI-Rpm-Replicas': '2' }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => aiPacer.reset());
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('web-bridge generate calls for an anonymous visitor (t/972)', () => {
  it('generateText runs through the pacer', async () => {
    stubFetch(true);
    const run = vi.spyOn(aiPacer, 'run');
    await api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('generateTextWithSearch runs through the pacer', async () => {
    stubFetch(true);
    const run = vi.spyOn(aiPacer, 'run');
    await api.generateTextWithSearch('hello', 'gemini-3.5-flash-lite');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('the generate response headers teach the pacer its share (30 / 2 replicas = 15, so 12 a minute)', async () => {
    stubFetch(true);
    expect(aiPacer.allowedPerWindow).toBe(10);
    await api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8);
    expect(aiPacer.allowedPerWindow).toBe(12);
  });
});
