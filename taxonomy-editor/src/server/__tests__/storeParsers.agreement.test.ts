// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2457 (t/2456): the pure parsers the operator validator calls agree with the server's loaders. For each store, every file in
// a set of good and bad ones is read by the loader (from a state root) and checked by the parser (from its text): the parser
// says ok exactly when the loader accepts the file, and its `entries` is the loader's count.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ debug: [] as Array<Record<string, unknown>> }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: (f: Record<string, unknown>) => { h.debug.push(f); } });
  return { log: { server: l(), api: l(), ai: l(), auth: l(), security: l() } };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const ENV = ['AI_TRIAD_DATA_ROOT', 'AI_TRIAD_STATE_ROOT', 'FREE_TIER_GEMINI_KEY'];
const saved: Record<string, string | undefined> = {};
let stateRoot: string;
const writeRaw = (name: string, text: string) => fs.writeFileSync(path.join(stateRoot, name), text);

beforeEach(() => {
  for (const n of ENV) { saved[n] = process.env[n]; delete process.env[n]; }
  stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't2457-agree-'));
  process.env.AI_TRIAD_DATA_ROOT = stateRoot;
  process.env.AI_TRIAD_STATE_ROOT = stateRoot;
  h.debug.length = 0;
  vi.resetModules();
});
afterEach(() => {
  for (const n of ENV) { if (saved[n] === undefined) delete process.env[n]; else process.env[n] = saved[n]; }
  fs.rmSync(stateRoot, { recursive: true, force: true });
});

const AUTH_FILES: Array<[string, string, false | number, string?]> = [
  ['two users', JSON.stringify({ users: [{ name: 'a' }, { name: 'b', github: 'b' }] }), 2],
  ['no users', '{"users":[]}', 0],
  ['extra keys', '{"users":[{"name":"a"}],"note":1}', 1],
  ['users a string (accepted, not an array)', '{"users":"abc"}', 0],
  ['not JSON', '{"users": [', false, 'not-json'],
  ['empty text', '', false, 'not-json'],
  ['JSON null', 'null', false, 'shape'],
  ['an array', '[]', false, 'shape'],
  ['no users key', '{}', false, 'shape'],
  ['users null', '{"users":null}', false, 'shape'],
];

describe('parseAuthorizedUsers agrees with loadAuthorizedUsers', () => {
  for (const [what, text, entries, code] of AUTH_FILES) {
    it(what, async () => {
      writeRaw('authorized-users.json', text);
      const { loadAuthorizedUsers, parseAuthorizedUsers } = await import('../authorizedUsers.js');
      const loaded = loadAuthorizedUsers();
      const parsed = parseAuthorizedUsers(text);
      expect(parsed.ok).toBe(loaded !== null);
      if (entries === false) {
        expect(parsed).toEqual({ ok: false, code });
      } else {
        expect(parsed).toEqual({ ok: true, entries });
        if (Array.isArray(loaded?.users)) expect(loaded.users).toHaveLength(entries);
      }
    });
  }
});

const TIER_FILES: Array<[string, string, false | number, string?]> = [
  ['one user', JSON.stringify({ users: [{ name: 'alice', tier: 'platform' }] }), 1],
  ['defaults only', JSON.stringify({ defaults: { byok: { requestsPerMinute: 1, tokensPerDay: 2, allowedBackends: [] } } }), 0],
  ['empty object', '{}', 0],
  ['a bare number (accepted)', '5', 0],
  ['not JSON', '{"users": [', false, 'not-json'],
  ['JSON null', 'null', false, 'shape'],
];

describe('parseProxyTiers agrees with the proxy-tiers loader', () => {
  for (const [what, text, entries, code] of TIER_FILES) {
    it(what, async () => {
      writeRaw('proxy-tiers.json', text);
      const { resolveTier, parseProxyTiers } = await import('../ai/proxyTiers.js');
      resolveTier('someone', 'github');
      const loaded = h.debug.find((f) => f.path === path.join(stateRoot, 'proxy-tiers.json'));
      const parsed = parseProxyTiers(text);
      expect(parsed.ok).toBe(loaded !== undefined);
      if (entries === false) expect(parsed).toEqual({ ok: false, code });
      else { expect(parsed).toEqual({ ok: true, entries }); expect(loaded?.count).toBe(entries); }
    });
  }
});

it('parseProxyTiers: a non-array `users` is accepted as the loader accepts it, and counted as 0 entries (documented)', async () => {
  const { parseProxyTiers } = await import('../ai/proxyTiers.js');
  expect(parseProxyTiers('{"users":"abc"}')).toEqual({ ok: true, entries: 0 });
  expect(parseProxyTiers('{"users":[{"name":"a"},{"name":"b"},{"name":"c"}]}')).toEqual({ ok: true, entries: 3 });
});

