// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2160 Phase 6 F2: the /t/<id>/ prefix. Security's bad-id table (t/2155#4 item 2) is the test table.

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { parseTopicPrefix, topicIdForRequest, UNKNOWN_TOPIC_BODY } from '../topicPrefix.js';
import { runWithRequestContext, getRequestTopicId } from '../logger.js';

const TOPICS = new Set(['ai-policy', 'energy']);
const registry = { has: (id: string): boolean => TOPICS.has(id) };
const parse = (u: string) => parseTopicPrefix(u, registry);

describe('a valid prefix', () => {
  it('strips it once and keeps the query', () => {
    expect(parse('/t/energy/api/taxonomy/x?a=1&b=2')).toEqual({ kind: 'topic', topicId: 'energy', url: '/api/taxonomy/x?a=1&b=2' });
  });
  it('/t/<id> with nothing after it is the topic home', () => {
    expect(parse('/t/energy')).toEqual({ kind: 'topic', topicId: 'energy', url: '/' });
    expect(parse('/t/energy/')).toEqual({ kind: 'topic', topicId: 'energy', url: '/' });
    expect(parse('/t/energy?x=1')).toEqual({ kind: 'topic', topicId: 'energy', url: '/?x=1' });
  });
  it('public namespaces stay anchored: the stripped path is the ordinary public path', () => {
    expect(parse('/t/energy/api/public/summary')).toMatchObject({ url: '/api/public/summary' });
    expect(parse('/t/energy/share/abc')).toMatchObject({ url: '/share/abc' });
  });
  it('a second prefix is NOT stripped again', () => {
    expect(parse('/t/energy/t/ai-policy/x')).toEqual({ kind: 'topic', topicId: 'energy', url: '/t/ai-policy/x' });
  });
});

describe('no prefix leaves the URL untouched', () => {
  for (const u of ['/', '/api/health', '/t', '/tasks', '/T/energy/x', '/x/t/energy', '/api/t/energy', '/index.html?t=energy', '']) {
    it(JSON.stringify(u), () => expect(parse(u)).toEqual({ kind: 'none', url: u }));
  }
});

describe('every bad id is refused and never the default topic', () => {
  const bad = [
    '/t//x', '/t/', '/t/%2e%2e/x', '/t/%2e/x', '/t/energy%2fx/y', '/t/energy%00/x', '/t/ENERGY/x', '/t/Energy/x', '/t/energy./x', '/t/energy /x',
    '/t/energy%20/x', '/t/e/x', '/t/../x', '/t/./x', '/t/t/x', '/t/api/x', '/t/share/x', '/t/public/x', '/t/constructor/x', '/t/prototype/x',
    '/t/__proto__/x', '/t/tostring/x', '/t/con/x', '/t/nul/x', '/t/aux/x', '/t/unknown-topic/x', '/t/energy\\x', '/t/ener gy/x',
  ];
  for (const u of bad) {
    it(JSON.stringify(u), () => expect(parse(u).kind).toBe('refused'));
  }
  it('an id that passes the pattern but is not on the list is refused', () => {
    expect(parse('/t/solar-power/x').kind).toBe('refused');
  });
  it('a topic id named like an Object.prototype member cannot reach inherited state', () => {
    expect(parse('/t/constructor/x').kind).toBe('refused');
    expect(parse('/t/toString/x').kind).toBe('refused');
  });
});

describe('the pattern check does not depend on the registry', () => {
  it('a registry that claims to hold everything still cannot make a malformed id a topic', () => {
    const hostile = { has: () => true };
    for (const u of ['/t/%2e%2e/x', '/t/ENERGY/x', '/t/constructor/x', '/t/api/x', '/t//x', '/t/e/x']) {
      expect(parseTopicPrefix(u, hostile).kind).toBe('refused');
    }
  });
});

