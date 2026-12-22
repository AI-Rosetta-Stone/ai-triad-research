// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2783: App load and the bootstrap both call initClientConfig; two calls in flight make ONE GET /api/config/client.

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

describe('initClientConfig shares its in-flight fetch (t/2783)', () => {
  beforeEach(() => { vi.resetModules(); });

  it('two concurrent calls make one request, and a call after it finished makes none', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ topic: { id: 'x', isDefault: false, tools: [] } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { initClientConfig, getClientConfig } = await import('./clientConfig');
    await Promise.all([initClientConfig(), initClientConfig()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getClientConfig().topic?.tools).toEqual([]);
    await initClientConfig();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