describe('parseRoleRecords agrees with loadRoleRecords', () => {
  const TOPICS = ['ai-policy', 'climate'];
  const rec = (person: string, topic: string, role: string) => ({ person, topic, role });
  const file = (records: unknown[], version = 1) => JSON.stringify({ version, records });
  const FILES: Array<[string, string, false | { kept: number; upper: number }, string?]> = [
    ['valid records', file([rec('github:alice', 'ai-policy', 'admin'), rec('github:bob', 'climate', 'read-only')]), { kept: 2, upper: 2 }],
    ['drops by reason and a duplicate', file([
      rec('github:alice', 'ai-policy', 'admin'), rec('github:alice', 'ai-policy', 'admin'), rec('nocolon', 'ai-policy', 'admin'),
      rec('github:carol', 'unknown-topic', 'admin'), rec('github:dan', 'ai-policy', 'emperor'), rec('github:eve', 'ai-policy', 'tier:gold'),
      { person: 'github:x', topic: 'ai-policy', role: 'admin', extra: 1 },
    ]), { kept: 1, upper: 2 }],
    ['no records', file([]), { kept: 0, upper: 0 }],
    ['not JSON', '{"version":1,"records":[', false, 'not-json'],
    ['wrong version', file([], 2), false, 'shape'],
    ['records not an array', JSON.stringify({ version: 1, records: {} }), false, 'shape'],
    ['top level an array', '[]', false, 'shape'],
    ['over the record cap', file(Array.from({ length: 5001 }, () => ({}))), false, 'too-many'],
    ['over the size cap', JSON.stringify({ version: 1, records: [], pad: 'x'.repeat(256 * 1024) }), false, 'too-large'],
  ];
  for (const [what, text, expected, code] of FILES) {
    it(what, async () => {
      writeRaw('role-records.json', text);
      const { loadRoleRecords, parseRoleRecords } = await import('../roleRecords.js');
      const loaded = loadRoleRecords({ stateRoot, topicIds: TOPICS });
      const withTopics = parseRoleRecords(text, { topicIds: TOPICS });
      const without = parseRoleRecords(text);
      expect(withTopics.ok).toBe(!loaded.refused);
      expect(without.ok).toBe(!loaded.refused);
      if (expected === false) {
        expect(withTopics).toEqual({ ok: false, code });
        expect(without).toEqual({ ok: false, code });
      } else {
        expect(loaded.records).toHaveLength(expected.kept);
        // dropped and duplicates (Security p/382#13) are the loader's own counts; without topics, nothing is dropped for its topic.
        expect(withTopics).toEqual({ ok: true, entries: expected.kept, topicChecked: true, dropped: loaded.dropped, duplicates: loaded.duplicates });
        expect(without).toEqual({ ok: true, entries: expected.upper, topicChecked: false, dropped: { ...loaded.dropped, topic: 0 }, duplicates: loaded.duplicates });
      }
    });
  }

  it('tierNames is honoured the same way the loader honours it', async () => {
    const text = file([rec('github:eve', 'ai-policy', 'tier:gold')]);
    writeRaw('role-records.json', text);
    const { loadRoleRecords, parseRoleRecords } = await import('../roleRecords.js');
    expect(loadRoleRecords({ stateRoot, topicIds: TOPICS, tierNames: ['gold'] }).records).toHaveLength(1);
    expect(parseRoleRecords(text, { topicIds: TOPICS, tierNames: ['gold'] })).toMatchObject({ ok: true, entries: 1, topicChecked: true, dropped: { tier: 0 } });
    expect(parseRoleRecords(text, { topicIds: TOPICS })).toMatchObject({ ok: true, entries: 0, topicChecked: true, dropped: { tier: 1 } });
  });

  it('a text of exactly the byte cap is read, one byte more is refused (the loader\'s cap)', async () => {
    const { parseRoleRecords, ROLE_RECORDS_MAX_BYTES } = await import('../roleRecords.js');
    const at = file([]).padEnd(ROLE_RECORDS_MAX_BYTES, ' ');
    expect(parseRoleRecords(at)).toMatchObject({ ok: true, entries: 0, topicChecked: false });
    expect(parseRoleRecords(`${at} `)).toEqual({ ok: false, code: 'too-large' });
  });

  it('a text whose bytes are over the cap is refused even when its character count is under it', async () => {
    const { parseRoleRecords, ROLE_RECORDS_MAX_BYTES } = await import('../roleRecords.js');
    const text = JSON.stringify({ version: 1, records: [], pad: 'é'.repeat(Math.ceil(ROLE_RECORDS_MAX_BYTES / 2)) });
    expect(text.length).toBeLessThan(ROLE_RECORDS_MAX_BYTES + 100);
    expect(parseRoleRecords(text)).toEqual({ ok: false, code: 'too-large' });
  });
});
