// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2162 (ADR-0004 section 4 condition 2): getCredentialsFor(topic). A token is minted for the topic's own installation, narrowed to the topic's own
 * repository; a topic with no usable entry fails closed and never falls back to GITHUB_TOKEN, GITHUB_REPO, the process-wide installation or another topic.
 */

import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../config.js', () => ({ STORAGE_MODE: 'blob', CACHE_DIR: '/tmp/test-cache' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const logged: unknown[][] = [];
vi.mock('../logger.js', () => {
  const rec = (...a: unknown[]) => { logged.push(a); };
  const l = { warn: rec, error: rec, info: () => {}, debug: () => {} };
  return { log: { auth: l, server: l, api: l }, getRequestContext: () => undefined };
});

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import { getCredentialsFor, getCredentialsForDerivedTopic, __resetAppMintersForTest } from '../security/githubAppAuth.js';

const { privateKey: PEM } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const ENV_KEYS = ['GITHUB_REPO', 'GITHUB_TOKEN', 'GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_PRIVATE_KEY_SECRET_NAME', 'AZURE_KEYVAULT_URL'];
const SAVED: Record<string, string | undefined> = {};

const A = { id: 'ai-policy', repo: 'org-a/data-a', installationId: '111' };
const B = { id: 'energy-policy', repo: 'partner-b/data-b', installationId: '222' };

/** The mint endpoint answers per installation: the token names the installation, and the listing names the repository that was asked for. */
function mintFor(): void {
  mockFetch.mockImplementation(async (url: string, init: { body?: string }) => {
    const inst = /installations\/(\d+)\/access_tokens/.exec(String(url))?.[1] ?? 'none';
    const asked = (JSON.parse(init.body ?? '{}') as { repositories?: string[] }).repositories ?? [];
    const owner = inst === '111' ? 'org-a' : 'partner-b';
    return new Response(JSON.stringify({
      token: `ghs_FAKE_INSTALLATION_${inst}`,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      repositories: asked.map((name) => ({ name, full_name: `${owner}/${name}` })),
    }), { status: 201, headers: { 'content-type': 'application/json' } });
  });
}

beforeEach(() => {
  for (const k of ENV_KEYS) { SAVED[k] = process.env[k]; delete process.env[k]; }
  process.env.GITHUB_APP_ID = 'app-123';
  process.env.GITHUB_APP_PRIVATE_KEY = PEM;
  process.env.GITHUB_REPO = 'process-wide/repo';
  process.env.GITHUB_TOKEN = 'pat-must-never-be-used';
  process.env.GITHUB_APP_INSTALLATION_ID = '999';
  mockFetch.mockReset();
  logged.length = 0;
  __resetAppMintersForTest();
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
});

