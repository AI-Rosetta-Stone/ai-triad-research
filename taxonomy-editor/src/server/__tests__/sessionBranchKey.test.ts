// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/910: opaque session-branch naming. A keyed, deterministic segment; legacy naming (with a WARN) when no key.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'crypto';

const warn = vi.fn();
const info = vi.fn();
vi.mock('../logger.js', () => ({ log: { security: { warn: (...a: unknown[]) => warn(...a), info: (...a: unknown[]) => info(...a), error: vi.fn() } } }));

import {
  loadSessionBranchKey, sessionBranchSegment, sessionBranchNameCandidates, _setSessionBranchKeyForTest,
  SESSION_BRANCH_KEY_NAME, sessionBranchCreatableName, reloadSessionBranchKeyIfMissing, sessionBranchKeyRequired,
  SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS, _setSessionBranchKeyReadTimeoutForTest,
} from '../security/sessionBranchKey.js';

const KEY = crypto.randomBytes(32);
const HOSTED = { CONTAINER_APP_NAME: 'taxonomy-editor', AZURE_KEYVAULT_URL: 'https://kv.example/' };
const EMAIL_ID = 'jane.doe@example.com';

beforeEach(() => { warn.mockClear(); info.mockClear(); _setSessionBranchKeyForTest(null); });

describe('t/910: sessionBranchSegment', () => {
  it('is deterministic for a user, differs between users, and is a valid opaque ref segment', () => {
    _setSessionBranchKeyForTest(KEY);
    const a = sessionBranchSegment(EMAIL_ID);
    expect(a).toBe(sessionBranchSegment(EMAIL_ID));
    expect(a).not.toBe(sessionBranchSegment('someone.else@example.com'));
    expect(a).toMatch(/^s[0-9a-f]{20}$/);
  });

  it('Quality #5715: is case-sensitive on the storage id (storage ids are already canonical; the HMAC must not fold case)', () => {
    _setSessionBranchKeyForTest(KEY);
    expect(sessionBranchSegment('Jane.Doe@example.com')).not.toBe(sessionBranchSegment('jane.doe@example.com'));
  });

  it('carries no part of the user id', () => {
    _setSessionBranchKeyForTest(KEY);
    const seg = sessionBranchSegment(EMAIL_ID)!;
    for (const part of ['jane', 'doe', 'example', '@']) expect(seg).not.toContain(part);
  });

  it('is keyed: an unkeyed sha256 of the id does not reproduce it, and a different key gives a different name', () => {
    _setSessionBranchKeyForTest(KEY);
    const seg = sessionBranchSegment(EMAIL_ID)!;
    const unkeyed = 's' + crypto.createHash('sha256').update(EMAIL_ID).digest('hex').slice(0, 20);
    expect(seg).not.toBe(unkeyed);
    _setSessionBranchKeyForTest(crypto.randomBytes(32));
    expect(sessionBranchSegment(EMAIL_ID)).not.toBe(seg);
  });

  it('without a key returns null and WARNs once, never logging the user id', () => {
    expect(sessionBranchSegment(EMAIL_ID)).toBeNull();
    expect(sessionBranchSegment(EMAIL_ID)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('jane');
  });
});

describe('t/910: sessionBranchNameCandidates (transition lookup)', () => {
  it('with a key: the opaque name first, then the legacy name', () => {
    _setSessionBranchKeyForTest(KEY);
    const c = sessionBranchNameCandidates('api-session/', EMAIL_ID, 'jane-doe-example-com');
    expect(c).toEqual([`api-session/${sessionBranchSegment(EMAIL_ID)}`, 'api-session/jane-doe-example-com']);
  });

  it('without a key: only the legacy name', () => {
    expect(sessionBranchNameCandidates('api-session/', EMAIL_ID, 'jane-doe-example-com')).toEqual(['api-session/jane-doe-example-com']);
  });
});

describe('t/910: loadSessionBranchKey', () => {
  it('hosted: reads session-branch-key by name and turns the opaque naming on', async () => {
    const reader = vi.fn(async () => KEY.toString('base64'));
    expect(await loadSessionBranchKey(HOSTED, reader)).toBe(true);
    expect(reader).toHaveBeenCalledWith('https://kv.example/', SESSION_BRANCH_KEY_NAME);
    expect(sessionBranchSegment(EMAIL_ID)).toMatch(/^s[0-9a-f]{20}$/);
  });

  it('hosted: a missing secret, missing vault URL, short secret or read failure keeps legacy naming (no throw) and WARNs without the value', async () => {
    const cases: Array<[NodeJS.ProcessEnv, () => Promise<string | null>]> = [
      [HOSTED, async () => null],
      [{ CONTAINER_APP_NAME: 'taxonomy-editor' }, async () => KEY.toString('base64')],
      [HOSTED, async () => 'short'],
      [HOSTED, async () => { throw Object.assign(new Error('boom'), { statusCode: 500 }); }],
    ];
    for (const [env, reader] of cases) {
      warn.mockClear();
      expect(await loadSessionBranchKey(env, reader)).toBe(false);
      expect(sessionBranchSegment(EMAIL_ID)).toBeNull();
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY.toString('base64'));
    }
  });

  it('not hosted: reads nothing and stays on legacy naming (no session branches locally)', async () => {
    const reader = vi.fn(async () => KEY.toString('base64'));
    expect(await loadSessionBranchKey({}, reader)).toBe(false);
    expect(reader).not.toHaveBeenCalled();
  });
});

