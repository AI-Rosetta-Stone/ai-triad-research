// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1240: a repo tree GitHub cut at 100,000 entries (Trees API truncated:true) lists only part of the repo, so
// every listing from the in-memory tree must report degraded 'listing-truncated'. Drives the real getTree,
// fetchRepoTree and listDirectoryDetailed with a mocked REST client.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockIsTripped, mockRequest, mockGetCredentials } = vi.hoisted(() => ({
  mockIsTripped: vi.fn().mockReturnValue(false),
  mockRequest: vi.fn(),
  mockGetCredentials: vi.fn(),
}));

vi.mock('../logger.js', () => ({
  log: {
    api: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    server: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    github: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    cache: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    storage: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
  getRequestId: () => 'req-test',
  LOG_MAX_LINE_BYTES: 65536,
  writeFramedNdjson: vi.fn(),
}));

vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: vi.fn().mockReturnValue(null),
}));

vi.mock('../security/githubAppAuth.js', () => ({
  getCredentials: mockGetCredentials,
  getRepoSlug: vi.fn().mockReturnValue('testowner/testrepo'),
  getTokenExpiryMs: vi.fn().mockReturnValue(0),
}));

vi.mock('../storage/githubRestClient.js', async () => {
  const actual = await vi.importActual<typeof import('../storage/githubRestClient.js')>('../storage/githubRestClient.js');
  return {
    GitHubRestClient: class {
      isTripped = mockIsTripped;
      request = mockRequest;
    },
    normalizeErrorForEvent: vi.fn(),
    CONTENTS_API_DIR_CAP: 1000,
    completeCappedListing: vi.fn(),
    noteTruncatedTree: actual.noteTruncatedTree, // the real helper under test
  };
});

import { GitHubAPIBackend } from '../storage/githubAPIBackend.js';

const TEST_CREDS = { repo: 'testowner/testrepo', token: 'test-tok', mode: 'pat' as const };

function respondWithTree(truncated: boolean) {
  mockRequest.mockImplementation(async (_creds: unknown, _method: string, path: string) => {
    if (path.includes('/git/commits/')) return { ok: true, status: 200, data: { tree: { sha: 'tree-sha' } } };
    if (path.includes('/git/trees/')) {
      return {
        ok: true, status: 200,
        data: {
          truncated,
          tree: [
            { path: 'summaries/a.json', mode: '100644', type: 'blob', sha: 'b1', size: 1 },
            { path: 'summaries/b.json', mode: '100644', type: 'blob', sha: 'b2', size: 1 },
            { path: 'other/c.json', mode: '100644', type: 'blob', sha: 'b3', size: 1 },
          ],
        },
      };
    }
    return { ok: false, status: 404, data: null };
  });
}

type Loadable = { fetchRepoTree(commitSha: string): Promise<boolean> };

async function loadedBackend(truncated: boolean): Promise<GitHubAPIBackend> {
  respondWithTree(truncated);
  const backend = new GitHubAPIBackend({ cacheDir: '/fake/cache' });
  expect(await (backend as unknown as Loadable).fetchRepoTree('c'.repeat(40))).toBe(true);
  return backend;
}

