// aipack-exempt: the data repository names are values in a faked token response and environment (t/2807)
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2041 (D-146 C1): the second installation-token minter, for the read-only sources App.
 * Covers: mint + cache, refresh margin, single-flight, failure -> null with one WARN a minute, the exact request body
 * (contents:read + one repository, nothing wider), the response check (a token wider than asked is refused), unconfigured
 * -> null, the data App path unchanged, and that no id, key or token ever reaches a log line.
 */

import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const warnLines: unknown[][] = [];
vi.mock('../logger.js', () => {
  const rec = (...a: unknown[]) => { warnLines.push(a); };
  const l = { warn: rec, error: rec, info: rec, debug: () => {} };
  return { log: { auth: l, server: l, api: l }, getRequestContext: () => undefined };
});

import {
  createInstallationTokenMinter, getSourcesTokenMinter, getSourcesRepoSlug, DEFAULT_SOURCES_REPO, getCredentials, getTokenExpiryMs,
  __resetAppMintersForTest, MINT_WARN_INTERVAL_MS,
} from '../security/githubAppAuth.js';

const { privateKey: PEM } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const SECRET_TOKEN = 'ghs_SECRETTOKENVALUE0123456789';
const APP_ID = '918273';
const INST_ID = '55443322';

const okBody = (over: Record<string, unknown> = {}, expiresInMs = 3_600_000, nowMs = Date.now()) => ({
  token: SECRET_TOKEN,
  expires_at: new Date(nowMs + expiresInMs).toISOString(),
  permissions: { contents: 'read', metadata: 'read' },
  repositories: [{ name: 'ai-triad-sources', full_name: 'AI-Rosetta-Stone/ai-triad-sources' }],
  ...over,
});
const resp = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ENV_KEYS = ['SOURCES_APP_ID', 'SOURCES_APP_INSTALLATION_ID', 'SOURCES_APP_PRIVATE_KEY', 'SOURCES_APP_PRIVATE_KEY_SECRET_NAME', 'SOURCES_REPO',
  'GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_TOKEN', 'GITHUB_REPO', 'AZURE_KEYVAULT_URL'];
let saved: Record<string, string | undefined>;
beforeEach(() => { saved = {}; for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; } warnLines.length = 0; __resetAppMintersForTest(); });
afterEach(() => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } vi.unstubAllGlobals(); });

function sourcesCfg(fetchImpl: typeof fetch, extra: Partial<Parameters<typeof createInstallationTokenMinter>[0]> = {}) {
  return createInstallationTokenMinter({
    appId: APP_ID, installationId: INST_ID, loadPrivateKey: async () => PEM,
    repositories: ['ai-triad-sources'], owner: 'AI-Rosetta-Stone', permissions: { contents: 'read' }, fetchImpl, label: 'sources-app', ...extra,
  });
}