// SO p/298#32 (t/910 step 1b): a replica that failed to load the key must not publish principal-derived branch names
// once the naming is required; transient vault failures are retried; the derivation is pinned.
describe('t/910 step 1b: known answer', () => {
  it('pins the derivation: a fixed key and id give a fixed segment (a change would orphan every branch)', () => {
    _setSessionBranchKeyForTest(Buffer.alloc(32, 7));
    expect(sessionBranchSegment('user-1')).toBe('s891277c5885455c68aa8');
    expect(sessionBranchSegment(EMAIL_ID)).toBe('s3aea38380359e07ec532');
  });
});

describe('t/910 step 1b: key-required mode', () => {
  const REQUIRED = { SESSION_BRANCH_KEY_REQUIRED: '1' } as NodeJS.ProcessEnv;

  it('reads the flag only as exactly "1"', () => {
    expect(sessionBranchKeyRequired(REQUIRED)).toBe(true);
    for (const v of ['', '0', 'true', 'yes']) expect(sessionBranchKeyRequired({ SESSION_BRANCH_KEY_REQUIRED: v })).toBe(false);
    expect(sessionBranchKeyRequired({})).toBe(false);
  });

  it('with a key: creates under the opaque name, required or not', () => {
    _setSessionBranchKeyForTest(KEY);
    const opaque = `api-session/${sessionBranchSegment(EMAIL_ID)}`;
    expect(sessionBranchCreatableName('api-session/', EMAIL_ID, 'jane-doe-example-com', REQUIRED)).toBe(opaque);
    expect(sessionBranchCreatableName('api-session/', EMAIL_ID, 'jane-doe-example-com', {})).toBe(opaque);
  });

  it('required and no key: refuses to create (null) and WARNs; finding an existing legacy branch is still offered', () => {
    expect(sessionBranchCreatableName('api-session/', EMAIL_ID, 'jane-doe-example-com', REQUIRED)).toBeNull();
    expect(warn.mock.calls.some((c) => /refusing to create/.test(String(c[1])))).toBe(true);
    expect(sessionBranchNameCandidates('api-session/', EMAIL_ID, 'jane-doe-example-com')).toEqual(['api-session/jane-doe-example-com']);
  });

  it('not required and no key: the legacy name, as before the switch', () => {
    expect(sessionBranchCreatableName('api-session/', EMAIL_ID, 'jane-doe-example-com', {})).toBe('api-session/jane-doe-example-com');
  });
});