describe('getCredentialsFor', () => {
  it('mints for the topic installation, narrowed to the topic repository, in both directions', async () => {
    mintFor();
    const a = await getCredentialsFor(A);
    const b = await getCredentialsFor(B);
    expect(a).toEqual({ repo: 'org-a/data-a', token: 'ghs_FAKE_INSTALLATION_111', mode: 'app' });
    expect(b).toEqual({ repo: 'partner-b/data-b', token: 'ghs_FAKE_INSTALLATION_222', mode: 'app' });
    const urls = mockFetch.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/installations/999/'))).toBe(false); // the process-wide installation is never used
    const bodies = mockFetch.mock.calls.map((c) => JSON.parse(c[1].body as string) as { repositories: string[] });
    expect(bodies.map((x) => x.repositories)).toEqual([['data-a'], ['data-b']]);
    mockFetch.mockClear();
    expect((await getCredentialsFor(A))!.token).toBe('ghs_FAKE_INSTALLATION_111'); // cached per topic: A never receives B's token
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('a token that names a repository other than the one asked for is refused (null, no fallback)', async () => {
    mockFetch.mockImplementation(async () => new Response(JSON.stringify({
      token: 'ghs_WRONG_REPO', expires_at: new Date(Date.now() + 3_600_000).toISOString(), repositories: [{ name: 'data-b', full_name: 'partner-b/data-b' }],
    }), { status: 201, headers: { 'content-type': 'application/json' } }));
    expect(await getCredentialsFor(A)).toBeNull();
  });

  it.each([
    ['no repo', { id: 'x-topic', installationId: '222' }],
    ['no installationId', { id: 'x-topic', repo: 'partner-b/data-b' }],
    ['a malformed repo', { id: 'x-topic', repo: 'partner-b/../data-b', installationId: '222' }],
    ['a malformed installationId', { id: 'x-topic', repo: 'partner-b/data-b', installationId: '22 2' }],
  ])('fails closed with %s: null, no network call, no PAT, no process-wide repo, one ERROR', async (_n, entry) => {
    mintFor();
    expect(await getCredentialsFor(entry)).toBeNull();
    expect(await getCredentialsFor(entry)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(logged.filter((l) => /x-topic/.test(String(l[1])))).toHaveLength(1);
  });

  it('an explicit entry carrying processWide:true still gets the narrowed token, or null: no entry field selects the process-wide ladder', async () => {
    mintFor();
    const forged = { ...A, processWide: true } as unknown as typeof A;
    expect(await getCredentialsFor(forged)).toEqual({ repo: 'org-a/data-a', token: 'ghs_FAKE_INSTALLATION_111', mode: 'app' });
    expect(mockFetch.mock.calls.every((c) => !String(c[0]).includes('/installations/999/'))).toBe(true);
    const bare = { id: 'x-topic', processWide: true } as unknown as typeof A;
    expect(await getCredentialsFor(bare)).toBeNull(); // no repo/installation: null, NOT GITHUB_REPO + the PAT
  });

  it('the derived-topic accessor is the only path to the historical ladder (process-wide repo)', async () => {
    delete process.env.GITHUB_APP_ID; // no App: the ladder reaches GITHUB_TOKEN with GITHUB_REPO, as today
    const creds = await getCredentialsForDerivedTopic({ derived: true, ids: () => ['ai-policy'] });
    expect(creds).toMatchObject({ repo: 'process-wide/repo', mode: 'pat' });
  });

  it('the derived-topic accessor refuses an explicit-list registry: null plus an ERROR, never the process-wide token', async () => {
    delete process.env.GITHUB_APP_ID;
    expect(await getCredentialsForDerivedTopic({ derived: false, ids: () => ['ai-policy'] })).toBeNull();
    expect(logged.some((l) => /refused/.test(String(l[1])))).toBe(true);
  });

  it('the derived-topic accessor refuses a derived registry that names two topics (or none)', async () => {
    delete process.env.GITHUB_APP_ID;
    expect(await getCredentialsForDerivedTopic({ derived: true, ids: () => ['ai-policy', 'energy-policy'] })).toBeNull();
    expect(await getCredentialsForDerivedTopic({ derived: true, ids: () => [] })).toBeNull();
  });

  it('an entry carrying derived:true or processWide:true still goes through the narrowed path', async () => {
    mintFor();
    const forged = { ...A, derived: true, processWide: true } as unknown as typeof A;
    expect((await getCredentialsFor(forged))!.token).toBe('ghs_FAKE_INSTALLATION_111');
  });

  it('a repo named "." or ".." is refused before any mint', async () => {
    mintFor();
    expect(await getCredentialsFor({ id: 'x-topic', repo: 'org-a/..', installationId: '111' })).toBeNull();
    expect(await getCredentialsFor({ id: 'x-topic', repo: 'org-a/.', installationId: '111' })).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('without GITHUB_APP_ID there is no token and no PAT fallback', async () => {
    delete process.env.GITHUB_APP_ID;
    expect(await getCredentialsFor(A)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('a failed mint is null, never the PAT and never the other topic', async () => {
    mockFetch.mockResolvedValue(new Response('{}', { status: 500 }));
    expect(await getCredentialsFor(A)).toBeNull();
  });

  it('no error line carries a token or key value', async () => {
    mockFetch.mockResolvedValue(new Response('{}', { status: 500 }));
    await getCredentialsFor(A);
    const text = JSON.stringify(logged);
    expect(text).not.toContain('pat-must-never-be-used');
    expect(text).not.toContain('PRIVATE KEY');
  });
});
