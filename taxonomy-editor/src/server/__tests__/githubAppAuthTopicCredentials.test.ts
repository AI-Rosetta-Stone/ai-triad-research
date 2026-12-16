// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2162, t/2281 (ADR-0004 section 4 condition 2): getCredentialsFor(topic). A token is minted for the topic's own installation, narrowed to the topic's
 * own repository and to an explicit minimal permission set; a topic with no usable entry fails closed and never falls back to GITHUB_TOKEN, GITHUB_REPO,
 * the process-wide installation or another topic.
 */

import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../config.js', () => ({ STORAGE_MODE: 'blob', CACHE_DIR: '/tmp/test-cache' }));
const recorded: unknown[] = [];
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: unknown) => { recorded.push(e); } }) }));

const logged: { level: string; args: unknown[] }[] = [];
vi.mock('../logger.js', () => {
  const at = (level: string) => (...a: unknown[]) => { logged.push({ level, args: a }); };
  const l = { warn: at('warn'), error: at('error'), info: () => {}, debug: () => {} };
  return { log: { auth: l, server: l, api: l }, getRequestContext: () => undefined };
});

const mockFetch = vi.fn();

import { createInstallationTokenMinter, getCredentialsFor, getCredentialsForDerivedTopic, TOPIC_TOKEN_PERMISSIONS, __resetAppMintersForTest } from '../security/githubAppAuth.js';

const { privateKey: PEM } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const ENV_KEYS = ['GITHUB_REPO', 'GITHUB_TOKEN', 'GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_PRIVATE_KEY_SECRET_NAME', 'AZURE_KEYVAULT_URL'];
const SAVED: Record<string, string | undefined> = {};

const A = { id: 'ai-policy', repo: 'org-a/data-a', installationId: '111' };
const B = { id: 'energy-policy', repo: 'partner-b/data-b', installationId: '222' };
/** The same installation as A, another repository. */
const A2 = { id: 'ai-safety', repo: 'org-a/data-a2', installationId: '111' };

const OWNER_OF: Record<string, string> = { '111': 'org-a', '222': 'partner-b' };
const GRANTED = { contents: 'write', pull_requests: 'write', metadata: 'read' };

interface MintBody { repositories?: string[]; permissions?: Record<string, string> }
const bodies = (): MintBody[] => mockFetch.mock.calls.map((c) => JSON.parse(c[1].body as string) as MintBody);

/** The mint endpoint answers per installation and per repository asked for: the token names both, the listing names the repository that was asked for. */
function mintFor(): void {
  mockFetch.mockImplementation(async (url: string, init: { body?: string }) => {
    const inst = /installations\/(\d+)\/access_tokens/.exec(String(url))?.[1] ?? 'none';
    const asked = (JSON.parse(init.body ?? '{}') as MintBody).repositories ?? [];
    const owner = OWNER_OF[inst] ?? 'nobody';
    return new Response(JSON.stringify({
      token: `ghs_FAKE_${inst}_${asked[0] ?? 'none'}`,
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      permissions: GRANTED,
      repositories: asked.map((name) => ({ name, full_name: `${owner}/${name}` })),
    }), { status: 201, headers: { 'content-type': 'application/json' } });
  });
}

const reply = (extra: Record<string, unknown>) => async () => new Response(JSON.stringify({
  token: 'ghs_FAKE_ODD', expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: GRANTED, ...extra,
}), { status: 201, headers: { 'content-type': 'application/json' } });

const errorLines = (needle: RegExp) => logged.filter((l) => l.level === 'error' && needle.test(String(l.args[1])));

beforeEach(() => {
  for (const k of ENV_KEYS) { SAVED[k] = process.env[k]; delete process.env[k]; }
  process.env.GITHUB_APP_ID = 'app-123';
  process.env.GITHUB_APP_PRIVATE_KEY = PEM;
  process.env.GITHUB_REPO = 'process-wide/repo';
  process.env.GITHUB_TOKEN = 'pat-must-never-be-used';
  process.env.GITHUB_APP_INSTALLATION_ID = '999';
  mockFetch.mockReset();
  vi.stubGlobal('fetch', mockFetch);
  logged.length = 0;
  recorded.length = 0;
  __resetAppMintersForTest();
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
});

