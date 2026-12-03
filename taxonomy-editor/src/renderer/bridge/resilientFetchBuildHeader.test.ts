// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/678 (Quality survivor on #5813): resilientFetch is the one place every web-bridge request goes through, so the
// X-Client-Build header is pinned here, not only in clientBuild.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { resilientFetch } from './resilience';
import { CLIENT_BUILD_HEADER } from './clientBuild';

afterEach(() => { vi.unstubAllGlobals(); });

describe('resilientFetch sends the build id (t/678)', () => {
  it('adds X-Client-Build to a request that had no headers and keeps the caller headers on one that had', async () => {
    vi.stubGlobal('__BUILD_SHA__', 'abc1234567890def');
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const opts = { timeoutMs: 1000, maxRetries: 0, critical: true, category: 'read' as const };

    await resilientFetch('/api/zz-build-header-a', {}, opts);
    await resilientFetch('/api/zz-build-header-b', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, opts);

    const a = fetchMock.mock.calls[0][1] as RequestInit;
    const b = fetchMock.mock.calls[1][1] as RequestInit;
    expect((a.headers as Record<string, string>)[CLIENT_BUILD_HEADER]).toBe('abc123456789');
    expect(b.headers).toEqual({ 'Content-Type': 'application/json', [CLIENT_BUILD_HEADER]: 'abc123456789' });
    expect(b.method).toBe('POST');
  });
});
