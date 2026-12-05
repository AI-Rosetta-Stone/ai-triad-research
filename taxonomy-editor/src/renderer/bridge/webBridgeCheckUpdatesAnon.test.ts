// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1181: an anonymous visitor's data-update check makes no request (the server answers 403 to a non-admin). The signed-in
// side is webBridgeCheckUpdatesSignedIn.test.ts: the bridge caches the auth state per module, so each state needs its own file.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('checkDataUpdates for an anonymous visitor (t/1181)', () => {
  it('answers {available:false} without posting to /api/data/check-updates', async () => {
    const fetchMock = vi.fn(async (url: unknown) => String(url).includes('/api/auth/me')
      ? new Response(JSON.stringify({ anonymous: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.checkDataUpdates()).resolves.toEqual({ available: false });
    expect(fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.includes('check-updates'))).toBe(false);
  });
});
