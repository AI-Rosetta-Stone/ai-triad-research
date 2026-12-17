// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

/** t/2456: the operator validator. One line out, never content; Security's three conditions (t/2456#3) each refuse what the loader would accept. */

import { describe, it, expect } from 'vitest';
import { validateSiteState, verdictLine, runValidator, registryTopicIds } from '../storage/validateSiteStateCli.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';

const TOPIC = BUILTIN_AI_MANIFEST.topic.id;
const rec = (o: Record<string, unknown> = {}) => ({ person: 'github:alice', topic: TOPIC, role: 'admin', ...o });
const roles = (records: unknown[]) => JSON.stringify({ version: 1, records });
const line = (store: 'authorized-users' | 'role-records' | 'proxy-tiers', text: string, ids: string[] | null = [TOPIC]) => verdictLine(validateSiteState(store, text, ids));

describe('authorized-users', () => {
  it('accepts an array of objects with a name; counts them', () => {
    expect(line('authorized-users', JSON.stringify({ users: [{ name: 'a' }, { name: 'b', github: 'b' }] }))).toBe('OK entries=2');
    expect(line('authorized-users', JSON.stringify({ users: [] }))).toBe('OK entries=0');
  });
  it.each([
    ['users is a string (the loader accepts it)', '{"users":"abc"}'],
    ['users is absent', '{}'],
    ['a user without a name', JSON.stringify({ users: [{ github: 'x' }] })],
    ['a user that is a string', JSON.stringify({ users: ['alice'] })],
    ['an empty name', JSON.stringify({ users: [{ name: ' ' }] })],
    ['users holds null', JSON.stringify({ users: [null] })],
  ])('refuses shape: %s', (_n, text) => { expect(line('authorized-users', text)).toBe('REFUSED shape'); });
  it('refuses text that is not JSON, and the top level null', () => {
    expect(line('authorized-users', '{nope')).toBe('REFUSED not-json');
    expect(line('authorized-users', 'null')).toBe('REFUSED shape');
  });
});

describe('proxy-tiers', () => {
  it('accepts an object and counts its users', () => {
    expect(line('proxy-tiers', JSON.stringify({ users: [] }))).toMatch(/^OK entries=\d+$/);
    expect(line('proxy-tiers', '{}')).toMatch(/^OK entries=0$/);
  });
  it.each([['a number (the loader accepts 5)', '5'], ['an array', '[]'], ['a string', '"x"']])('refuses shape: %s', (_n, text) => {
    expect(line('proxy-tiers', text)).toBe('REFUSED shape');
  });
  it('refuses text that is not JSON', () => { expect(line('proxy-tiers', '{')).toBe('REFUSED not-json'); });
});

describe('role-records', () => {
  it('accepts clean records checked against the registry', () => {
    expect(line('role-records', roles([rec(), rec({ person: 'github:bob', role: 'read-only' })]))).toBe('OK entries=2');
  });
  it('refuses any dropped record: an unknown topic, a bad person, a bad role', () => {
    expect(line('role-records', roles([rec(), rec({ topic: 'not-a-topic' })]))).toBe('REFUSED role-dropped');
    expect(line('role-records', roles([rec({ person: 'no colon' })]))).toBe('REFUSED role-dropped');
    expect(line('role-records', roles([rec({ role: 'root' })]))).toBe('REFUSED role-dropped');
  });
  it('refuses a duplicate', () => { expect(line('role-records', roles([rec(), rec()]))).toBe('REFUSED role-duplicate'); });
  it('refuses when the registry ids are unavailable or empty (the topic check never runs silently)', () => {
    expect(line('role-records', roles([rec()]), null)).toBe('REFUSED registry');
    expect(line('role-records', roles([rec()]), [])).toBe('REFUSED registry');
  });
  it('passes the parsers\' own codes through', () => {
    expect(line('role-records', '{nope')).toBe('REFUSED not-json');
    expect(line('role-records', JSON.stringify({ version: 2, records: [] }))).toBe('REFUSED shape');
    expect(line('role-records', 'x'.repeat(2 * 1024 * 1024))).toBe('REFUSED too-large');
  });
});

describe('registryTopicIds', () => {
  it('is the registry the server builds: the built-in topic when SITE_TOPICS is absent', () => { expect(registryTopicIds({})).toEqual([TOPIC]); });
  it('is null when the registry cannot be built (SITE_TOPICS_REQUIRED without SITE_TOPICS)', () => { expect(registryTopicIds({ SITE_TOPICS_REQUIRED: 'true' })).toBeNull(); });
});

describe('runValidator: one line, never content, exit code', () => {
  const files = (m: Record<string, string>) => (p: string) => { if (!(p in m)) throw new Error(`ENOENT secret-path ${p}`); return m[p]!; };
  it('prints OK and exits 0 for a good file', () => {
    expect(runValidator(['--store', 'authorized-users', '--file', 'a.json'], {}, files({ 'a.json': JSON.stringify({ users: [{ name: 'a' }] }) }))).toEqual({ line: 'OK entries=1', code: 0 });
  });
  it('role-records uses the environment\'s registry', () => {
    const t = roles([rec()]);
    expect(runValidator(['--store', 'role-records', '--file', 'r.json'], {}, files({ 'r.json': t })).code).toBe(0);
    expect(runValidator(['--store', 'role-records', '--file', 'r.json'], { SITE_TOPICS_REQUIRED: 'true' }, files({ 'r.json': t }))).toEqual({ line: 'REFUSED registry', code: 1 });
  });
  it('a refusal exits 1 and the line never holds the file\'s content, a path or an error message', () => {
    const secret = 'SECRET-USER-NAME';
    const r = runValidator(['--store', 'authorized-users', '--file', 'a.json'], {}, files({ 'a.json': `{"users":[{"nam":"${secret}"}]}` }));
    expect(r).toEqual({ line: 'REFUSED shape', code: 1 });
    const missing = runValidator(['--store', 'authorized-users', '--file', 'C:/secret/dir/x.json'], {}, files({}));
    expect(missing).toEqual({ line: 'REFUSED unreadable', code: 1 });
    expect(missing.line).not.toMatch(/secret|ENOENT/);
  });
  it.each([[[]], [['--store', 'nope', '--file', 'a']], [['--store', 'proxy-tiers']], [['--store', 'proxy-tiers', '--file', 'a', '--extra']]])('bad arguments %j refuse usage', (argv) => {
    expect(runValidator(argv as string[], {}, files({ a: '{}' }))).toEqual({ line: 'REFUSED usage', code: 1 });
  });
});
