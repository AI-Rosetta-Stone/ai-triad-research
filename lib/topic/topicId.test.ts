// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2167 (K1): assertTopicId and topicKey, with Security's bad-id table (t/2155#4 item 2, p/232#73) and the shared manifest vectors.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { RESERVED_TOPIC_IDS, SITE_WIDE_TOPIC, assertTopicId, isTopicId, topicKey } from './topicId.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
interface Vector { name: string; manifest: { topic?: { id?: unknown } }; valid: boolean; errorPath?: string }
const vectors = (JSON.parse(fs.readFileSync(path.join(HERE, '__fixtures__', 'topic-manifest-cases.json'), 'utf-8')) as { cases: Vector[] }).cases;

const DEVICE = ['con', 'prn', 'aux', 'nul', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`])];

describe('assertTopicId', () => {
  it.each(['ai-policy', 'energy-policy', 'energy', 'abc', 'a1b', `a${'b'.repeat(38)}c`, 'ai--policy', 'com10', 'console', 'apis', 'shared', 'xcon'])('accepts %s', (id) => {
    expect(assertTopicId(id)).toBe(id);
    expect(isTopicId(id)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['empty', ''], ['one character', 'a'], ['two characters', 'ab'], ['41 characters', `a${'b'.repeat(39)}c`],
    ['a capital', 'AI-policy'], ['all capitals', 'AI'], ['a leading digit', '1ai'], ['a leading hyphen', '-ai'], ['a trailing hyphen', 'ai-'],
    ['a trailing line feed', 'ai-policy\n'], ['a trailing carriage return', 'ai-policy\r'], ['a trailing space', 'ai-policy '], ['a leading space', ' ai-policy'],
    ['a trailing dot', 'ai-policy.'], ['a dot inside', 'ai.policy'], ['a slash', 'ai/policy'], ['a backslash', 'ai\\policy'], ['a colon', 'ai:policy'],
    ['dot dot', '..'], ['a parent segment', '../x'], ['an encoded dot', '%2e%2e'], ['an encoded slash', 'ai%2fpolicy'], ['an encoded dot inside', 'ai%2epolicy'],
    ['an underscore', 'ai_policy'], ['__proto__', '__proto__'], ['a null byte', 'ai\u0000'], ['a Unicode look-alike', 'аi-policy'], ['a full-width letter', 'ａi-policy'],
    ['a number', 7], ['null', null], ['undefined', undefined], ['an object', { toString: () => 'ai-policy' }], ['an array', ['ai-policy']],
  ])('refuses %s', (_name, id) => {
    expect(() => assertTopicId(id)).toThrow(ActionableError);
    try { assertTopicId(id); } catch (e) { expect((e as ActionableError).code).toBe('topic_id_invalid'); }
    expect(isTopicId(id)).toBe(false);
  });

  it.each(DEVICE)('refuses the Windows device name %s, in either case', (name) => {
    expect(() => assertTopicId(name)).toThrow(/device name/);
    expect(() => assertTopicId(name.toUpperCase())).toThrow(ActionableError);
  });

  it.each(['t', 'api', 'share', 'public', 'auth', 'health', 'readyz', 'assets', 'static', 'constructor', 'prototype'])('refuses the reserved name %s', (name) => {
    expect(() => assertTopicId(name)).toThrow(ActionableError);
    expect(RESERVED_TOPIC_IDS).toContain(name);
  });

  it('echoes exactly the first 60 characters of a hostile id, no more', () => {
    try { assertTopicId('X'.repeat(100)); expect.unreachable(); } catch (e) {
      const problem = (e as ActionableError).problem;
      expect(problem).toContain('X'.repeat(60));
      expect(problem).not.toContain('X'.repeat(61));
    }
  });

  it('never echoes more than 60 characters of a hostile id', () => {
    try { assertTopicId(`${'x'.repeat(5000)}/`); expect.unreachable(); } catch (e) { expect((e as ActionableError).message.length).toBeLessThan(1500); }
  });

  it('a topic id that is the name of an Object.prototype member never reaches one: the lookups the helper supports are Maps', () => {
    for (const name of Object.getOwnPropertyNames(Object.prototype)) if (/^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(name)) expect(isTopicId(name), name).toBe(false);
  });
});

describe('assertTopicId on the shared manifest vectors', () => {
  const ids = vectors.filter((v) => v.valid || v.errorPath === 'topic.id');
  it('every valid manifest in the shared vectors has a topic id the helper accepts', () => {
    const valid = vectors.filter((v) => v.valid);
    expect(valid.length).toBeGreaterThan(8);
    for (const v of valid) expect(isTopicId(v.manifest.topic?.id), v.name).toBe(true);
  });
  it('every vector that the manifest refuses at topic.id is a topic id the helper refuses too', () => {
    const bad = ids.filter((v) => !v.valid);
    expect(bad.length).toBeGreaterThanOrEqual(4);
    for (const v of bad) expect(isTopicId(v.manifest.topic?.id), v.name).toBe(false);
  });
});

describe('topicKey', () => {
  it('is <id>/<part>/<part>, and <id>/ with no parts', () => {
    expect(topicKey('ai-policy', 'cache', 'nodes.json')).toBe('ai-policy/cache/nodes.json');
    expect(topicKey('ai-policy')).toBe('ai-policy/');
  });

  it('two ids where one is a prefix of the other never give keys where one starts with the whole of the other', () => {
    const shortKeys = [topicKey('energy'), topicKey('energy', 'a'), topicKey('energy', 'x-policy')];
    const longKeys = [topicKey('energy-policy'), topicKey('energy-policy', 'a'), topicKey('energy-policy', 'x')];
    for (const s of shortKeys) for (const l of longKeys) {
      expect(l.startsWith(s), `${l} starts with ${s}`).toBe(false);
      expect(s.startsWith(l), `${s} starts with ${l}`).toBe(false);
    }
  });

  it('the topic segment of a key is the first segment, never holding / .. : or a device name', () => {
    for (const id of ['energy', 'ai-policy', 'energy-policy']) {
      const first = topicKey(id, 'a').split('/')[0];
      expect(first).toBe(id);
      expect(first).not.toMatch(/[/:\\]|\.\./);
    }
    for (const d of DEVICE) expect(() => topicKey(d, 'a')).toThrow(ActionableError);
  });

  it('refuses a bad id before it looks at the parts', () => {
    expect(() => topicKey('AI', 'a')).toThrow(expect.objectContaining({ code: 'topic_id_invalid' }));
    expect(() => topicKey('../x', 'a')).toThrow(expect.objectContaining({ code: 'topic_id_invalid' }));
    expect(() => topicKey(undefined, 'a')).toThrow(expect.objectContaining({ code: 'topic_id_invalid' }));
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', 'a:b', '../a', 'a/..', '/a', 'a/', 'a..b', 'a.', '.a', '-a', 'a b', 'a\n', 'con', 'NUL', 'com1', 'a%2fb', 'a\u0000', 'x'.repeat(129)])(
    'refuses the key part %j', (part) => { expect(() => topicKey('ai-policy', part)).toThrow(expect.objectContaining({ code: 'topic_key_part_invalid' })); });

  it.each(['cache', 'nodes.json', 'a-b_c', 'v1.2.3', 'x'.repeat(128), 'console', 'com10'])('accepts the key part %s', (part) => {
    expect(topicKey('ai-policy', part)).toBe(`ai-policy/${part}`);
  });

  it('a part that is not a string is refused', () => {
    expect(() => topicKey('ai-policy', 7 as unknown as string)).toThrow(ActionableError);
    expect(() => topicKey('ai-policy', undefined as unknown as string)).toThrow(ActionableError);
  });
});

describe('SITE_WIDE_TOPIC (t/2177 S3-2)', () => {
  it('is the one string "*", exported from both entries, and is never a topic id', async () => {
    expect(SITE_WIDE_TOPIC).toBe('*');
    expect(isTopicId(SITE_WIDE_TOPIC)).toBe(false);
    expect(() => assertTopicId(SITE_WIDE_TOPIC)).toThrow(expect.objectContaining({ code: 'topic_id_invalid' }));
    expect(RESERVED_TOPIC_IDS).not.toContain(SITE_WIDE_TOPIC);
    expect((await import('./browser.js')).SITE_WIDE_TOPIC).toBe(SITE_WIDE_TOPIC);
    expect((await import('./index.js')).SITE_WIDE_TOPIC).toBe(SITE_WIDE_TOPIC);
  });
});