describe('createInstallationTokenMinter: the sources App shape', () => {
  it('mints once and serves the cached token; the request body is exactly contents:read + the one repository', async () => {
    const f = vi.fn(async () => resp(201, okBody()));
    const m = sourcesCfg(f as unknown as typeof fetch);
    expect(await m.getToken()).toBe(SECRET_TOKEN);
    expect(await m.getToken()).toBe(SECRET_TOKEN);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.github.com/app/installations/${INST_ID}/access_tokens`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ permissions: { contents: 'read' }, repositories: ['ai-triad-sources'] });
    expect(m.tokenExpiresAtMs()).toBeGreaterThan(Date.now());
  });

  it('refreshes inside the 5-minute safety margin, not before', async () => {
    let t = 1_000_000_000_000;
    const f = vi.fn(async () => resp(201, okBody({}, 3_600_000, t)));
    const m = sourcesCfg(f as unknown as typeof fetch, { now: () => t });
    await m.getToken();
    t += 54 * 60_000;                       // 6 min left: still cached
    await m.getToken();
    expect(f).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;                        // 4 min left: inside the margin
    await m.getToken();
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('reads the clock at call time: fake timers move the expiry check (the default clock is not captured)', async () => {
    const f = vi.fn(async () => resp(201, okBody()));
    const m = sourcesCfg(f as unknown as typeof fetch);   // default clock
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await m.getToken();
      vi.setSystemTime(Date.now() + 2 * 3600_000);        // past the token's hour
      await m.getToken();
    } finally { vi.useRealTimers(); }
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('is single-flight: 10 concurrent callers share one mint', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const f = vi.fn(async () => { await gate; return resp(201, okBody()); });
    const m = sourcesCfg(f as unknown as typeof fetch);
    const calls = Array.from({ length: 10 }, () => m.getToken());
    release();
    expect(await Promise.all(calls)).toEqual(Array(10).fill(SECRET_TOKEN));
    expect(f).toHaveBeenCalledTimes(1);
  });

  it.each([[401], [403], [500], [503]])('a %i from GitHub gives null (never throws) and one WARN carrying the status only', async (status) => {
    const f = vi.fn(async () => resp(status, { message: `Bad credentials ${SECRET_TOKEN}` }));
    const m = sourcesCfg(f as unknown as typeof fetch);
    expect(await m.getToken()).toBeNull();
    expect(await m.getToken()).toBeNull();
    expect(warnLines).toHaveLength(1);
    expect(JSON.stringify(warnLines)).toContain(String(status));
  });

  it('a timeout or transport error gives null and a WARN with the error NAME only', async () => {
    const f = vi.fn(async () => { throw Object.assign(new Error(`connect ETIMEDOUT https://x/${SECRET_TOKEN}`), { name: 'TimeoutError' }); });
    const m = sourcesCfg(f as unknown as typeof fetch);
    expect(await m.getToken()).toBeNull();
    const logged = JSON.stringify(warnLines);
    expect(logged).toContain('TimeoutError');
    expect(logged).not.toContain(SECRET_TOKEN);
  });

  it('WARNs at most once a minute, then reports how many it held back', async () => {
    let t = 5_000_000;
    const f = vi.fn(async () => resp(503));
    const m = sourcesCfg(f as unknown as typeof fetch, { now: () => t });
    await m.getToken(); await m.getToken(); await m.getToken();
    expect(warnLines).toHaveLength(1);
    t += MINT_WARN_INTERVAL_MS;
    await m.getToken();
    expect(warnLines).toHaveLength(2);
    expect(JSON.stringify(warnLines[1])).toContain('"suppressedSinceLast":2');
  });

  it('no private key gives null and a WARN, with no network call', async () => {
    const f = vi.fn();
    const m = sourcesCfg(f as unknown as typeof fetch, { loadPrivateKey: async () => null });
    expect(await m.getToken()).toBeNull();
    expect(f).not.toHaveBeenCalled();
    expect(warnLines).toHaveLength(1);
  });

  it.each([
    ['a write grant', { permissions: { contents: 'write', metadata: 'read' } }],
    ['an extra permission', { permissions: { contents: 'read', pull_requests: 'read' } }],
    ['a permission map that is missing', { permissions: undefined }],
    ['another repository', { repositories: [{ name: 'ai-triad-sources' }, { name: 'ai-triad-data' }] }],
    ['only another repository', { repositories: [{ name: 'ai-triad-data' }] }],
    ['a same-named repository under another owner', { repositories: [{ name: 'ai-triad-sources', full_name: 'someone-else/ai-triad-sources' }] }],
    ['a repository with no full_name when an owner is configured', { repositories: [{ name: 'ai-triad-sources' }] }],
    ['no repository list (an all-repositories token)', { repositories: undefined }],
  ])('refuses a minted token that carries %s, and does not cache it', async (_label, over) => {
    const f = vi.fn(async () => resp(201, okBody(over)));
    const m = sourcesCfg(f as unknown as typeof fetch);
    expect(await m.getToken()).toBeNull();
    expect(m.tokenExpiresAtMs()).toBe(0);
    expect(JSON.stringify(warnLines)).not.toContain(SECRET_TOKEN);
  });

  it('accepts metadata:read next to contents:read (GitHub adds it to every token)', async () => {
    const m = sourcesCfg((async () => resp(201, okBody())) as unknown as typeof fetch);
    expect(await m.getToken()).toBe(SECRET_TOKEN);
  });

  it('the config type admits only read: a write permission does not compile', () => {
    // @ts-expect-error 'write' is not assignable to 'read'
    const cfg: Parameters<typeof createInstallationTokenMinter>[0] = { appId: 'a', installationId: 'b', loadPrivateKey: async () => null, permissions: { contents: 'write' } };
    expect(cfg).toBeDefined();
  });
});

