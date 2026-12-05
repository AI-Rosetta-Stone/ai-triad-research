// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1181: a signed-in reader's data-update check still posts to /api/data/check-updates (the anonymous side is
// webBridgeCheckUpdatesAnon.test.ts).

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

import { api } from './web-bridge';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('checkDataUpdates for a signed-in reader (t/1181)', () => {
  it('posts to /api/data/check-updates and returns its answer', async () => {
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetchMock = vi.fn(async (url: unknown) => String(url).includes('/api/auth/me') ? json({ anonymous: false }) : json({ available: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.checkDataUpdates()).resolves.toEqual({ available: true });
    expect(fetchMock.mock.calls.map((c) => String(c[0])).some((u) => u.includes('/api/data/check-updates'))).toBe(true);
  });
});
