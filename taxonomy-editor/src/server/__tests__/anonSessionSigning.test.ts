// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/664 (t/500 part A; Security t/500#10.4): the signed anon_session_id cookie.
 *   - a forged signature gives _local
 *   - a cookie signed with the staging secret is rejected under the prod secret
 *   - a bare uuid (the pre-t/664 cookie) gives _local
 *   - a cookie signed with a rotated-out secret is rejected
 *   - an old cookie silently gets a fresh signed session (no error)
 *   - hosted with no secret fails closed (no unsigned mint); the secret never reaches a log or an event
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const frRecord = vi.fn();
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: frRecord }) }));

import { setAnonSessionSecret, clearAnonSessionSecret, signAnonSessionId, verifyAnonSessionCookie } from '../security/anonSessionSigning.js';
import { loadAnonSessionSecret, ANON_SESSION_SECRET_NAME, localSecretPath } from '../security/anonSessionSecret.js';
import { resolveAnonSessionId } from '../security/accessControl.js';
import { anonymousStorageUserId } from '../security/userContext.js';

const PROD = crypto.randomBytes(32);
const STAGING = crypto.randomBytes(32);
const UUID = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';

beforeEach(() => { frRecord.mockClear(); setAnonSessionSecret(PROD); });
afterEach(() => { clearAnonSessionSecret(); });

describe('t/664: signed anon_session_id', () => {
  it('a validly signed cookie verifies to its uuid and selects anon-<uuid>', () => {
    const cookie = signAnonSessionId(UUID);
    expect(cookie).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(verifyAnonSessionCookie(cookie)).toBe(UUID);
    expect(anonymousStorageUserId(cookie)).toBe(`anon-${UUID}`);
  });

  it('a forged signature gives _local', () => {
    const cookie = signAnonSessionId(UUID);
    const sig = cookie.split('.')[1];
    const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
    expect(anonymousStorageUserId(`${UUID}.${flipped}`)).toBe('_local');
    // the signature of a DIFFERENT uuid does not carry over
    const other = signAnonSessionId('11111111-2222-4333-8444-555555555555').split('.')[1];
    expect(anonymousStorageUserId(`${UUID}.${other}`)).toBe('_local');
  });

  it('a cookie signed with the staging secret is rejected under the prod secret', () => {
    setAnonSessionSecret(STAGING);
    const stagingCookie = signAnonSessionId(UUID);
    setAnonSessionSecret(PROD);
    expect(verifyAnonSessionCookie(stagingCookie)).toBeUndefined();
    expect(anonymousStorageUserId(stagingCookie)).toBe('_local');
  });

  it('a bare uuid (the pre-t/664 cookie) gives _local', () => {
    expect(anonymousStorageUserId(UUID)).toBe('_local');
    expect(anonymousStorageUserId(undefined)).toBe('_local');
    expect(anonymousStorageUserId(`${UUID}.`)).toBe('_local');
    expect(anonymousStorageUserId(`${UUID}.short`)).toBe('_local');
  });

  it('a cookie signed with a rotated-out secret is rejected', () => {
    const before = signAnonSessionId(UUID);
    setAnonSessionSecret(crypto.randomBytes(32)); // rotation
    expect(verifyAnonSessionCookie(before)).toBeUndefined();
  });

  it('an old (bare uuid) cookie silently gets a fresh signed session; a valid one is reused', () => {
    const fresh = resolveAnonSessionId(UUID); // no throw: the hard cutover is silent
    expect(fresh).not.toBe(UUID);
    expect(verifyAnonSessionCookie(fresh)).toBeDefined();
    expect(resolveAnonSessionId(fresh)).toBe(fresh); // reuse-not-rotate
    expect(verifyAnonSessionCookie(resolveAnonSessionId(undefined))).toBeDefined();
  });

  it('with no secret loaded: nothing verifies and no unsigned cookie is minted (fail closed, 503)', () => {
    const cookie = signAnonSessionId(UUID);
    clearAnonSessionSecret();
    expect(verifyAnonSessionCookie(cookie)).toBeUndefined();
    expect(() => signAnonSessionId(UUID)).toThrow();
    let status: number | undefined;
    try { resolveAnonSessionId(undefined); } catch (err) { status = (err as { statusCode?: number }).statusCode; }
    expect(status).toBe(503);
  });

  it('rejects a secret shorter than 32 bytes', () => {
    expect(() => setAnonSessionSecret(crypto.randomBytes(16))).toThrow();
  });
});

