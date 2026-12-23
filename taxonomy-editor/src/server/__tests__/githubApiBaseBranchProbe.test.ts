// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2940: with a base branch that is not the repository's default branch, three requests still answered for the default one (the coherency probe, the Contents-API
 * existence check) or wrote elsewhere (writeBinaryFile with a forced ref).
 */

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { isUndiciMajorAlignedWithRuntime } from '../storage/undiciInvariant.js';

vi.mock('../security/githubAppAuth', () => ({
  getCredentials: vi.fn().mockResolvedValue({ repo: 'testowner/data', token: 't', mode: 'app' }),
  getRepoSlug: vi.fn().mockReturnValue('testowner/data'),
  getDefaultBranch: vi.fn().mockReturnValue('main'),
  invalidateCredentials: vi.fn(),
}));

const FILE = 'taxonomy/Origin/edges.json';

type Internals = {
  manifest: { version: number; generation: number; lastCommitSha: string; lastUpdated: string; files: Record<string, unknown> } | null;
  getCredsCached: () => Promise<{ repo: string; token: string; mode: 'app' } | null>;
  toRepoPath: (p: string) => string;
  coherencyViolations: number;
  runCoherencyProbe: (repoPath: string) => Promise<void>;
  fileExistsViaContentsApi: (repoPath: string, ref: string) => Promise<boolean>;
  writeBinaryFile: (filePath: string, content: Buffer, opts?: { ref?: string }) => Promise<void>;
};

let urls: string[];
let methods: string[];
let tmp: string;
const originalFetch = globalThis.fetch;

/** The `staging` branch holds blob SHA-STAGING; the default branch holds another one. */
function recordingFetch(input: unknown, init?: { method?: string }): Promise<Response> {
  const url = String(input);
  urls.push(url);
  methods.push(init?.method ?? 'GET');
  const sha = url.includes('ref=staging') ? 'SHA-STAGING' : 'SHA-DEFAULT';
  return Promise.resolve(new Response(JSON.stringify({ type: 'file', sha }), { status: 200, headers: { 'content-type': 'application/json' } }));
}

beforeAll(async () => { await import('../storage/githubAPIBackend'); }, 60_000);

beforeEach(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'gh-base-probe-')));
  urls = [];
  methods = [];
  globalThis.fetch = recordingFetch as unknown as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.unstubAllEnvs();
  await fsp.rm(tmp, { recursive: true, force: true });
});

async function makeBackend(baseBranch: string): Promise<Internals> {
  vi.stubEnv('GITHUB_BRANCH', baseBranch);
  const { GitHubAPIBackend } = await import('../storage/githubAPIBackend');
  const b = new GitHubAPIBackend({ cacheDir: path.join(tmp, 'cache'), pollIntervalMs: 999_999_999, coherencyProbeRate: 0 }) as unknown as Internals;
  b.getCredsCached = async () => ({ repo: 'testowner/data', token: 't', mode: 'app' });
  b.toRepoPath = () => FILE;
  const entry = { sha: baseBranch === 'main' ? 'SHA-DEFAULT' : 'SHA-STAGING', etag: '"e"' };
  b.manifest = { version: 1, generation: 1, lastCommitSha: '1'.repeat(40), lastUpdated: new Date().toISOString(), files: { [FILE]: entry } };
  return b;
}

describe.skipIf(!isUndiciMajorAlignedWithRuntime())('a base branch that is not the default branch (t/2940)', () => {
  it('the coherency probe asks the base branch, and unchanged content keeps the cache', async () => {
    const b = await makeBackend('staging');
    await b.runCoherencyProbe(FILE);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('ref=staging');
    expect(b.coherencyViolations).toBe(0);
    expect(b.manifest?.files[FILE]).toBeDefined();
  });

  it("control, base branch 'main': the probe sends no ref", async () => {
    const b = await makeBackend('main');
    await b.runCoherencyProbe(FILE);
    expect(urls[0]).not.toContain('ref=');
    expect(b.coherencyViolations).toBe(0);
  });

  it('the Contents-API existence check asks the base branch', async () => {
    const b = await makeBackend('staging');
    await b.fileExistsViaContentsApi(FILE, 'staging');
    expect(urls[0]).toContain('ref=staging');
  });

  it("writeBinaryFile refuses a forced 'main' and sends nothing", async () => {
    const b = await makeBackend('staging');
    await expect(b.writeBinaryFile('/data/' + FILE, Buffer.from('x'), { ref: 'main' })).rejects.toThrow('does not match the configured base branch');
    expect(methods).not.toContain('PUT');
  });
});
