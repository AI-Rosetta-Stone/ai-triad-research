// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1984 (t/1981): the client facts on the request-completion line. Data minimisation is the point: the raw user-agent, the
// full referrer and the IP never appear in what these functions return.
import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  const server = Object.create(real.log.server); server.warn = warn;
  return { ...real, log: { ...real.log, server } };
});

import { referrerHost, uaClass, uaHash, requestClientFields } from '../requestFingerprint.js';

const FIXED = new Date('2026-12-11T12:00:00Z');
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

describe('referrerHost: the host alone', () => {
  it('keeps only the lowercase hostname, dropping scheme, port, path, query, fragment and credentials', () => {
    expect(referrerHost('https://User:pw@Example.COM:8443/a/b?token=secret#frag')).toBe('example.com');
    expect(referrerHost('http://news.ycombinator.com/item?id=1')).toBe('news.ycombinator.com');
  });
  it.each([undefined, null, '', 'not a url', 'javascript:alert(1)', 5, ['https://a.com'], 'x'.repeat(3000)])('is null for %j', (v) => {
    expect(referrerHost(v)).toBeNull();
  });
  it('is null for a host longer than 100 characters', () => {
    expect(referrerHost(`https://${'a'.repeat(101)}.com/`)).toBeNull();
    expect(referrerHost(`https://${'a'.repeat(60)}.com/`)).toBe(`${'a'.repeat(60)}.com`);
  });
  it.each(['http://10.0.0.5/a', 'https://192.168.1.20:8080/x', 'http://127.0.0.1/', 'http://[::1]/a', 'http://[2001:db8::1]/', 'http://localhost/a', 'https://localhost:3000/', 'http://app.localhost/', 'http://2130706433/', 'http://0x7f.1/'])('is null for the address or local host %s (no client or internal address is logged)', (v) => {
    expect(referrerHost(v)).toBeNull();
  });
  it('still keeps a real host that merely contains digits or the word local', () => {
    expect(referrerHost('https://10x.example/a')).toBe('10x.example');
    expect(referrerHost('https://localhost.example.com/')).toBe('localhost.example.com');
  });
  it('never contains the path or query', () => {
    expect(referrerHost('https://a.example/secret/path?q=pii')).not.toMatch(/secret|pii|\?|\//);
  });
});

describe('uaClass: a coarse class', () => {
  it('a mainstream browser string is a browser', () => { expect(uaClass(CHROME)).toBe('browser'); });
  it.each(['Googlebot/2.1 (+http://www.google.com/bot.html)', 'curl/8.4.0', 'python-requests/2.31', 'AhrefsBot', 'UptimeRobot/2.0', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'HeadlessChrome/120', 'Go-http-client/1.1'])('%s is a bot', (ua) => {
    expect(uaClass(ua)).toBe('bot');
  });
  it.each([undefined, '', '   ', 'SomethingElse/1.0', 42])('%j is unknown', (ua) => { expect(uaClass(ua)).toBe('unknown'); });
});

describe('uaHash: a salted, truncated HMAC, with a salt derived per UTC day', () => {
  const DAY1 = new Date('2026-12-11T00:00:01Z');
  it('is the same within one UTC day and different on the next, for one secret and one user-agent', () => {
    const a = uaHash(CHROME, 'salt-one-1234', DAY1)!;
    expect(uaHash(CHROME, 'salt-one-1234', new Date('2026-12-11T23:59:59Z'))).toBe(a);
    expect(uaHash(CHROME, 'salt-one-1234', new Date('2026-12-12T00:00:00Z'))).not.toBe(a);
  });
  it('matches the derivation HMAC(HMAC(secret, "ua-hash:" + date), user-agent) cut to 12 hex, so replicas agree with no coordination', () => {
    const daily = crypto.createHmac('sha256', 'salt-one-1234').update('ua-hash:2026-12-11').digest('hex');
    expect(uaHash(CHROME, 'salt-one-1234', DAY1)).toBe(crypto.createHmac('sha256', daily).update(CHROME).digest('hex').slice(0, 12));
  });
  it('requestClientFields passes the day through: one day groups, the next day does not', () => {
    process.env.LOG_FINGERPRINT_SALT = 'configured-salt-1';
    const d1 = requestClientFields({ 'user-agent': CHROME }, undefined, DAY1).ua_hash;
    const d1b = requestClientFields({ 'user-agent': CHROME }, undefined, new Date('2026-12-11T20:00:00Z')).ua_hash;
    const d2 = requestClientFields({ 'user-agent': CHROME }, undefined, new Date('2026-12-12T01:00:00Z')).ua_hash;
    delete process.env.LOG_FINGERPRINT_SALT;
    expect(d1).toBe(d1b);
    expect(d2).not.toBe(d1);
  });
  it('is 12 hex characters, stable for one salt and different for another salt or another agent', () => {
    const a = uaHash(CHROME, 'salt-one-1234')!;
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(uaHash(CHROME, 'salt-one-1234')).toBe(a);
    expect(uaHash(CHROME, 'salt-two-5678')).not.toBe(a);
    expect(uaHash(`${CHROME} x`, 'salt-one-1234')).not.toBe(a);
  });
  it('does not contain the user-agent', () => { expect(uaHash(CHROME, 'salt-one-1234')).not.toMatch(/mozilla|chrome/i); });
  it.each([undefined, '', 5])('is null for %j', (v) => { expect(uaHash(v, 'salt-one-1234')).toBeNull(); });
});

describe('requestClientFields: what the log line carries', () => {
  it('has the build, the referrer host, the hash and the class, and nothing that holds the raw user-agent, the full referrer or an address', () => {
    process.env.LOG_FINGERPRINT_SALT = 'configured-salt-1';
    const fields = requestClientFields({ 'user-agent': CHROME, referer: 'https://search.example/results?q=private', 'x-forwarded-for': '203.0.113.9', host: 'app.example' }, 'abc1234');
    delete process.env.LOG_FINGERPRINT_SALT;
    expect(Object.keys(fields).sort()).toEqual(['client_build', 'referrer_host', 'ua_class', 'ua_hash']);
    expect(fields).toMatchObject({ client_build: 'abc1234', referrer_host: 'search.example', ua_class: 'browser' });
    const text = JSON.stringify(fields);
    expect(text).not.toMatch(/Mozilla|Chrome|private|results|203\.0\.113/);
  });
  it('omits the facts that are absent, and says "unknown" for a missing user-agent', () => {
    expect(requestClientFields({}, undefined)).toEqual({ ua_class: 'unknown' });
  });
  it('with no configured salt it uses one per-process salt: stable within the process, one WARN', () => {
    delete process.env.LOG_FINGERPRINT_SALT;
    warn.mockClear();
    const a = requestClientFields({ 'user-agent': CHROME }, undefined, FIXED).ua_hash;
    const b = requestClientFields({ 'user-agent': CHROME }, undefined, FIXED).ua_hash;
    expect(a).toBe(b);
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1);
  });
  it('a configured salt shorter than 8 characters is not used (a guessable salt would make the hash reversible by lookup)', () => {
    process.env.LOG_FINGERPRINT_SALT = 'short';
    const viaFields = requestClientFields({ 'user-agent': CHROME }, undefined, FIXED).ua_hash;
    delete process.env.LOG_FINGERPRINT_SALT;
    expect(viaFields).not.toBe(uaHash(CHROME, 'short', FIXED));
  });
  it('a configured salt of 8 or more characters is used, so the hash matches an explicit HMAC with it', () => {
    process.env.LOG_FINGERPRINT_SALT = 'configured-salt-1';
    const viaFields = requestClientFields({ 'user-agent': CHROME }, undefined, FIXED).ua_hash;
    delete process.env.LOG_FINGERPRINT_SALT;
    expect(viaFields).toBe(uaHash(CHROME, 'configured-salt-1', FIXED));
  });
});