describe('a GitHub-truncated repo tree is reported degraded (t/1240)', () => {
  beforeEach(() => {
    mockIsTripped.mockReturnValue(false);
    mockRequest.mockReset();
    mockGetCredentials.mockReset();
    mockGetCredentials.mockResolvedValue(TEST_CREDS);
  });

  it('truncated:true -> every listing from the tree is degraded as listing-truncated, partial names still returned', async () => {
    const backend = await loadedBackend(true);
    const summaries = await backend.listDirectoryDetailed('summaries');
    expect(summaries.degraded).toBe('listing-truncated');
    expect([...summaries.names].sort()).toEqual(['a.json', 'b.json']);
    expect((await backend.listDirectoryDetailed('other')).degraded).toBe('listing-truncated');
  });

  it('truncated:false -> not degraded', async () => {
    const backend = await loadedBackend(false);
    const res = await backend.listDirectoryDetailed('summaries');
    expect(res.degraded).toBeNull();
    expect([...res.names].sort()).toEqual(['a.json', 'b.json']);
  });

  it('listDirectory (names only) is the same for a truncated tree', async () => {
    const backend = await loadedBackend(true);
    expect([...(await backend.listDirectory('summaries'))].sort()).toEqual(['a.json', 'b.json']);
  });

  it('a later complete load clears the flag', async () => {
    const backend = await loadedBackend(true);
    expect((await backend.listDirectoryDetailed('summaries')).degraded).toBe('listing-truncated');
    respondWithTree(false);
    expect(await (backend as unknown as Loadable).fetchRepoTree('d'.repeat(40))).toBe(true);
    expect((await backend.listDirectoryDetailed('summaries')).degraded).toBeNull();
  });
  it('a manifest-seeded tree (tree fetch failed on a cache hit) is degraded, and a later complete load clears it (t/1277)', async () => {
    const backend = new GitHubAPIBackend({ cacheDir: '/fake/cache' });
    mockRequest.mockResolvedValue({ ok: false, status: 502, data: null });
    (backend as unknown as { manifest: unknown }).manifest = {
      lastCommitSha: 'e'.repeat(40),
      files: { 'summaries/a.json': { sha: 'b1' } },
    };
    const source = await (backend as unknown as { loadTreeOnCacheHit(s: string): Promise<string> }).loadTreeOnCacheHit('e'.repeat(40));
    expect(source).toBe('manifest');
    const res = await backend.listDirectoryDetailed('summaries');
    expect(res.degraded).toBe('listing-truncated');
    expect([...res.names]).toEqual(['a.json']);
    respondWithTree(false);
    expect(await (backend as unknown as Loadable).fetchRepoTree('d'.repeat(40))).toBe(true);
    expect((await backend.listDirectoryDetailed('summaries')).degraded).toBeNull();
  });
  it('the poll tick retries the full tree load for a manifest-seeded tree even though the head has not moved (t/1277)', async () => {
    const backend = new GitHubAPIBackend({ cacheDir: '/fake/cache' });
    const b = backend as unknown as { manifest: unknown; loadTreeOnCacheHit(s: string): Promise<string>; retryPartialTree(): Promise<void> };
    const sha = 'e'.repeat(40);
    b.manifest = { lastCommitSha: sha, files: { 'summaries/a.json': { sha: 'b1' } } };
    mockRequest.mockResolvedValue({ ok: false, status: 502, data: null });
    expect(await b.loadTreeOnCacheHit(sha)).toBe('manifest');
    await b.retryPartialTree(); // GitHub still failing: stays seeded and degraded
    expect((await backend.listDirectoryDetailed('summaries')).degraded).toBe('listing-truncated');
    respondWithTree(false);
    await b.retryPartialTree(); // GitHub back: the full tree replaces the seeded one
    const res = await backend.listDirectoryDetailed('summaries');
    expect(res.degraded).toBeNull();
    expect([...res.names].sort()).toEqual(['a.json', 'b.json']);
    mockRequest.mockClear();
    await b.retryPartialTree(); // complete tree: no further load
    expect(mockRequest).not.toHaveBeenCalled();
  });
  it('a GitHub-cut tree is not refetched by the retry (a reload cannot complete it) (t/1240)', async () => {
    const backend = await loadedBackend(true);
    const b = backend as unknown as { manifest: unknown; retryPartialTree(): Promise<void> };
    b.manifest = { lastCommitSha: 'f'.repeat(40), files: {} };
    mockRequest.mockClear();
    await b.retryPartialTree();
    expect(mockRequest).not.toHaveBeenCalled();
    expect((await backend.listDirectoryDetailed('summaries')).degraded).toBe('listing-truncated');
  });

  it('a throw from the retry load is contained (it must not skip the ordinary poll) (t/1240)', async () => {
    const backend = new GitHubAPIBackend({ cacheDir: '/fake/cache' });
    const b = backend as unknown as { manifest: unknown; loadTreeOnCacheHit(s: string): Promise<string>; retryPartialTree(): Promise<void> };
    const sha = 'e'.repeat(40);
    b.manifest = { lastCommitSha: sha, files: { 'summaries/a.json': { sha: 'b1' } } };
    mockRequest.mockResolvedValue({ ok: false, status: 502, data: null });
    await b.loadTreeOnCacheHit(sha);
    mockRequest.mockRejectedValue(new Error('boom'));
    await expect(b.retryPartialTree()).resolves.toBeUndefined();
  });
  it('pollTick still runs the ordinary poll when the partial-tree retry throws (t/1240)', async () => {
    const backend = new GitHubAPIBackend({ cacheDir: '/fake/cache' });
    const b = backend as unknown as { manifest: unknown; loadTreeOnCacheHit(s: string): Promise<string>; pollTick(): Promise<void>; pollDirect(): Promise<void> };
    const sha = 'e'.repeat(40);
    b.manifest = { lastCommitSha: sha, files: { 'summaries/a.json': { sha: 'b1' } } };
    mockRequest.mockResolvedValue({ ok: false, status: 502, data: null });
    await b.loadTreeOnCacheHit(sha);
    mockRequest.mockRejectedValue(new Error('boom'));
    const poll = vi.spyOn(b, 'pollDirect').mockResolvedValue(undefined);
    await b.pollTick();
    expect(poll).toHaveBeenCalledTimes(1);
  });
  it('seeding from the manifest clears an earlier truncated flag, so the retry then runs (t/1277)', async () => {
    const backend = await loadedBackend(true); // lastTreeTruncated is now true
    const b = backend as unknown as { manifest: unknown; repoTree: Map<string, unknown>; loadTreeOnCacheHit(s: string): Promise<string>; retryPartialTree(): Promise<void> };
    const sha = 'a'.repeat(40);
    b.manifest = { lastCommitSha: sha, files: { 'summaries/a.json': { sha: 'b1' } } };
    b.repoTree.clear(); // as fullCacheInvalidation does
    mockRequest.mockResolvedValue({ ok: false, status: 502, data: null });
    expect(await b.loadTreeOnCacheHit(sha)).toBe('manifest');
    mockRequest.mockClear();
    await b.retryPartialTree();
    expect(mockRequest).toHaveBeenCalled(); // a stale cut flag would have gated the retry off
  });
});
