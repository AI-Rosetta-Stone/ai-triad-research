// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2712: the REAL address and resilience layers, with only the network mocked. A prefixed page asks for /t/<id>/api/topic exactly once.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getTopicManifest, getTopicPageCopy } from './topicManifest';
import { resetResilience } from './resilience';
import { __resetPageTopicForTests } from '../lib/siteAddress';

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

beforeEach(() => {
  vi.stubEnv('VITE_TARGET', 'web');
  fetchMock.mockReset();
  resetResilience();
  __resetPageTopicForTests();
  window.history.replaceState({}, '', '/t/energy-policy/');
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    const id = url.split('/')[2];
    return new Response(JSON.stringify({ id, isDefault: false, tools: ['taxonomy'], manifest: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
});

afterEach(() => { vi.unstubAllEnvs(); });

describe('getTopicManifest through the real bridge-to-fetch path (t/2712)', () => {
  it('prefixes the topic address exactly once for the AI topic and another topic', async () => {
    await getTopicManifest('energy-policy');
    expect(fetchMock.mock.calls.map(c => String(c[0]))).toEqual(['/t/energy-policy/api/topic']);

    __resetPageTopicForTests();
    window.history.replaceState({}, '', '/t/orchard-trade/');
    await getTopicManifest('orchard-trade');
    expect(fetchMock.mock.calls.map(c => String(c[0]))).toEqual(['/t/energy-policy/api/topic', '/t/orchard-trade/api/topic']);
  });
});

describe('getTopicPageCopy (t/2930)', () => {
  const reply = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

  it('asks the prefixed page-copy address once and answers its slots', async () => {
    reply({ id: 'energy-policy', slots: { explainerExamples: { a: 'b' } } });
    expect(await getTopicPageCopy('energy-policy')).toEqual({ explainerExamples: { a: 'b' } });
    expect(fetchMock.mock.calls.map(c => String(c[0]))).toEqual(['/t/energy-policy/api/topic/page-copy']);
  });

  it('answers no slots, never throws, on a refusal or another topic answer', async () => {
    reply({}, 404);
    expect(await getTopicPageCopy('energy-policy')).toEqual({});
    resetResilience();
    reply({ id: 'orchard-trade', slots: { explainerExamples: {} } });
    expect(await getTopicPageCopy('energy-policy')).toEqual({});
  });
});

describe('getTopicPageCopy on a request that never answers (t/2930)', () => {
  it('answers no slots after 3 s, with one try', async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockImplementation((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }));
      let got: Record<string, unknown> | undefined;
      const pending = getTopicPageCopy('energy-policy').then(v => { got = v; });
      await vi.advanceTimersByTimeAsync(2_900);
      expect(got).toBeUndefined();
      await vi.advanceTimersByTimeAsync(200);
      await pending;
      expect(got).toEqual({});
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});
