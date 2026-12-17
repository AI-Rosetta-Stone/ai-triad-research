// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2457 (characterization before the extraction): what loadAuthorizedUsers and the proxy-tiers loader accept, return,
// log and record TODAY, so the pure parsers that replace their inline JSON.parse keep it byte for byte. Pinned: the files
// each loader accepts (including the shapes it accepts only because nothing checks them), the value it returns, the log
// line and its fields, and the flight-recorder event with the native error text for every file it refuses.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => {
  const calls: Array<{ logger: string; level: string; fields: Record<string, unknown>; msg: string }> = [];
  const mk = (logger: string) => Object.fromEntries(['info', 'warn', 'error', 'debug'].map((level) => [
    level, (fields: Record<string, unknown>, msg: string) => { calls.push({ logger, level, fields, msg }); },
  ]));
  return { calls, records: [] as Array<Record<string, unknown>>, mk };
});
vi.mock('../logger.js', () => ({ log: { server: h.mk('server'), api: h.mk('api'), ai: h.mk('ai'), auth: h.mk('auth'), security: h.mk('security') } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { h.records.push(r); } }) }));

const ENV = ['AI_TRIAD_DATA_ROOT', 'AI_TRIAD_STATE_ROOT', 'FREE_TIER_GEMINI_KEY'];
const saved: Record<string, string | undefined> = {};
let stateRoot: string;

const writeRaw = (name: string, text: string) => fs.writeFileSync(path.join(stateRoot, name), text);
const nativeError = (text: string): Error => { try { const d = JSON.parse(text) as { users: { length: number } }; void d.users.length; } catch (e) { return e as Error; } throw new Error('no error'); };

beforeEach(() => {
  for (const n of ENV) { saved[n] = process.env[n]; delete process.env[n]; }
  stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2457-state-'));
  process.env.AI_TRIAD_DATA_ROOT = stateRoot;
  process.env.AI_TRIAD_STATE_ROOT = stateRoot;
  h.calls.length = 0;
  h.records.length = 0;
  vi.resetModules();
});
afterEach(() => {
  for (const n of ENV) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  fs.rmSync(stateRoot, { recursive: true, force: true });
});

describe('loadAuthorizedUsers: what it accepts and returns', () => {
  it('returns the parsed file as is (extra keys kept) and logs the count and path', async () => {
    const file = { users: [{ name: 'a', github: 'a' }, { name: 'b', emails: ['b@x.org'] }], note: 'kept' };
    writeRaw('authorized-users.json', JSON.stringify(file));
    const { loadAuthorizedUsers } = await import('../authorizedUsers.js');
    expect(loadAuthorizedUsers()).toEqual(file);
    expect(h.calls).toEqual([{ logger: 'auth', level: 'info', fields: { count: 2, path: path.join(stateRoot, 'authorized-users.json') }, msg: 'Loaded authorized users' }]);
    expect(h.records).toEqual([]);
  });

  it('an empty list is a valid file with count 0', async () => {
    writeRaw('authorized-users.json', '{"users":[]}');
    const { loadAuthorizedUsers } = await import('../authorizedUsers.js');
    expect(loadAuthorizedUsers()).toEqual({ users: [] });
    expect(h.calls[0].fields.count).toBe(0);
  });

  it('accepts any non-null users value today (nothing checks the shape): a string logs its length, a number logs undefined', async () => {
    const { loadAuthorizedUsers } = await import('../authorizedUsers.js');
    writeRaw('authorized-users.json', '{"users":"abc"}');
    expect(loadAuthorizedUsers()).toEqual({ users: 'abc' });
    writeRaw('authorized-users.json', '{"users":5}');
    expect(loadAuthorizedUsers()).toEqual({ users: 5 });
    expect(h.calls.map((c) => c.fields.count)).toEqual([3, undefined]);
    expect(h.records).toEqual([]);
  });

  it('no file: null, and nothing is logged or recorded', async () => {
    const { loadAuthorizedUsers } = await import('../authorizedUsers.js');
    expect(loadAuthorizedUsers()).toBeNull();
    expect(h.calls).toEqual([]);
    expect(h.records).toEqual([]);
  });
});

describe('loadAuthorizedUsers: every refused file is null, one error record with the native error, and one error log', () => {
  for (const [what, text, name] of [
    ['not JSON', '{"users": [', 'SyntaxError'],
    ['JSON null', 'null', 'TypeError'],
    ['an array', '[]', 'TypeError'],
    ['no users key', '{}', 'TypeError'],
    ['users null', '{"users":null}', 'TypeError'],
    ['a bare number', '7', 'TypeError'],
  ] as const) {
    it(`${what}`, async () => {
      writeRaw('authorized-users.json', text);
      const { loadAuthorizedUsers } = await import('../authorizedUsers.js');
      expect(loadAuthorizedUsers()).toBeNull();
      const expected = nativeError(text);
      expect(expected.name).toBe(name);
      expect(h.records).toEqual([{
        type: 'system.error', component: 'server', level: 'error', message: 'Operation failed',
        error: { name, message: String(expected), stack: expect.any(String) },
      }]);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]).toMatchObject({ logger: 'auth', level: 'error', msg: 'Failed to parse authorized users file', fields: { path: path.join(stateRoot, 'authorized-users.json') } });
      expect(String(h.calls[0].fields.err)).toBe(String(expected));
    });
  }
});

