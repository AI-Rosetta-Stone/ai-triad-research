// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1035 (RefactorerComplex): characterization of the admin error list's query string (api.listErrors) before it
// is refactored: which options become parameters, in which order, how they are encoded, and when no `?` is sent.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';

async function urlFor(opts?: Parameters<typeof api.listErrors>[0]): Promise<string> {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ errors: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  await api.listErrors(opts);
  const calls = fetchMock.mock.calls.map(c => String(c[0])).filter(u => u.includes('/api/admin/errors'));
  expect(calls).toHaveLength(1);
  return calls[0];
}

afterEach(() => vi.unstubAllGlobals());

describe('web-bridge listErrors query string (t/1035)', () => {
  it('no options: no query string', async () => {
    expect(await urlFor()).toMatch(/\/api\/admin\/errors$/);
    expect(await urlFor({})).toMatch(/\/api\/admin\/errors$/);
  });

  it('empty, zero and undefined options are omitted', async () => {
    expect(await urlFor({ since: '', until: '', userId: '', errorName: '', limit: 0, offset: 0 })).toMatch(/\/api\/admin\/errors$/);
  });

  it('every option becomes a parameter, in a fixed order, URL-encoded', async () => {
    const u = await urlFor({ since: '2026-12-01T00:00:00Z', until: 'b c', userId: 'u/1', errorName: 'Type&Error', limit: 25, offset: 50 });
    expect(u).toMatch(/\/api\/admin\/errors\?since=2026-12-01T00%3A00%3A00Z&until=b\+c&userId=u%2F1&errorName=Type%26Error&limit=25&offset=50$/);
  });

  it('a single option gives a single parameter', async () => {
    expect(await urlFor({ offset: 5 })).toMatch(/\/api\/admin\/errors\?offset=5$/);
    expect(await urlFor({ limit: 1 })).toMatch(/\/api\/admin\/errors\?limit=1$/);
    expect(await urlFor({ errorName: 'E' })).toMatch(/\/api\/admin\/errors\?errorName=E$/);
    expect(await urlFor({ userId: 'u' })).toMatch(/\/api\/admin\/errors\?userId=u$/);
    expect(await urlFor({ until: 'x' })).toMatch(/\/api\/admin\/errors\?until=x$/);
    expect(await urlFor({ since: 's' })).toMatch(/\/api\/admin\/errors\?since=s$/);
  });
});
