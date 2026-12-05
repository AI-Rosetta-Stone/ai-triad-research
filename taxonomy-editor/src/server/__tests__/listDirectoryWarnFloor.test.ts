// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3300 — listDirectory WARN floor: each of the 3 swallow sites in
// GitHubAPIBackend.listDirectory emits log.server.warn (stdout → Log_s) so
// false-empties are diagnosable in production logs.
//
// TL t/3300#2 non-negotiable: test MUST assert log.server.warn (the real
// stdout sink), NOT getGlobalRecorder().record() (ring buffer / t/3110 trap).
//
// Swallow sites covered:
//   (1) Circuit breaker tripped → WARN cause='circuit-breaker-open'
//   (2) No GitHub credentials → WARN cause='no-credentials'
//   (3) GitHub API non-ok response → WARN cause='api-non-ok'
//   (4) Happy path → no WARN for any of the three causes

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks (hoisted before imports) ──

const { serverWarn, mockIsTripped, mockRequest, mockGetCredentials, mockComplete } = vi.hoisted(() => ({
  mockComplete: vi.fn(),
  serverWarn: vi.fn(),
  mockIsTripped: vi.fn().mockReturnValue(false),
  mockRequest: vi.fn(),
  mockGetCredentials: vi.fn(),
}));

vi.mock('../logger.js', () => ({
  log: {
    api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: serverWarn, error: vi.fn(), debug: vi.fn() },
  },
  getRequestId: () => 'req-test',
  LOG_MAX_LINE_BYTES: 65536,
  writeFramedNdjson: vi.fn(),
}));

vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: vi.fn().mockReturnValue(null),
}));

