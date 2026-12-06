// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1303 (Quality's survivors on #6023): the web bridge's route string for Home's live source count, and that the desktop
// bridge answers null (no such route there), which Home treats as 'show nothing, no WARN'.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const rf = vi.fn<(path: string, init: RequestInit, opts: Record<string, unknown>) => Promise<Response>>();
vi.mock('../resilience', async (orig) => {
  const real = await orig<typeof import('../resilience')>();
  return { ...real, resilientFetch: (...a: unknown[]) => rf(a[0] as string, a[1] as RequestInit, a[2] as Record<string, unknown>) };
});
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../instrumentBridge', () => ({ instrumentBridge: (raw: unknown) => raw }));
vi.mock('../../utils/keyShareCrypto', () => ({ encryptKeysForSharing: vi.fn(), decryptKeysFromSharing: vi.fn() }));
vi.mock('../../hooks/useQuotaWarning', () => ({ onQuotaMilestone: vi.fn() }));

const { api: webApi } = await import('../web-bridge');
const { api: electronApi } = await import('../electron-bridge');

describe('getCorpusSourceCount (t/1303)', () => {
  beforeEach(() => { rf.mockReset(); });

  it('the web bridge reads GET /api/corpus/source-count and returns the body', async () => {
    rf.mockResolvedValue(new Response(JSON.stringify({ count: 883 }), { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(await webApi.getCorpusSourceCount()).toEqual({ count: 883 });
    const call = rf.mock.calls.find(c => c[0] === '/api/corpus/source-count')!;
    expect(call).toBeDefined();
    expect(call[1].method ?? 'GET').toBe('GET');
  });

  it('the desktop bridge answers null: there is no such route there', async () => {
    expect(await electronApi.getCorpusSourceCount()).toBeNull();
  });
});
