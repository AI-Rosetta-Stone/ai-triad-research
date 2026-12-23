// aipack-exempt: the data repository names are values in a faked token response (t/2807)
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2041 (Quality p/17#244, the survivors of the mutation run on security/githubAppAuth.ts): tests only.
 * (1) a minted token listing a repository outside the asked set is refused even with no owner configured;
 * (2) a permissions-only and a repositories-only request each carry a JSON Content-Type and exactly their own field;
 * (3) an App id alone or an installation id alone is "not configured";
 * (4) null permissions / a null repository entry in the answer are a refusal, never a throw;
 * (5) the private-key loader: whitespace-only inline falls to the vault, the vault needs BOTH the URL and the secret name,
 *     production uses the managed identity else the default credential, a vault failure is null.
 */

import crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { privateKey: PEM } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const TOKEN = 'ghs_SURVIVORTOKEN0123456789';
const resp = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const okBody = (over: Record<string, unknown> = {}) => ({
  token: TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  permissions: { contents: 'read', metadata: 'read' }, repositories: [{ name: 'ai-triad-sources', full_name: 'AI-Rosetta-Stone/ai-triad-sources' }], ...over,
});

const ENV_KEYS = ['SOURCES_APP_ID', 'SOURCES_APP_INSTALLATION_ID', 'SOURCES_APP_PRIVATE_KEY', 'SOURCES_APP_PRIVATE_KEY_SECRET_NAME', 'SOURCES_REPO',
  'GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_PRIVATE_KEY_SECRET_NAME', 'GITHUB_TOKEN', 'GITHUB_REPO', 'AZURE_KEYVAULT_URL', 'NODE_ENV'];
let saved: Record<string, string | undefined>;
const warns: Array<{ reason?: string }> = [];
const calls = { secretClients: [] as Array<{ url: string; cred: string }>, getSecret: 0 };
let secretResult: { value?: string } | Error = { value: PEM };

/** A fresh copy of the module (its key caches are per-module) with the Azure SDK, logger and config mocked. */
async function freshAuth() {
  vi.resetModules();
  vi.doMock('../logger.js', () => ({ log: { auth: { warn: (o: { reason?: string }) => { warns.push(o ?? {}); }, error: () => {}, info: () => {}, debug: () => {} } } }));
  vi.doMock('../config.js', () => ({ STORAGE_MODE: 'blob', CACHE_DIR: '/tmp/test-cache' }));
  vi.doMock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => {} }) }));
  vi.doMock('@azure/identity', () => ({
    ManagedIdentityCredential: class { kind = 'managed'; },
    DefaultAzureCredential: class { kind = 'default'; },
  }));
  vi.doMock('@azure/keyvault-secrets', () => ({
    SecretClient: class {
      constructor(url: string, cred: { kind: string }) { calls.secretClients.push({ url, cred: cred.kind }); }
      async getSecret() { calls.getSecret++; if (secretResult instanceof Error) throw secretResult; return secretResult; }
    },
  }));
  return import('../security/githubAppAuth.js');
}

beforeEach(() => {
  saved = {}; for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  calls.secretClients.length = 0; calls.getSecret = 0; warns.length = 0; secretResult = { value: PEM };
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals(); vi.resetModules();
});

