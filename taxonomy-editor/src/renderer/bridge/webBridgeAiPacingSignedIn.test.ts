// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/972 (Quality, #5792): a signed-in session's generate calls are NOT paced (own key, own limit). The anonymous side is
// webBridgeAiPacing.test.ts; the bridge caches the auth state per module, so each state needs its own file.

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

describe('web-bridge generate calls for a signed-in session (t/972)', () => {
  it('generateText is not paced', async () => {
    stubFetch(false);
    const run = vi.spyOn(aiPacer, 'run');
    await api.generateText('hello', 'gemini-3.5-flash-lite', 30_000, 0.8);
    expect(run).not.toHaveBeenCalled();
  });

  it('generateTextWithSearch is not paced', async () => {
    stubFetch(false);
    const run = vi.spyOn(aiPacer, 'run');
    await api.generateTextWithSearch('hello', 'gemini-3.5-flash-lite');
    expect(run).not.toHaveBeenCalled();
  });
});
