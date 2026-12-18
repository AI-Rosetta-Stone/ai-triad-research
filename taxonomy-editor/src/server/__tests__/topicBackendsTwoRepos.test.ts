// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/**
 * t/2173 PR7 (criteria 3 and 5): two topics with two fake repositories, each served by its own real GitHubAPIBackend from the registry;
 * and a one-topic site built WITHOUT the new seams, which must behave as before (process-wide credentials, GITHUB_BRANCH).
 * Gated like githubApi.test.ts on the undici skew (t/3444): CI runs it.
 */

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import path from 'path';
import os from 'os';
import { isUndiciMajorAlignedWithRuntime } from '../storage/undiciInvariant.js';
import { createTopicRegistry } from '../topicRegistry.js';

const UNDICI_ALIGNED = isUndiciMajorAlignedWithRuntime();

vi.mock('fs/promises', () => ({
  default: {
    realpath: vi.fn(async (p: string) => p),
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
  const patched = { ...src, promises: { ...(src.promises as object), rename: vi.fn().mockResolvedValue(undefined) } };
  return { ...patched, default: patched };
});
vi.mock('../security/githubAppAuth', () => ({
  getCredentials: vi.fn().mockResolvedValue({ repo: 'process/wide', token: 'process-wide-token', mode: 'pat' as const }),
  getRepoSlug: vi.fn().mockReturnValue('process/wide'),
  getTokenExpiryMs: vi.fn().mockReturnValue(0),
  TOPIC_CREDENTIALS_MISSING_CODE: 'topic_credentials_missing',
  getCredentialsFor: vi.fn(),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: vi.fn().mockReturnValue(null), FlightRecorder: vi.fn() }));

beforeAll(async () => { await import('../storage/githubAPIBackend'); }, 60_000);

const calls: Array<{ url: string; auth: string | null; method: string; body: unknown }> = [];
const originalFetch = globalThis.fetch;
beforeEach(() => {
  calls.length = 0;
  vi.stubEnv('AI_TRIAD_DATA_ROOT', '/var/cache/taxonomy-test');
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    calls.push({ url, auth: headers.get('authorization'), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined });
    const path = url.replace('https://api.github.com', '');
    const rl = { 'x-ratelimit-remaining': '4999', 'x-ratelimit-limit': '5000', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3600) };
    const sha = 'abc123def456789000000000000000000000dead';
    if (/\/git\/commits\/[a-f0-9]/.test(path)) return new Response(JSON.stringify({ sha, tree: { sha: 'tree-sha-000000000000000000000000000dead' } }), { status: 200, headers: rl });
    if (path.includes('/git/trees/')) return new Response(JSON.stringify({ sha: 'tree-sha-000000000000000000000000000dead', truncated: false, tree: [{ path: 'taxonomy/x.json', mode: '100644', type: 'blob', sha: 'blob1', size: 10 }] }), { status: 200, headers: rl });
    if (path.includes('/commits/')) return new Response(JSON.stringify({ sha }), { status: 200, headers: rl });
    if (path.includes('/git/refs')) return new Response(JSON.stringify({ ref: 'refs/heads/x', object: { sha } }), { status: 201, headers: rl });
    return new Response('{}', { status: 200, headers: rl });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; vi.unstubAllEnvs(); });

const root = path.resolve(os.tmpdir(), 'tbr2-fixture');
const entry = (id: string, repo: string, installationId: string, extra: object = {}) => ({ id, dataRoot: path.join(root, id, 'd'), stateRoot: path.join(root, id, 's'), repo, installationId, ...extra });

describe.skipIf(!UNDICI_ALIGNED)('two topics, two fake repositories (t/2173 PR7)', () => {
  it('each topic\'s backend talks to its own repository with its own token, and never to the other', async () => {
    const { createTopicBackendRegistry } = await import('../storage/topicBackendRegistry.js');
    const topics = createTopicRegistry({
      settingText: JSON.stringify({ default: 'alpha', topics: [entry('alpha', 'o/alpha-data', '11'), entry('beta', 'o/beta-data', '22', { branch: 'beta-main' })] }),
      derived: () => ({ dataRoot: root, stateRoot: root }), builtinTopicId: 'alpha', warn: () => {},
    });
    const tokens: Record<string, string> = { alpha: 'tok-alpha', beta: 'tok-beta' };
    const reg = createTopicBackendRegistry({
      topics, cacheRoot: path.join(root, 'cache'),
      credentialsFor: async (t) => ({ repo: t.repo as string, token: tokens[t.id] as string, mode: 'app' as const }),
    });
    const a = await reg.get('alpha');
    const b = await reg.get('beta');
    expect(a.backend.getBaseBranch()).toBe('main');
    expect(b.backend.getBaseBranch()).toBe('beta-main');
    await a.backend.createBranch('s-alpha');
    await b.backend.createBranch('s-beta');
    const alphaCalls = calls.filter((c) => /o\/alpha-data(\/|$)/.test(c.url));
    const betaCalls = calls.filter((c) => /o\/beta-data(\/|$)/.test(c.url));
    expect(alphaCalls.length).toBeGreaterThan(0);
    expect(betaCalls.length).toBeGreaterThan(0);
    expect(alphaCalls.length + betaCalls.length).toBe(calls.length); // nothing went anywhere else (no process-wide repo)
    expect(alphaCalls.filter((c) => c.url.startsWith('https://api.github.com')).every((c) => c.auth === 'Bearer tok-alpha' || c.auth === 'token tok-alpha')).toBe(true);
    expect(betaCalls.filter((c) => c.url.startsWith('https://api.github.com')).every((c) => c.auth === 'Bearer tok-beta' || c.auth === 'token tok-beta')).toBe(true);
    expect(JSON.stringify(betaCalls.map((c) => c.body))).toContain('s-beta');
    expect(JSON.stringify(alphaCalls.map((c) => c.body))).not.toContain('s-beta');
  });
});

describe.skipIf(!UNDICI_ALIGNED)('one-topic site without the seams (t/2173 PR7 criterion 5)', () => {
  it('uses the process-wide credentials and GITHUB_BRANCH exactly as before', async () => {
    vi.stubEnv('GITHUB_BRANCH', 'deploy-main');
    const { GitHubAPIBackend } = await import('../storage/githubAPIBackend.js');
    const backend = new GitHubAPIBackend({ cacheDir: path.join(root, 'one') });
    expect(backend.getBaseBranch()).toBe('deploy-main');
    await backend.createBranch('s-one');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.url.includes('/repos/process/wide/'))).toBe(true);
    expect(calls.every((c) => c.auth === 'Bearer process-wide-token' || c.auth === 'token process-wide-token')).toBe(true);
  });
});

describe.skipIf(!UNDICI_ALIGNED)('a topic backend resolves absolute pack paths against ITS data root (t/2172 PR4)', () => {
  it('reads <topic dataRoot>/taxonomy/x.json from that topic\'s repository as the repository path taxonomy/x.json', async () => {
    const { GitHubAPIBackend } = await import('../storage/githubAPIBackend.js');
    const dataRoot = path.join(root, 'beta-data-root');
    const backend = new GitHubAPIBackend({ cacheDir: path.join(root, 'bc'), dataRoot, credentials: async () => ({ repo: 'o/beta-data', token: 'tok-beta', mode: 'app' as const }) });
    await backend.readFile(path.join(dataRoot, 'taxonomy', 'x.json'), { optional: true }).catch(() => null);
    const urls = calls.map((c) => c.url);
    expect(urls.some((u) => u.includes('/repos/o/beta-data/'))).toBe(true);
    expect(urls.some((u) => u.includes('taxonomy/x.json'))).toBe(true);
    expect(urls.some((u) => u.includes('beta-data-root'))).toBe(false); // the root prefix was stripped, never sent as a repository path
  });
});