describe('the answer check (survivors 1 and 4)', () => {
  const minterFor = async (fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) => {
    const m = await freshAuth();
    return m.createInstallationTokenMinter({
      appId: '1', installationId: '2', loadPrivateKey: async () => PEM, repositories: ['ai-triad-sources'], permissions: { contents: 'read' },
      fetchImpl, ...extra,
    });
  };

  it('refuses a granted repository outside the asked set even when no owner is configured', async () => {
    const f = vi.fn(async () => resp(201, okBody({ repositories: [{ name: 'ai-triad-data' }] })));
    expect(await (await minterFor(f as unknown as typeof fetch)).getToken()).toBeNull();
  });

  it('refuses a list that holds the asked repository AND another one (every entry must be asked for)', async () => {
    const f = vi.fn(async () => resp(201, okBody({ repositories: [{ name: 'ai-triad-sources' }, { name: 'ai-triad-data' }] })));
    expect(await (await minterFor(f as unknown as typeof fetch)).getToken()).toBeNull();
  });

  it('accepts exactly the asked repository when no owner is configured (the check is not simply "always refuse")', async () => {
    const f = vi.fn(async () => resp(201, okBody({ repositories: [{ name: 'ai-triad-sources' }] })));
    expect(await (await minterFor(f as unknown as typeof fetch)).getToken()).toBe(TOKEN);
  });

  it('null permissions in the answer is a refusal, not a throw', async () => {
    const f = vi.fn(async () => resp(201, okBody({ permissions: null })));
    await expect((await minterFor(f as unknown as typeof fetch)).getToken()).resolves.toBeNull();
    expect(warns.map((w) => w.reason)).toEqual(['minted token is wider than requested (refused)']);   // a refusal, not a TypeError caught later
  });

  it('a null repository entry in the answer is a refusal, not a throw', async () => {
    const f = vi.fn(async () => resp(201, okBody({ repositories: [null] })));
    await expect((await minterFor(f as unknown as typeof fetch)).getToken()).resolves.toBeNull();
    expect(warns.map((w) => w.reason)).toEqual(['minted token is wider than requested (refused)']);
  });
});

describe('the request body (survivor 2)', () => {
  it.each([
    ['permissions only', { permissions: { contents: 'read' as const } }, { permissions: { contents: 'read' } }],
    ['repositories only', { repositories: ['ai-triad-sources'] }, { repositories: ['ai-triad-sources'] }],
  ])('%s: carries a JSON Content-Type and exactly its own field', async (_n, cfg, expected) => {
    const m = await freshAuth();
    const f = vi.fn(async () => resp(201, { token: TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() }));
    const minter = m.createInstallationTokenMinter({ appId: '1', installationId: '2', loadPrivateKey: async () => PEM, fetchImpl: f as unknown as typeof fetch, ...cfg });
    // the answer check passes for the asked field only: build the matching answer
    f.mockImplementation(async () => resp(201, { token: TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      ...(cfg.permissions ? { permissions: { contents: 'read' } } : {}), ...(cfg.repositories ? { repositories: [{ name: 'ai-triad-sources' }] } : {}) }));
    expect(await minter.getToken()).toBe(TOKEN);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual(expected);
  });

  it('neither field: no body and no Content-Type (the data App)', async () => {
    const m = await freshAuth();
    const f = vi.fn(async () => resp(201, { token: TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() }));
    const minter = m.createInstallationTokenMinter({ appId: '1', installationId: '2', loadPrivateKey: async () => PEM, fetchImpl: f as unknown as typeof fetch });
    expect(await minter.getToken()).toBe(TOKEN);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });
});

describe('getSourcesTokenMinter configuration (survivor 3)', () => {
  it('an App id alone, or an installation id alone, is not configured', async () => {
    const m = await freshAuth();
    process.env.SOURCES_APP_PRIVATE_KEY = PEM;
    process.env.SOURCES_APP_ID = '42';
    expect(m.getSourcesTokenMinter()).toBeNull();
    delete process.env.SOURCES_APP_ID;
    process.env.SOURCES_APP_INSTALLATION_ID = '99';
    expect(m.getSourcesTokenMinter()).toBeNull();
    process.env.SOURCES_APP_ID = '42';
    expect(m.getSourcesTokenMinter()).not.toBeNull();
  });

  it('whitespace-only ids are not configured', async () => {
    const m = await freshAuth();
    process.env.SOURCES_APP_PRIVATE_KEY = PEM;
    process.env.SOURCES_APP_ID = '   '; process.env.SOURCES_APP_INSTALLATION_ID = '99';
    expect(m.getSourcesTokenMinter()).toBeNull();
  });
});