describe('getSourcesTokenMinter: configuration', () => {
  const configure = () => {
    process.env.SOURCES_APP_ID = APP_ID;
    process.env.SOURCES_APP_INSTALLATION_ID = INST_ID;
    process.env.SOURCES_APP_PRIVATE_KEY = PEM;
    process.env.SOURCES_REPO = 'AI-Rosetta-Stone/ai-triad-sources';
  };

  it('is null when unconfigured, and for each missing or malformed piece', () => {
    expect(getSourcesTokenMinter()).toBeNull();
    for (const k of ['SOURCES_APP_ID', 'SOURCES_APP_INSTALLATION_ID', 'SOURCES_APP_PRIVATE_KEY']) {
      configure(); delete process.env[k]; __resetAppMintersForTest();
      expect(getSourcesTokenMinter(), k).toBeNull();
    }
  });

  it('SOURCES_REPO: unset or blank gives the default; a valid override wins; a malformed value is NOT the default, makes the minter null, and WARNs once', () => {
    configure();
    delete process.env.SOURCES_REPO;
    expect(getSourcesRepoSlug()).toBe(DEFAULT_SOURCES_REPO);
    expect(getSourcesTokenMinter()).not.toBeNull();            // env needs only app id, installation id and a key
    process.env.SOURCES_REPO = '   ';
    expect(getSourcesRepoSlug()).toBe(DEFAULT_SOURCES_REPO);
    process.env.SOURCES_REPO = 'other-org/other-sources';
    expect(getSourcesRepoSlug()).toBe('other-org/other-sources');
    warnLines.length = 0;
    for (const bad of ['no-slash', 'a/b/c', 'a/b/../c', '../x', 'a/..', 'a b/c']) {
      process.env.SOURCES_REPO = bad; __resetAppMintersForTest();
      expect(getSourcesRepoSlug(), bad).toBeNull();
      expect(getSourcesTokenMinter(), bad).toBeNull();
    }
    process.env.SOURCES_REPO = 'no-slash'; __resetAppMintersForTest(); warnLines.length = 0;
    getSourcesTokenMinter(); getSourcesTokenMinter(); getSourcesRepoSlug();
    expect(warnLines.filter((l) => String(l[1]).includes('SOURCES_REPO'))).toHaveLength(1);
  });

  it('the repository name and owner sent to the mint come from the default when SOURCES_REPO is unset', async () => {
    configure(); delete process.env.SOURCES_REPO;
    const f = vi.fn(async () => resp(201, okBody()));
    vi.stubGlobal('fetch', f);
    expect(await getSourcesTokenMinter()!.getToken()).toBe(SECRET_TOKEN);
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).repositories).toEqual(['ai-triad-sources']);
  });

  it('a secret NAME without a vault URL is not a key source', () => {
    configure(); delete process.env.SOURCES_APP_PRIVATE_KEY; process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME = 'sources-key';
    expect(getSourcesTokenMinter()).toBeNull();
    process.env.AZURE_KEYVAULT_URL = 'https://kv.example.invalid';
    __resetAppMintersForTest();
    expect(getSourcesTokenMinter()).not.toBeNull();
  });

  it('is memoised per process and mints through the real wiring with the repository NAME and contents:read', async () => {
    configure();
    const f = vi.fn(async () => resp(201, okBody()));
    vi.stubGlobal('fetch', f);
    const a = getSourcesTokenMinter();
    expect(getSourcesTokenMinter()).toBe(a);
    expect(await a!.getToken()).toBe(SECRET_TOKEN);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/app/installations/${INST_ID}/access_tokens`);
    expect(JSON.parse(init.body as string)).toEqual({ permissions: { contents: 'read' }, repositories: ['ai-triad-sources'] });
    expect(init.signal).toBeDefined();   // a mint timeout is set
  });

  it('never leaks the App id, installation id, key or token into any log line', async () => {
    configure();
    vi.stubGlobal('fetch', vi.fn(async () => resp(403, { message: PEM })));
    await getSourcesTokenMinter()!.getToken();
    const logged = JSON.stringify(warnLines);
    for (const secret of [APP_ID, INST_ID, SECRET_TOKEN, 'BEGIN PRIVATE KEY']) expect(logged).not.toContain(secret);
  });

  it('shares no state with the data App: a data-App token is never served for the sources App, and no fallback to GITHUB_TOKEN exists', async () => {
    configure();
    process.env.GITHUB_TOKEN = 'ghp_DATAPAT';
    process.env.GITHUB_APP_ID = '1'; process.env.GITHUB_APP_INSTALLATION_ID = '2'; process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    vi.stubGlobal('fetch', vi.fn(async () => resp(503)));
    expect(await getSourcesTokenMinter()!.getToken()).toBeNull();   // no PAT, no data-App token
  });
});

describe('the data App path is unchanged', () => {
  it('mints with no body (the installation full set), as before, and reports its expiry', async () => {
    process.env.GITHUB_APP_ID = '1'; process.env.GITHUB_APP_INSTALLATION_ID = '2'; process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    process.env.GITHUB_REPO = 'AI-Rosetta-Stone/ai-triad-data';
    const f = vi.fn(async () => resp(201, { token: 'ghs_DATA', expires_at: new Date(Date.now() + 3_600_000).toISOString() }));
    vi.stubGlobal('fetch', f);
    const creds = await getCredentials();
    expect(creds).toEqual({ repo: 'AI-Rosetta-Stone/ai-triad-data', token: 'ghs_DATA', mode: 'app' });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBeUndefined();
    expect(getTokenExpiryMs()).toBeGreaterThan(Date.now());
    await getCredentials();
    expect(f).toHaveBeenCalledTimes(1);   // cached
  });

  it('a data-App mint rejection still returns null and WARNs on every failure (no rate limit)', async () => {
    process.env.GITHUB_APP_ID = '1'; process.env.GITHUB_APP_INSTALLATION_ID = '2'; process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    process.env.GITHUB_REPO = 'AI-Rosetta-Stone/ai-triad-data';
    vi.stubGlobal('fetch', vi.fn(async () => resp(401)));
    await getCredentials(); await getCredentials();
    expect(warnLines.filter((l) => String(l[1]).includes('Installation token mint failed'))).toHaveLength(2);
  });
});