describe('getCredentialsFor: isolation', () => {
  it('mints for the topic installation, narrowed to the topic repository and the minimal permission set, in both directions', async () => {
    mintFor();
    expect(await getCredentialsFor(A)).toEqual({ repo: 'org-a/data-a', token: 'ghs_FAKE_111_data-a', mode: 'app' });
    expect(await getCredentialsFor(B)).toEqual({ repo: 'partner-b/data-b', token: 'ghs_FAKE_222_data-b', mode: 'app' });
    expect(mockFetch.mock.calls.some((c) => String(c[0]).includes('/installations/999/'))).toBe(false); // the process-wide installation is never used
    expect(bodies().map((b) => b.repositories)).toEqual([['data-a'], ['data-b']]);
    expect(bodies().every((b) => JSON.stringify(b.permissions) === JSON.stringify(TOPIC_TOKEN_PERMISSIONS))).toBe(true);
    mockFetch.mockClear();
    expect((await getCredentialsFor(A))!.token).toBe('ghs_FAKE_111_data-a'); // cached per topic: A never receives B's token
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('the SAME installation with two repositories mints twice and the tokens differ (the cache is not keyed on the installation alone)', async () => {
    mintFor();
    const a = await getCredentialsFor(A);
    const a2 = await getCredentialsFor(A2);
    expect(bodies().map((b) => b.repositories)).toEqual([['data-a'], ['data-a2']]);
    expect(a!.token).toBe('ghs_FAKE_111_data-a');
    expect(a2!.token).toBe('ghs_FAKE_111_data-a2');
    expect(a!.token).not.toBe(a2!.token);
  });

  it('topic A failing does not affect topic B in the same process', async () => {
    mockFetch.mockImplementation(async (url: string, init: { body?: string }) => {
      if (String(url).includes('/installations/111/')) return new Response('{}', { status: 500 });
      const asked = (JSON.parse(init.body ?? '{}') as MintBody).repositories ?? [];
      return new Response(JSON.stringify({ token: 'ghs_FAKE_B', expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: GRANTED, repositories: asked.map((name) => ({ name, full_name: `partner-b/${name}` })) }), { status: 201, headers: { 'content-type': 'application/json' } });
    });
    expect(await getCredentialsFor(A)).toBeNull();
    expect(await getCredentialsFor(B)).toEqual({ repo: 'partner-b/data-b', token: 'ghs_FAKE_B', mode: 'app' });
  });
});

describe('getCredentialsFor: a reply that does not match what was asked is refused', () => {
  it.each([
    ['a repository under another owner', { repositories: [{ name: 'data-a', full_name: 'evil/data-a' }] }],
    ['another repository name', { repositories: [{ name: 'data-b', full_name: 'org-a/data-b' }] }],
    ['no repositories key', {}],
    ['an empty repositories list', { repositories: [] }],
    ['a broader permission than asked', { repositories: [{ name: 'data-a', full_name: 'org-a/data-a' }], permissions: { contents: 'write', pull_requests: 'write', administration: 'write' } }],
    ['a weaker grant than asked (pull_requests missing)', { repositories: [{ name: 'data-a', full_name: 'org-a/data-a' }], permissions: { contents: 'write', metadata: 'read' } }],
    ['a weaker grant than asked (pull_requests only read)', { repositories: [{ name: 'data-a', full_name: 'org-a/data-a' }], permissions: { contents: 'write', pull_requests: 'read', metadata: 'read' } }],
    ['write where only read was asked', { repositories: [{ name: 'data-a', full_name: 'org-a/data-a' }], permissions: { contents: 'write', pull_requests: 'write', issues: 'write' } }],
  ])('%s: null', async (_n, extra) => {
    mockFetch.mockImplementation(reply(extra));
    expect(await getCredentialsFor(A)).toBeNull();
  });
});

describe('getCredentialsFor: fails closed', () => {
  it.each([
    ['no repo', { id: 'x-topic', installationId: '222' }],
    ['no installationId', { id: 'x-topic', repo: 'partner-b/data-b' }],
    ['a malformed repo', { id: 'x-topic', repo: 'partner-b/../data-b', installationId: '222' }],
    ['a repo named ..', { id: 'x-topic', repo: 'org-a/..', installationId: '111' }],
    ['a repo named .', { id: 'x-topic', repo: 'org-a/.', installationId: '111' }],
    ['a malformed installationId', { id: 'x-topic', repo: 'partner-b/data-b', installationId: '22 2' }],
    ['an over-long installationId', { id: 'x-topic', repo: 'partner-b/data-b', installationId: '1'.repeat(21) }],
  ])('%s: null, no network call, no PAT, no process-wide repo, one ERROR (token absent from logs and recorder)', async (_n, entry) => {
    mintFor();
    expect(await getCredentialsFor(entry)).toBeNull();
    expect(await getCredentialsFor(entry)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(errorLines(/x-topic/)).toHaveLength(1);
    expect(JSON.stringify([logged, recorded])).not.toContain('pat-must-never-be-used');
  });

  it('without GITHUB_APP_ID: null and an ERROR (a non-vacuous check: the App id was set before)', async () => {
    mintFor();
    expect(await getCredentialsFor(A)).not.toBeNull();
    __resetAppMintersForTest();
    delete process.env.GITHUB_APP_ID;
    expect(await getCredentialsFor(A)).toBeNull();
    expect(errorLines(/GITHUB_APP_ID/)).toHaveLength(1);
  });

  it('a failed mint is null and an ERROR, never the PAT, never the other topic; no secret in any line', async () => {
    mockFetch.mockResolvedValue(new Response('{}', { status: 500 }));
    expect(await getCredentialsFor(A)).toBeNull();
    expect(errorLines(/ai-policy/)).toHaveLength(1);
    const text = JSON.stringify([logged, recorded]);
    expect(text).not.toContain('pat-must-never-be-used');
    expect(text).not.toContain('PRIVATE KEY');
  });

  it('an entry carrying derived or processWide still gets the narrowed token, or null (no entry field selects the process-wide ladder)', async () => {
    mintFor();
    const forged = { ...A, derived: true, processWide: true } as unknown as typeof A;
    expect(await getCredentialsFor(forged)).toEqual({ repo: 'org-a/data-a', token: 'ghs_FAKE_111_data-a', mode: 'app' });
    expect(mockFetch.mock.calls.every((c) => !String(c[0]).includes('/installations/999/'))).toBe(true);
    const bare = { id: 'x-topic', processWide: true, derived: true } as unknown as typeof A;
    expect(await getCredentialsFor(bare)).toBeNull(); // no repo/installation: null, NOT GITHUB_REPO + the PAT
  });
});

describe('createInstallationTokenMinter: permissions options (t/2309)', () => {
  it('refuses permissions and permissionsRw together at construction', () => {
    expect(() => createInstallationTokenMinter({ appId: 'a', installationId: '1', loadPrivateKey: async () => PEM, permissions: { contents: 'read' }, permissionsRw: { contents: 'write' } }))
      .toThrow(/both permissions and permissionsRw/);
  });
});

describe('getCredentialsForDerivedTopic', () => {
  it('serves the historical ladder (process-wide repo) only for a derived one-topic registry', async () => {
    delete process.env.GITHUB_APP_ID; // no App: the ladder reaches GITHUB_TOKEN with GITHUB_REPO, as today
    expect(await getCredentialsForDerivedTopic({ derived: true, ids: () => ['ai-policy'] })).toMatchObject({ repo: 'process-wide/repo', mode: 'pat' });
  });

  it('refuses an explicit-list registry: null plus an ERROR, never the process-wide token', async () => {
    delete process.env.GITHUB_APP_ID;
    expect(await getCredentialsForDerivedTopic({ derived: false, ids: () => ['ai-policy'] })).toBeNull();
    expect(errorLines(/refused/)).toHaveLength(1);
  });

  it('refuses a derived registry that names two topics, or none', async () => {
    delete process.env.GITHUB_APP_ID;
    expect(await getCredentialsForDerivedTopic({ derived: true, ids: () => ['ai-policy', 'energy-policy'] })).toBeNull();
    expect(await getCredentialsForDerivedTopic({ derived: true, ids: () => [] })).toBeNull();
  });

  it('a throw from the registry becomes null plus an ERROR, not an exception', async () => {
    expect(await getCredentialsForDerivedTopic({ derived: true, ids: () => { throw new Error('boom /secret/path'); } })).toBeNull();
    expect(errorLines(/could not be resolved/)).toHaveLength(1); // the extra catch line has no 2nd argument text, so only the refuse line matches
    expect(JSON.stringify([logged, recorded])).not.toContain('/secret/path');
  });
});