describe('the private-key loader (survivor 5)', () => {
  const configureSources = () => { process.env.SOURCES_APP_ID = '42'; process.env.SOURCES_APP_INSTALLATION_ID = '99'; };
  const stubOkMint = () => vi.stubGlobal('fetch', vi.fn(async () => resp(201, okBody())));

  it('a whitespace-only inline key falls through to the vault', async () => {
    const m = await freshAuth(); configureSources(); stubOkMint();
    process.env.SOURCES_APP_PRIVATE_KEY = '  \n ';
    process.env.AZURE_KEYVAULT_URL = 'https://kv.example.invalid'; process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME = 'sources-key';
    expect(await m.getSourcesTokenMinter()!.getToken()).toBe(TOKEN);
    expect(calls.getSecret).toBe(1);
    expect(calls.secretClients[0].url).toBe('https://kv.example.invalid');
  });

  it('an inline key is used without touching the vault, and is cached for the next call', async () => {
    const m = await freshAuth(); configureSources(); stubOkMint();
    process.env.SOURCES_APP_PRIVATE_KEY = PEM;
    process.env.AZURE_KEYVAULT_URL = 'https://kv.example.invalid'; process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME = 'sources-key';
    expect(await m.getSourcesTokenMinter()!.getToken()).toBe(TOKEN);
    expect(calls.secretClients).toHaveLength(0);
  });

  it('the vault needs BOTH the URL and the secret name (the data App path, where no gate hides it)', async () => {
    for (const env of [{ AZURE_KEYVAULT_URL: 'https://kv.example.invalid' }, { GITHUB_APP_PRIVATE_KEY_SECRET_NAME: 'data-key' }]) {
      const m = await freshAuth(); stubOkMint();
      process.env.GITHUB_APP_ID = '1'; process.env.GITHUB_APP_INSTALLATION_ID = '2'; process.env.GITHUB_REPO = 'AI-Rosetta-Stone/ai-triad-data';
      delete process.env.AZURE_KEYVAULT_URL; delete process.env.GITHUB_APP_PRIVATE_KEY_SECRET_NAME;
      Object.assign(process.env, env);
      expect(await m.getCredentials()).toBeNull();
      expect(calls.secretClients).toHaveLength(0);
    }
  });

  it('production reads the vault with the managed identity; any other environment with the default credential', async () => {
    for (const [nodeEnv, expected] of [['production', 'managed'], ['development', 'default']] as const) {
      calls.secretClients.length = 0;
      const m = await freshAuth(); configureSources(); stubOkMint();
      process.env.NODE_ENV = nodeEnv;
      process.env.AZURE_KEYVAULT_URL = 'https://kv.example.invalid'; process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME = 'sources-key';
      expect(await m.getSourcesTokenMinter()!.getToken()).toBe(TOKEN);
      expect(calls.secretClients[0].cred).toBe(expected);
    }
  });

  it('a vault failure, and an empty secret, give no key: the token is null and the failure is not thrown', async () => {
    for (const result of [new Error('vault down'), { value: '' }, {}] as const) {
      secretResult = result as Error | { value?: string };
      const m = await freshAuth(); configureSources();
      const f = vi.fn(async () => resp(201, okBody())); vi.stubGlobal('fetch', f);
      process.env.AZURE_KEYVAULT_URL = 'https://kv.example.invalid'; process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME = 'sources-key';
      await expect(m.getSourcesTokenMinter()!.getToken()).resolves.toBeNull();
      expect(f).not.toHaveBeenCalled();
      expect(warns.map((w) => w.reason)).toContain('no private key available');   // the loader absorbed it: no mint error escaped
      expect(warns.map((w) => w.reason).some((r) => String(r).startsWith('mint error'))).toBe(false);
    }
  });

  it('the key read from the vault is cached: a second token mint does not read the vault again', async () => {
    const m = await freshAuth(); configureSources();
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { n++; return resp(201, okBody({ expires_at: new Date(Date.now() + 1000).toISOString() })); }));
    process.env.AZURE_KEYVAULT_URL = 'https://kv.example.invalid'; process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME = 'sources-key';
    const minter = m.getSourcesTokenMinter()!;
    await minter.getToken();           // expires inside the safety margin, so the next call mints again
    await minter.getToken();
    expect(n).toBe(2);
    expect(calls.getSecret).toBe(1);
  });
});