describe('proxy-tiers loader (through resolveTier): what it accepts', () => {
  it('a per-user tier and its overrides are used', async () => {
    writeRaw('proxy-tiers.json', JSON.stringify({ users: [{ name: 'alice', github: 'alice', tier: 'platform', overrides: { requestsPerMinute: 7 } }] }));
    const { resolveTier } = await import('../ai/proxyTiers.js');
    const t = resolveTier('alice', 'github');
    expect(t.level).toBe('platform');
    expect(t.limits.requestsPerMinute).toBe(7);
    expect(h.calls.filter((c) => c.level !== 'debug')).toEqual([]);
    expect(h.calls.find((c) => c.msg === 'Loaded tier entries')).toEqual({ logger: 'server', level: 'debug', fields: { count: 1, path: path.join(stateRoot, 'proxy-tiers.json') }, msg: 'Loaded tier entries' });
  });

  it('a file `defaults` replaces that tier\'s whole default, and the other tiers keep theirs', async () => {
    writeRaw('proxy-tiers.json', JSON.stringify({ defaults: { byok: { requestsPerMinute: 1, tokensPerDay: 2, allowedBackends: ['x'] } }, users: [] }));
    const { resolveTier } = await import('../ai/proxyTiers.js');
    expect(resolveTier('bob', 'github')).toMatchObject({ level: 'byok', limits: { requestsPerMinute: 1, tokensPerDay: 2 }, allowedBackends: ['x'] });
    const anon = resolveTier('_local', 'github');
    expect(anon.level).toBe('anonymous');
    expect(anon.allowedBackends).not.toEqual(['x']);
  });

  it('accepts a bare JSON number today: no users, the built-in defaults, count 0', async () => {
    writeRaw('proxy-tiers.json', '5');
    const { resolveTier } = await import('../ai/proxyTiers.js');
    expect(resolveTier('bob', 'github').level).toBe('byok');
    expect(h.calls.find((c) => c.msg === 'Loaded tier entries')?.fields.count).toBe(0);
    expect(h.records).toEqual([]);
  });

  it('after the cache TTL, an unchanged file is not re-read (the cached config is used, nothing logged); a changed file is', async () => {
    const p = path.join(stateRoot, 'proxy-tiers.json');
    writeRaw('proxy-tiers.json', JSON.stringify({ users: [{ name: 'alice', github: 'alice', tier: 'platform' }] }));
    fs.utimesSync(p, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000_000_000);
    try {
      const { resolveTier } = await import('../ai/proxyTiers.js');
      expect(resolveTier('alice', 'github').level).toBe('platform');
      now.mockReturnValue(2_000_000_000_000 + 3_600_000);
      expect(resolveTier('alice', 'github').level).toBe('platform');
      expect(h.calls.filter((c) => c.msg === 'Loaded tier entries')).toHaveLength(1);
      writeRaw('proxy-tiers.json', JSON.stringify({ users: [{ name: 'alice', github: 'alice', tier: 'byok' }, { name: 'bob', tier: 'platform' }] }));
      fs.utimesSync(p, new Date(1_700_000_100_000), new Date(1_700_000_100_000));
      now.mockReturnValue(2_000_000_000_000 + 7_200_000);
      expect(resolveTier('alice', 'github').level).toBe('byok');
      expect(h.calls.filter((c) => c.msg === 'Loaded tier entries').map((c) => c.fields.count)).toEqual([1, 2]);
      expect(h.calls.filter((c) => c.level !== 'debug')).toEqual([]);
      expect(h.records).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });

  it('no file: the built-in defaults, and nothing is logged or recorded', async () => {
    const { resolveTier } = await import('../ai/proxyTiers.js');
    expect(resolveTier('alice', 'github').level).toBe('byok');
    expect(h.calls).toEqual([]);
    expect(h.records).toEqual([]);
  });
});

describe('proxy-tiers loader: a refused file is the defaults, one WARN and one warn record with the native error', () => {
  for (const [what, text, name] of [['not JSON', '{"users": [', 'SyntaxError'], ['JSON null', 'null', 'TypeError']] as const) {
    it(`${what}`, async () => {
      writeRaw('proxy-tiers.json', text);
      const { resolveTier } = await import('../ai/proxyTiers.js');
      expect(resolveTier('alice', 'github').level).toBe('byok');
      let expected: Error;
      try { const d = JSON.parse(text) as { defaults: unknown }; void d.defaults; throw new Error('no error'); } catch (e) { expected = e as Error; }
      expect(expected.name).toBe(name);
      const p = path.join(stateRoot, 'proxy-tiers.json');
      expect(h.calls).toEqual([{
        logger: 'server', level: 'warn', fields: { component: 'proxy-tiers', path: p, err: expected.message },
        msg: 'Tier config unreadable — falling back to DEFAULT_CONFIG (all users get anonymous limits)',
      }]);
      expect(h.records).toEqual([{
        type: 'system.error', component: 'proxy-tiers', level: 'warn', message: 'Tier config load failed — using DEFAULT_CONFIG',
        data: { path: p }, error: { name, message: String(expected), stack: expect.any(String) },
      }]);
    });
  }
});