describe('t/664: loading anon-session-hmac', () => {
  it('hosted: reads the secret by name from Key Vault and installs it', async () => {
    clearAnonSessionSecret();
    const value = crypto.randomBytes(32).toString('base64');
    const reader = vi.fn(async () => value);
    const ok = await loadAnonSessionSecret({ CONTAINER_APP_NAME: 'taxonomy-editor', AZURE_KEYVAULT_URL: 'https://kv.example/' }, reader);
    expect(ok).toBe(true);
    expect(reader).toHaveBeenCalledWith('https://kv.example/', ANON_SESSION_SECRET_NAME);
    expect(verifyAnonSessionCookie(signAnonSessionId(UUID))).toBe(UUID);
  });

  it('hosted: a missing secret, missing vault URL or read failure fails closed, never a local fallback', async () => {
    for (const [env, reader] of [
      [{ CONTAINER_APP_NAME: 'taxonomy-editor', AZURE_KEYVAULT_URL: 'https://kv.example/' }, async () => null],
      [{ CONTAINER_APP_NAME: 'taxonomy-editor' }, async () => 'unused'],
      [{ CONTAINER_APP_NAME: 'taxonomy-editor-staging', AZURE_KEYVAULT_URL: 'https://kv.example/' }, async () => { throw new Error('403'); }],
      [{ CONTAINER_APP_NAME: 'taxonomy-editor', AZURE_KEYVAULT_URL: 'https://kv.example/' }, async () => 'too-short'],
    ] as const) {
      clearAnonSessionSecret();
      expect(await loadAnonSessionSecret(env as NodeJS.ProcessEnv, reader as never)).toBe(false);
      expect(() => signAnonSessionId(UUID)).toThrow();
    }
    expect(frRecord.mock.calls.every((c) => (c[0] as { level: string }).level === 'error')).toBe(true);
  });

  it('the secret value never appears in a flight-recorder event or a refusal', async () => {
    clearAnonSessionSecret();
    const value = crypto.randomBytes(32).toString('base64');
    await loadAnonSessionSecret({ CONTAINER_APP_NAME: 'taxonomy-editor', AZURE_KEYVAULT_URL: 'https://kv.example/' }, async () => value);
    clearAnonSessionSecret();
    try { resolveAnonSessionId(undefined); } catch (err) { expect(JSON.stringify(err) + String(err)).not.toContain(value); }
    expect(JSON.stringify(frRecord.mock.calls)).not.toContain(value);
  });

  it('local (not hosted): creates a 32-byte secret file once and reuses it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anonhmac-'));
    const saved = process.env.AI_TRIAD_STATE_ROOT;
    process.env.AI_TRIAD_STATE_ROOT = dir;
    try {
      clearAnonSessionSecret();
      expect(await loadAnonSessionSecret({})).toBe(true);
      const cookie = signAnonSessionId(UUID);
      clearAnonSessionSecret();
      expect(await loadAnonSessionSecret({})).toBe(true);
      expect(verifyAnonSessionCookie(cookie)).toBe(UUID); // same secret after a restart
      expect(fs.readFileSync(path.join(dir, '.aitriad-anon-session-hmac')).length).toBe(32);
    } finally {
      if (saved === undefined) delete process.env.AI_TRIAD_STATE_ROOT; else process.env.AI_TRIAD_STATE_ROOT = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
it('local: when another process creates the file first (EEXIST), its secret is used, not overwritten', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anonhmac-race-'));
    const saved = process.env.AI_TRIAD_STATE_ROOT;
    process.env.AI_TRIAD_STATE_ROOT = dir;
    const file = path.join(dir, '.aitriad-anon-session-hmac');
    const theirs = crypto.randomBytes(32);
    const realRead = fs.readFileSync;
    let reads = 0;
    // First read: the file is absent. Then the other process writes it before our exclusive create.
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (p === file && reads++ === 0) {
        fs.writeFileSync(file, theirs, { mode: 0o600 });
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return (realRead as (a: unknown, b?: unknown) => Buffer)(p, o);
    }) as typeof fs.readFileSync);
    try {
      clearAnonSessionSecret();
      expect(await loadAnonSessionSecret({})).toBe(true);
      expect(realRead(file).equals(theirs)).toBe(true); // not overwritten
      const cookie = signAnonSessionId(UUID);
      setAnonSessionSecret(theirs);
      expect(verifyAnonSessionCookie(cookie)).toBe(UUID); // we signed with THEIR secret
    } finally {
      spy.mockRestore();
      if (saved === undefined) delete process.env.AI_TRIAD_STATE_ROOT; else process.env.AI_TRIAD_STATE_ROOT = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('local: a short secret file is refused (fail closed), not silently replaced', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anonhmac-short-'));
    const saved = process.env.AI_TRIAD_STATE_ROOT;
    process.env.AI_TRIAD_STATE_ROOT = dir;
    const file = path.join(dir, '.aitriad-anon-session-hmac');
    fs.writeFileSync(file, Buffer.alloc(8));
    try {
      clearAnonSessionSecret();
      expect(await loadAnonSessionSecret({})).toBe(false);
      expect(fs.readFileSync(file).length).toBe(8);
    } finally {
      if (saved === undefined) delete process.env.AI_TRIAD_STATE_ROOT; else process.env.AI_TRIAD_STATE_ROOT = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// t/896: with no AI_TRIAD_STATE_ROOT, the local secret lives in ~/.aitriad, never the data root (a checkout of the
// public data repo); a copy an older build left in the data root is moved once. Every test points HOME and the data
// root at temp dirs, so the real ones are never read or written.
describe('t/896: the local secret lives outside the data root', () => {
  let home: string;
  let data: string;
  const saved = { state: process.env.AI_TRIAD_STATE_ROOT, data: process.env.AI_TRIAD_DATA_ROOT };
  const SECRET_FILE = '.aitriad-anon-session-hmac';
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'anonhmac-home-'));
    data = fs.mkdtempSync(path.join(os.tmpdir(), 'anonhmac-data-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    delete process.env.AI_TRIAD_STATE_ROOT;
    process.env.AI_TRIAD_DATA_ROOT = data;
    clearAnonSessionSecret();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (saved.state === undefined) delete process.env.AI_TRIAD_STATE_ROOT; else process.env.AI_TRIAD_STATE_ROOT = saved.state;
    if (saved.data === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = saved.data;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  });

  it('a fresh secret is created in ~/.aitriad, and nothing is written to the data root', async () => {
    expect(localSecretPath()).toBe(path.join(home, '.aitriad', SECRET_FILE));
    expect(await loadAnonSessionSecret({})).toBe(true);
    expect(fs.readFileSync(path.join(home, '.aitriad', SECRET_FILE)).length).toBe(32);
    expect(fs.existsSync(path.join(data, SECRET_FILE))).toBe(false);
  });

  it('a secret left in the data root by an older build is moved: same bytes in ~/.aitriad, gone from the data root, so sessions survive', async () => {
    const legacy = crypto.randomBytes(32);
    fs.writeFileSync(path.join(data, SECRET_FILE), legacy);
    expect(await loadAnonSessionSecret({})).toBe(true);
    expect(fs.readFileSync(path.join(home, '.aitriad', SECRET_FILE)).equals(legacy)).toBe(true);
    expect(fs.existsSync(path.join(data, SECRET_FILE))).toBe(false);
    // a cookie signed under the legacy secret still verifies (the move kept it)
    setAnonSessionSecret(legacy);
    const cookie = signAnonSessionId('11111111-2222-4333-8444-555555555555');
    clearAnonSessionSecret();
    expect(await loadAnonSessionSecret({})).toBe(true);
    expect(verifyAnonSessionCookie(cookie)).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('when ~/.aitriad already has a secret, it wins and the data-root copy is deleted', async () => {
    const current = crypto.randomBytes(32);
    fs.mkdirSync(path.join(home, '.aitriad'), { recursive: true });
    fs.writeFileSync(path.join(home, '.aitriad', SECRET_FILE), current);
    fs.writeFileSync(path.join(data, SECRET_FILE), crypto.randomBytes(32));
    expect(await loadAnonSessionSecret({})).toBe(true);
    expect(fs.readFileSync(path.join(home, '.aitriad', SECRET_FILE)).equals(current)).toBe(true);
    expect(fs.existsSync(path.join(data, SECRET_FILE))).toBe(false);
  });

  it('an unusable (short) data-root copy is deleted, not copied, and a fresh secret is made outside the data root', async () => {
    fs.writeFileSync(path.join(data, SECRET_FILE), Buffer.alloc(8));
    expect(await loadAnonSessionSecret({})).toBe(true);
    expect(fs.existsSync(path.join(data, SECRET_FILE))).toBe(false);
    expect(fs.readFileSync(path.join(home, '.aitriad', SECRET_FILE)).length).toBe(32);
  });

  it('with AI_TRIAD_STATE_ROOT set, the path is unchanged (the state root) and the data root is not touched', async () => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'anonhmac-state-'));
    process.env.AI_TRIAD_STATE_ROOT = state;
    const stray = crypto.randomBytes(32);
    fs.writeFileSync(path.join(data, SECRET_FILE), stray);
    try {
      expect(localSecretPath()).toBe(path.join(state, SECRET_FILE));
      expect(await loadAnonSessionSecret({})).toBe(true);
      expect(fs.existsSync(path.join(state, SECRET_FILE))).toBe(true);
      expect(fs.readFileSync(path.join(data, SECRET_FILE)).equals(stray)).toBe(true); // no migration under an explicit state root
    } finally {
      fs.rmSync(state, { recursive: true, force: true });
    }
  });

  it('Quality #5715: a copy that fails (not EEXIST) leaves the data-root secret in place, byte-identical (never the only copy deleted)', async () => {
    const legacy = crypto.randomBytes(32);
    const legacyPath = path.join(data, SECRET_FILE);
    fs.writeFileSync(legacyPath, legacy);
    const target = path.join(home, '.aitriad', SECRET_FILE);
    const realWrite = fs.writeFileSync.bind(fs);
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(target)) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return (realWrite as (...a: unknown[]) => void)(p, ...rest);
    }) as typeof fs.writeFileSync);
    try {
      await loadAnonSessionSecret({}); // the result may be false (it cannot write the new secret either); what matters is the old copy
      expect(fs.existsSync(legacyPath)).toBe(true);
      expect(fs.readFileSync(legacyPath).equals(legacy)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('Quality #5715: when the data root IS the target directory, nothing is moved or deleted (legacy == target guard)', async () => {
    const dir = path.join(home, '.aitriad');
    fs.mkdirSync(dir, { recursive: true });
    process.env.AI_TRIAD_DATA_ROOT = dir;
    const current = crypto.randomBytes(32);
    fs.writeFileSync(path.join(dir, SECRET_FILE), current);
    expect(await loadAnonSessionSecret({})).toBe(true);
    expect(fs.readFileSync(path.join(dir, SECRET_FILE)).equals(current)).toBe(true);
  });

  it('Quality #5715: not hosted, the Key Vault reader is never called', async () => {
    const reader = vi.fn(async () => 'x'.repeat(64));
    expect(await loadAnonSessionSecret({}, reader)).toBe(true);
    expect(reader).not.toHaveBeenCalled();
  });
});