vi.mock('fs/promises', () => ({
  default: {
    realpath: vi.fn(async (p: string) => p), // t/432: confineToDir resolves real paths
    mkdir: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    writeFile: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    unlink: vi.fn().mockResolvedValue(undefined),
    rm: vi.fn().mockResolvedValue(undefined),
    readdir: vi.fn().mockResolvedValue([]),
    stat: vi.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
  },
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const src = (actual.default ?? actual) as Record<string, unknown>;
  const patched = {
    ...src,
    promises: { ...(src.promises as object), rename: vi.fn().mockResolvedValue(undefined) },
  };
  return { ...patched, default: patched };
});

vi.mock('../security/githubAppAuth.js', () => ({
  getCredentials: mockGetCredentials,
  getRepoSlug: vi.fn().mockReturnValue('testowner/testrepo'),
  getTokenExpiryMs: vi.fn().mockReturnValue(0),
}));

vi.mock('../storage/githubRestClient.js', () => ({
  GitHubRestClient: class {
    isTripped = mockIsTripped;
    request = mockRequest;
  },
  normalizeErrorForEvent: vi.fn(),
  CONTENTS_API_DIR_CAP: 1000, // t/1220: the real value; the listing path compares against it
  completeCappedListing: mockComplete,
}));

import { GitHubAPIBackend } from '../storage/githubAPIBackend.js';

// ── Helpers ──

const TEST_CREDS = { repo: 'testowner/testrepo', token: 'test-tok', mode: 'pat' as const };

function makeBackend(): GitHubAPIBackend {
  return new GitHubAPIBackend({ cacheDir: '/fake/cache' });
}

function warnCauses(): string[] {
  return serverWarn.mock.calls
    .map(([ctx]: [{ cause?: string }]) => ctx?.cause)
    .filter(Boolean) as string[];
}

// ── Tests ──

describe('listDirectory WARN floor (t/3300)', () => {
  beforeEach(() => {
    serverWarn.mockClear();
    mockIsTripped.mockReturnValue(false);
    mockRequest.mockReset();
    mockGetCredentials.mockReset();
    mockComplete.mockReset();
  });

  it('(1) emits log.server.warn with cause=circuit-breaker-open when breaker is tripped', async () => {
    mockIsTripped.mockReturnValue(true);
    const backend = makeBackend();

    const result = await backend.listDirectory('taxonomy');

    expect(result).toEqual([]);
    expect(warnCauses()).toContain('circuit-breaker-open');
    const call = serverWarn.mock.calls.find(([ctx]: [{ cause?: string }]) => ctx?.cause === 'circuit-breaker-open');
    expect(call).toBeDefined();
    expect(call?.[1]).toMatch(/false-empty/);
  });

  it('(2) emits log.server.warn with cause=no-credentials when credentials unavailable', async () => {
    mockIsTripped.mockReturnValue(false);
    mockGetCredentials.mockResolvedValue(null);
    const backend = makeBackend();

    const result = await backend.listDirectory('taxonomy');

    expect(result).toEqual([]);
    expect(warnCauses()).toContain('no-credentials');
    const call = serverWarn.mock.calls.find(([ctx]: [{ cause?: string }]) => ctx?.cause === 'no-credentials');
    expect(call).toBeDefined();
    expect(call?.[1]).toMatch(/false-empty/);
  });

  it('(3) emits log.server.warn with cause=api-non-ok on GitHub API non-ok response', async () => {
    mockIsTripped.mockReturnValue(false);
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: false, status: 503, error: 'Service Unavailable' });
    const backend = makeBackend();

    const result = await backend.listDirectory('taxonomy');

    expect(result).toEqual([]);
    expect(warnCauses()).toContain('api-non-ok');
    const call = serverWarn.mock.calls.find(([ctx]: [{ cause?: string }]) => ctx?.cause === 'api-non-ok');
    expect(call).toBeDefined();
    expect(call?.[0]?.status).toBe(503);
    expect(call?.[1]).toMatch(/false-empty/);
  });

  it('(4) happy path — no WARN when listing returns entries', async () => {
    mockIsTripped.mockReturnValue(false);
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: true, data: [{ name: 'file1.json' }, { name: 'file2.json' }] });
    const backend = makeBackend();

    const result = await backend.listDirectory('taxonomy');

    expect(result).toContain('file1.json');
    expect(warnCauses().filter(c =>
      c === 'circuit-breaker-open' || c === 'no-credentials' || c === 'api-non-ok',
    )).toHaveLength(0);
  });

  // t/1220: the Contents API cuts a directory at 1000 entries without saying so.
  const entries = (n: number) => Array.from({ length: n }, (_v, i) => ({ name: `f${i}.json` }));

  it('(5) 999 entries are taken as the whole listing: no Trees re-list', async () => {
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: true, data: entries(999) });
    const backend = makeBackend();
    const res = await backend.listDirectoryDetailed('summaries');
    expect(res.degraded).toBeNull();
    expect(res.names).toHaveLength(999);
    expect(mockComplete).not.toHaveBeenCalled();
  });

  it('(6) 1000 entries trigger the Trees re-list; a complete answer is not degraded', async () => {
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: true, data: entries(1000) });
    mockComplete.mockImplementation(async (_client: unknown, _creds: unknown, _ref: string, _path: string, seen: Set<string>) => {
      seen.add('f1000.json');
      return null;
    });
    const backend = makeBackend();
    const res = await backend.listDirectoryDetailed('summaries');
    expect(mockComplete).toHaveBeenCalledTimes(1);
    expect(mockComplete.mock.calls[0][3]).toBe('summaries');
    expect(res.degraded).toBeNull();
    expect(res.names).toHaveLength(1001);
  });

  it('(7) 1000 entries whose Trees re-list cannot be shown complete are reported degraded', async () => {
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: true, data: entries(1000) });
    mockComplete.mockResolvedValue('listing-truncated');
    const backend = makeBackend();
    const res = await backend.listDirectoryDetailed('summaries');
    expect(res.degraded).toBe('listing-truncated');
  });

  it('(8) an OK answer that is not an array is a genuine empty answer, not degraded (the resp.ok half of the 404 check)', async () => {
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: true, status: 200, data: { message: 'a file, not a directory' } });
    const backend = makeBackend();
    const res = await backend.listDirectoryDetailed('summaries');
    expect(res.degraded).toBeNull();
    expect(res.names).toEqual([]);
  });

  it('(9) a 404 is a genuine empty answer, and any other non-OK status is degraded', async () => {
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
    mockRequest.mockResolvedValue({ ok: false, status: 404 });
    expect((await makeBackend().listDirectoryDetailed('nope')).degraded).toBeNull();
    mockRequest.mockResolvedValue({ ok: false, status: 500 });
    expect((await makeBackend().listDirectoryDetailed('nope')).degraded).toBe('api-unavailable');
  });
});
