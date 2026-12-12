// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2099 (child of t/2038): pin the data App's partial-configuration behaviour. getInstallationToken (reached through
 * getCredentials in hosted mode) mints only when BOTH GITHUB_APP_ID and GITHUB_APP_INSTALLATION_ID are set. One id alone
 * means "not configured": no key read, no network call, and the credential ladder falls to GITHUB_TOKEN. Tests only;
 * the production code is unchanged.
 */

import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../config.js', () => ({ STORAGE_MODE: 'blob', CACHE_DIR: '/tmp/test-cache' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const warnCalls: unknown[][] = [];
vi.mock('../logger.js', () => {
  const rec = (...a: unknown[]) => { warnCalls.push(a); };
  const l = { warn: rec, error: rec, info: () => {}, debug: () => {} };
  return { log: { auth: l, server: l, api: l }, getRequestContext: () => undefined };
});

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import { getCredentials, __resetAppMintersForTest } from '../security/githubAppAuth.js';

const { privateKey: PEM } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const APP_TOKEN = 'ghs_DATAAPPTOKEN0123456789';
const PAT = 'pat-fallback';

const ENV_KEYS = ['GITHUB_REPO', 'GITHUB_TOKEN', 'GITHUB_APP_ID', 'GITHUB_APP_INSTALLATION_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_PRIVATE_KEY_SECRET_NAME', 'AZURE_KEYVAULT_URL'];
const SAVED: Record<string, string | undefined> = {};

const mintOk = () => new Response(
  JSON.stringify({ token: APP_TOKEN, expires_at: new Date(Date.now() + 3_600_000).toISOString() }),
  { status: 201, headers: { 'content-type': 'application/json' } },
);

beforeEach(() => {
  for (const k of ENV_KEYS) { SAVED[k] = process.env[k]; delete process.env[k]; }
  process.env.GITHUB_REPO = 'owner/repo';
  process.env.GITHUB_TOKEN = PAT;
  mockFetch.mockReset();
  warnCalls.length = 0;
  __resetAppMintersForTest();
});
afterEach(() => {
  for (const k of ENV_KEYS) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; }
});

describe('data App: both ids are required to mint', () => {
  it('the App id alone is "not configured": no fetch, falls to the PAT, no App token', async () => {
    process.env.GITHUB_APP_ID = 'app-123';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    const creds = await getCredentials();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(creds).toEqual({ repo: 'owner/repo', token: PAT, mode: 'pat' });
  });

  it('the installation id alone is "not configured": no fetch, falls to the PAT, no App token', async () => {
    process.env.GITHUB_APP_INSTALLATION_ID = 'inst-456';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    const creds = await getCredentials();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(creds).toEqual({ repo: 'owner/repo', token: PAT, mode: 'pat' });
  });

  it('an empty-string id counts as absent (the other id set)', async () => {
    process.env.GITHUB_APP_ID = '';
    process.env.GITHUB_APP_INSTALLATION_ID = 'inst-456';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    expect((await getCredentials())?.mode).toBe('pat');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('a partial configuration never reads the private key (no vault import, no key use)', async () => {
    process.env.GITHUB_APP_ID = 'app-123';
    process.env.AZURE_KEYVAULT_URL = 'https://vault.invalid';
    process.env.GITHUB_APP_PRIVATE_KEY_SECRET_NAME = 'some-secret';
    expect((await getCredentials())?.mode).toBe('pat');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('both ids and a key mint an App token against that installation', async () => {
    process.env.GITHUB_APP_ID = 'app-123';
    process.env.GITHUB_APP_INSTALLATION_ID = 'inst-456';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    mockFetch.mockResolvedValueOnce(mintOk());
    const creds = await getCredentials();
    expect(creds).toEqual({ repo: 'owner/repo', token: APP_TOKEN, mode: 'app' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe('https://api.github.com/app/installations/inst-456/access_tokens');
  });

  it('present behaviour: a whitespace-only id is "present" (the data App does not trim) and attempts a mint', async () => {
    process.env.GITHUB_APP_ID = ' ';
    process.env.GITHUB_APP_INSTALLATION_ID = 'inst-456';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    mockFetch.mockResolvedValueOnce(mintOk());
    await getCredentials();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('data App: a half-configured App is announced once per process (never both-unset)', () => {
  const halfWarns = () => warnCalls.filter((c) => (c[0] as { app?: string })?.app === 'data-app');

  it('app id only: one WARN naming GITHUB_APP_INSTALLATION_ID; a second call stays quiet', async () => {
    process.env.GITHUB_APP_ID = 'app-123';
    await getCredentials();
    await getCredentials();
    expect(halfWarns()).toHaveLength(1);
    expect((halfWarns()[0][0] as { missing: string }).missing).toBe('GITHUB_APP_INSTALLATION_ID');
  });

  it('installation id only: one WARN naming GITHUB_APP_ID', async () => {
    process.env.GITHUB_APP_INSTALLATION_ID = 'inst-456';
    await getCredentials();
    expect(halfWarns()).toHaveLength(1);
    expect((halfWarns()[0][0] as { missing: string }).missing).toBe('GITHUB_APP_ID');
  });

  it('both unset: silent', async () => {
    await getCredentials();
    expect(halfWarns()).toHaveLength(0);
  });

  it('both set: silent', async () => {
    process.env.GITHUB_APP_ID = 'app-123';
    process.env.GITHUB_APP_INSTALLATION_ID = 'inst-456';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    mockFetch.mockResolvedValueOnce(mintOk());
    await getCredentials();
    expect(halfWarns()).toHaveLength(0);
  });

  it('the WARN carries no id value, key or token', async () => {
    process.env.GITHUB_APP_ID = 'app-SECRETID-123';
    process.env.GITHUB_APP_PRIVATE_KEY = PEM;
    await getCredentials();
    const text = JSON.stringify(warnCalls);
    expect(text).not.toContain('SECRETID');
    expect(text).not.toContain('PRIVATE KEY');
  });
});
