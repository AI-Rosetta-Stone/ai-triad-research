// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2402 (t/2400): getSourceCard reads GET /api/source-card/:docId through the shared get(); an unknown id is `{ available: false }`, and a failed
// read answers `{ available: false }` too (a Sources row without a card, never an error).

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { resilientFetch } = vi.hoisted(() => ({ resilientFetch: vi.fn() }));

vi.mock('../resilience', () => ({
  resilientFetch,
  categorizeEndpoint: () => 'read',
  registerConnectionPoolProvider: vi.fn(),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../instrumentBridge', () => ({ instrumentBridge: (raw: unknown) => raw }));

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300, status, headers: new Headers({ 'content-type': 'application/json', ...extraHeaders }),
    json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)), clone() { return jsonResponse(body, status, extraHeaders); },
  } as unknown as Response;
}

const CARD = { available: true, id: 'doc-1', title: 'A title', authors: ['A. Author'], date_published: '2025-03-01', url: 'https://example.org/p', source_type: 'paper', one_liner: 'One line.' };

describe('web-bridge getSourceCard (t/2402)', () => {
  beforeEach(() => { vi.resetModules(); resilientFetch.mockReset(); });

  it('GETs /api/source-card/:docId with the id encoded and returns the card', async () => {
    resilientFetch.mockResolvedValue(jsonResponse(CARD));
    const { api } = await import('../web-bridge');
    await expect(api.getSourceCard('doc 1/a')).resolves.toEqual(CARD);
    const [path, init] = resilientFetch.mock.calls[0];
    expect(path).toBe('/api/source-card?id=doc%201%2Fa'); // t/2836: an id with a slash goes as ?id=
    expect(init?.method ?? 'GET').toBe('GET');
  });

  it('passes `{ available: false }` through for an unknown id', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ available: false }));
    const { api } = await import('../web-bridge');
    await expect(api.getSourceCard('nope')).resolves.toEqual({ available: false });
  });

  it('answers `{ available: false }` when the read fails', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ error: 'boom' }, 500));
    const { api } = await import('../web-bridge');
    await expect(api.getSourceCard('doc-1')).resolves.toEqual({ available: false });
  });

  // t/2906: the source routes limit each caller; a 429 is not 'no card'.
  it('a 429 is thrown, with the Retry-After seconds, and is not turned into "no card"', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ error: 'rate_limited' }, 429, { 'retry-after': '17' }));
    const { api } = await import('../web-bridge');
    await expect(api.getSourceCard('doc-1')).rejects.toMatchObject({ httpStatus: 429, retryAfterS: 17 });
  });

  it('a 429 without a usable Retry-After is still thrown, with no retryAfterS', async () => {
    resilientFetch.mockResolvedValue(jsonResponse({ error: 'rate_limited' }, 429, { 'retry-after': 'soon' }));
    const { api } = await import('../web-bridge');
    const err = await api.getSourceCard('doc-1').catch((e: unknown) => e) as { httpStatus?: number; retryAfterS?: number };
    expect(err.httpStatus).toBe(429);
    expect(err.retryAfterS).toBeUndefined();
  });
});