describe('t/910 step 1b: retry and reload', () => {
  const noSleep = async () => {};

  it('a transient vault read failure at boot is retried, and the key loads on a later attempt', async () => {
    let n = 0;
    const reader = vi.fn(async () => { n++; if (n < 3) throw Object.assign(new Error('blip'), { statusCode: 503 }); return KEY.toString('base64'); });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(true);
    expect(reader).toHaveBeenCalledTimes(3);
    expect(sessionBranchSegment(EMAIL_ID)).toMatch(/^s[0-9a-f]{20}$/);
  });

  it('a missing secret is not retried at boot (it is configuration, not a blip)', async () => {
    const reader = vi.fn(async () => null);
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it('after a failed boot, reloadSessionBranchKeyIfMissing re-attempts, at most once per interval', async () => {
    let ok = false;
    const reader = vi.fn(async () => { if (!ok) throw Object.assign(new Error('down'), { statusCode: 503 }); return KEY.toString('base64'); });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    const calls = reader.mock.calls.length;
    ok = true;
    expect(await reloadSessionBranchKeyIfMissing(Date.now())).toBe(false); // inside the interval: no new attempt
    expect(reader.mock.calls.length).toBe(calls);
    expect(await reloadSessionBranchKeyIfMissing(Date.now() + SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS)).toBe(true);
    expect(reader.mock.calls.length).toBe(calls + 1);
    expect(sessionBranchSegment(EMAIL_ID)).toMatch(/^s[0-9a-f]{20}$/);
  });

  it('reload does nothing before any boot load, and nothing once a key is loaded', async () => {
    expect(await reloadSessionBranchKeyIfMissing(Date.now() + 10 * SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS)).toBe(false);
    _setSessionBranchKeyForTest(KEY);
    expect(await reloadSessionBranchKeyIfMissing()).toBe(true);
  });
});

describe('t/910 (Quality #5715): not hosted means no vault read even when a vault URL is set', () => {
  it('with AZURE_KEYVAULT_URL but no CONTAINER_APP_NAME, the reader is never called and naming stays legacy', async () => {
    const reader = vi.fn(async () => KEY.toString('base64'));
    expect(await loadSessionBranchKey({ AZURE_KEYVAULT_URL: 'https://kv.example/' }, reader, async () => {})).toBe(false);
    expect(reader).not.toHaveBeenCalled();
    expect(sessionBranchSegment(EMAIL_ID)).toBeNull();
  });
});

// SO p/298#36: one shared in-flight reload, and a bounded vault read.
describe('t/910 (SO p/298#36): shared reload and read timeout', () => {
  const noSleep = async () => {};
  const down = () => Object.assign(new Error('down'), { statusCode: 503 });

  it('concurrent reloads share one vault read, and every caller sees the result (no spurious not-due)', async () => {
    let calls = 0;
    let release!: (v: string | null) => void;
    const gate = new Promise<string | null>((r) => { release = r; });
    // boot makes 3 attempts (1 + 2 retries) and all fail; the 4th call is the reload, which waits on the gate
    const reader = vi.fn(async () => { calls++; if (calls <= 3) throw down(); return gate; });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    expect(calls).toBe(3);
    const at = Date.now() + SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS;
    const a = reloadSessionBranchKeyIfMissing(at);
    const b = reloadSessionBranchKeyIfMissing(at + 1);       // arrives mid-read, inside the interval of the first
    const c = reloadSessionBranchKeyIfMissing(at + 2);
    release(KEY.toString('base64'));
    expect(await Promise.all([a, b, c])).toEqual([true, true, true]);
    expect(calls).toBe(4);                                    // exactly one reload read, shared
  });

  it('a vault read that never answers times out as a FAILED read (retried), not as a missing secret', async () => {
    _setSessionBranchKeyReadTimeoutForTest(20);
    let calls = 0;
    const reader = vi.fn(() => { calls++; return calls < 3 ? new Promise<string | null>(() => {}) : Promise.resolve(KEY.toString('base64')); });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(true);   // two hung reads time out and are retried
    expect(calls).toBe(3);
    expect(warn.mock.calls.some((c) => (c[0] as { err?: string })?.err === 'SessionBranchKeyReadTimeout')).toBe(true);
  });

  it('a read that keeps hanging gives up (boot false) without throwing, and the key stays unset', async () => {
    _setSessionBranchKeyReadTimeoutForTest(10);
    const reader = vi.fn(() => new Promise<string | null>(() => {}));
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    expect(reader).toHaveBeenCalledTimes(3);
    expect(sessionBranchSegment(EMAIL_ID)).toBeNull();
  });
});

// Quality on #5720: three survivors, now pinned.
describe('t/910 (Quality #5720): decode path, reload throttle, and a boot load starts clean', () => {
  const noSleep = async () => {};

  it('the base64 decode path is pinned: a base64-stored key gives the known-answer segment (a broken decode would rename every branch)', async () => {
    const stored = Buffer.alloc(32, 7).toString('base64');
    expect(await loadSessionBranchKey(HOSTED, async () => stored, noSleep)).toBe(true);
    expect(sessionBranchSegment('user-1')).toBe('s891277c5885455c68aa8');
  });

  it('a failed reload still counts as an attempt: a second reload inside the interval makes no new vault read', async () => {
    const reader = vi.fn(async () => { throw Object.assign(new Error('down'), { statusCode: 503 }); });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    const base = reader.mock.calls.length;
    const at = Date.now() + SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS;
    expect(await reloadSessionBranchKeyIfMissing(at)).toBe(false);           // due: one attempt, which fails
    expect(reader.mock.calls.length).toBe(base + 1);
    expect(await reloadSessionBranchKeyIfMissing(at + 1_000)).toBe(false);   // inside the interval: no new read
    expect(reader.mock.calls.length).toBe(base + 1);
  });

  it('a boot load starts with no key: a previously loaded key does not survive a boot whose read fails', async () => {
    _setSessionBranchKeyForTest(KEY);
    expect(sessionBranchSegment(EMAIL_ID)).not.toBeNull();
    const reader = vi.fn(async () => { throw Object.assign(new Error('down'), { statusCode: 503 }); });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    expect(sessionBranchSegment(EMAIL_ID)).toBeNull();
  });
});

// Quality on #5724: the in-flight guard must clear, the timer must be cleared, and the boot stamp throttles the reload.
describe('t/910 (Quality #5724): a failed reload does not wedge the replica', () => {
  const noSleep = async () => {};
  const down = () => Object.assign(new Error('down'), { statusCode: 503 });

  it('boot fails, a reload at +interval fails, then the vault recovers: a reload at +2*interval loads the key', async () => {
    let ok = false;
    const reader = vi.fn(async () => { if (!ok) throw down(); return KEY.toString('base64'); });
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    const t0 = Date.now();
    expect(await reloadSessionBranchKeyIfMissing(t0 + SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS)).toBe(false); // a failed reload
    ok = true;
    // if the in-flight promise were left in place, this would return the stale false and never retry
    expect(await reloadSessionBranchKeyIfMissing(t0 + 2 * SESSION_BRANCH_KEY_RELOAD_INTERVAL_MS + 1)).toBe(true);
    expect(sessionBranchSegment(EMAIL_ID)).toMatch(/^s[0-9a-f]{20}$/);
  });

  it('a read that finishes in time leaves no pending timer behind', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(await loadSessionBranchKey(HOSTED, async () => KEY.toString('base64'), noSleep)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a boot that finds the secret missing still stamps the attempt: a reload straight after makes no new read', async () => {
    const reader = vi.fn(async () => null);
    expect(await loadSessionBranchKey(HOSTED, reader, noSleep)).toBe(false);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(await reloadSessionBranchKeyIfMissing(Date.now())).toBe(false);
    expect(reader).toHaveBeenCalledTimes(1);
  });
});