describe('what is left after the prefix cannot read as a host', () => {
  for (const u of ['/t/energy//evil.example/api/public', '/t/energy/\\evil.example', '/t/energy//']) {
    it(JSON.stringify(u), () => expect(parse(u).kind).toBe('refused'));
  }
  it('a dot segment is left for the router, exactly as for an unprefixed path', () => {
    expect(parse('/t/energy/api/public/../admin')).toEqual({ kind: 'topic', topicId: 'energy', url: '/api/public/../admin' });
    // The router's normalised path for the stripped URL is the same as for the unprefixed one, so the public allowlist sees /api/admin.
    expect(new URL('/api/public/../admin', 'http://localhost').pathname).toBe('/api/admin');
  });
});

describe('the log text and the response never echo the raw id', () => {
  it('shown is JSON-escaped and cut to 40 characters', () => {
    const r = parse('/t/' + 'a'.repeat(100) + '/x');
    expect(r.kind === 'refused' && r.shown.length).toBeLessThanOrEqual(42);
    const r2 = parse('/t/%0d%0a"x/y');
    expect(r2.kind).toBe('refused');
  });
  it('the response body is fixed', () => {
    expect(UNKNOWN_TOPIC_BODY).toEqual({ error: 'Unknown topic' });
  });
});

describe('the topic of a request', () => {
  it('no prefix means the default topic', () => {
    const none = parse('/api/x');
    if (none.kind === 'refused') throw new Error('unexpected');
    expect(topicIdForRequest(none, 'ai-policy')).toBe('ai-policy');
  });
  it('a prefix names its own topic, not the default', () => {
    const r = parse('/t/energy/api/x');
    if (r.kind === 'refused') throw new Error('unexpected');
    expect(topicIdForRequest(r, 'ai-policy')).toBe('energy');
  });
  it('the prefixed and unprefixed forms of the default topic resolve to the SAME topic id (criterion 9a)', () => {
    const a = parse('/api/x');
    const b = parse('/t/ai-policy/api/x');
    if (a.kind === 'refused' || b.kind === 'refused') throw new Error('unexpected');
    expect(topicIdForRequest(a, 'ai-policy')).toBe(topicIdForRequest(b, 'ai-policy'));
    expect(a.url).toBe(b.kind === 'topic' ? b.url : '');
  });
  it('a header or body field never sets it: the parser takes the URL only', () => {
    expect(parseTopicPrefix.length).toBe(2);
  });
});

describe('getRequestTopicId', () => {
  it('throws outside a request', () => {
    expect(() => getRequestTopicId()).toThrow(/no topic resolution/);
  });
  it('throws inside a request whose topic was not resolved', () => {
    expect(() => runWithRequestContext({ requestId: 'r' }, () => getRequestTopicId())).toThrow(/no topic resolution/);
  });
  it('returns the topic set at the top of the request', () => {
    expect(runWithRequestContext({ requestId: 'r', topicId: 'energy' }, () => getRequestTopicId())).toBe('energy');
  });
});

describe('the wiring in server.ts', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'server.ts'), 'utf-8');
  it('parseTopicPrefix is called exactly twice: handleRequest and the upgrade handler', () => {
    expect(src.match(/parseTopicPrefix\(/g)).toHaveLength(2);
  });
  it('handleRequest strips before anything reads the URL and sets the request topic', () => {
    const body = src.slice(src.indexOf('async function handleRequest('), src.indexOf('async function handleRequestInner('));
    expect(body.indexOf('parseTopicPrefix(')).toBeLessThan(body.indexOf("req.url?.split('?')"));
    expect(body).toContain('topicId: topicIdForRequest(');
  });
  it('both handlers write the stripped URL back to req.url', () => {
    expect(src).toContain('req.url = prefix.url;');
    expect(src).toContain('req.url = wsPrefix.url;');
  });
  it('the upgrade handler strips before the authorization check reads the URL', () => {
    const up = src.slice(src.indexOf("server.on('upgrade'"));
    expect(up.indexOf('parseTopicPrefix(')).toBeLessThan(up.indexOf('isWebSocketAuthorized(req)'));
    expect(up).toContain('404 Not Found');
  });
});
