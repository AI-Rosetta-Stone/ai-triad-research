// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/841 (Security p/93#172, SO p/252#102): every per-IP limiter keys on limiterKeyIp(req). An IPv4 address is kept as is;
// an IPv6 client usually owns a whole /64, so its address is masked to that /64 and rotating within it can't escape a
// limit. IPv4-mapped IPv6 keys as the IPv4 address; anything that isn't an IP shares one fixed bucket.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage } from 'http';

const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }));
vi.mock('../logger.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../logger.js')>();
  return { ...orig, log: { ...orig.log, security: { ...orig.log.security, warn: warnMock } } };
});

import { limiterKeyForIp, limiterKeyIp, UNPARSEABLE_IP_KEY, _resetClientIpWarningsForTest } from '../httpKit.js';

beforeEach(() => { warnMock.mockClear(); _resetClientIpWarningsForTest(); });

describe('t/841: limiterKeyForIp', () => {
  it('keeps an IPv4 address unchanged', () => {
    expect(limiterKeyForIp('198.51.100.7')).toBe('198.51.100.7');
    expect(limiterKeyForIp(' 203.0.113.1 ')).toBe('203.0.113.1');
  });

  it('drops a port from IPv4 and from bracketed IPv6', () => {
    expect(limiterKeyForIp('198.51.100.7:51234')).toBe('198.51.100.7');
    expect(limiterKeyForIp('[2001:db8:1:2::5]:443')).toBe('2001:db8:1:2::/64');
  });

  it('two addresses in one /64 share a key, whatever their spelling', () => {
    const a = limiterKeyForIp('2001:db8:1:2::1');
    expect(a).toBe('2001:db8:1:2::/64');
    expect(limiterKeyForIp('2001:0DB8:0001:0002:ffff:eeee:dddd:cccc')).toBe(a);
    expect(limiterKeyForIp('2001:db8:1:2:0:0:0:9')).toBe(a);
  });

  it('different /64s get different keys', () => {
    expect(limiterKeyForIp('2001:db8:1:2::1')).not.toBe(limiterKeyForIp('2001:db8:1:3::1'));
    expect(limiterKeyForIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(limiterKeyForIp('::1')).toBe('0:0:0:0::/64');
  });

  it('drops a zone id', () => {
    expect(limiterKeyForIp('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
  });

  it('an IPv4-mapped IPv6 address keys as its IPv4 address', () => {
    expect(limiterKeyForIp('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(limiterKeyForIp('::FFFF:c633:6407')).toBe('198.51.100.7');
    expect(limiterKeyForIp('0:0:0:0:0:ffff:198.51.100.7')).toBe('198.51.100.7');
  });

  it('a non-IP value maps to the one fixed bucket (never a fresh one) and WARNs once without the value', () => {
    for (const bad of ['not-an-ip', '999.1.1.1', '2001:db8::1::2', 'evil\r\nheader', '']) {
      expect(limiterKeyForIp(bad)).toBe(UNPARSEABLE_IP_KEY);
    }
    expect(warnMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warnMock.mock.calls)).not.toContain('not-an-ip');
  });

  it("keeps getClientIp's 'unknown' (no peer at all) as its own bucket", () => {
    expect(limiterKeyForIp('unknown')).toBe('unknown');
  });
});

describe('t/841: limiterKeyIp(req) reads the same client address getClientIp does', () => {
  const req = (peer: string, xff?: string) =>
    ({ headers: xff ? { 'x-forwarded-for': xff } : {}, socket: { remoteAddress: peer } }) as unknown as IncomingMessage;

  it('behind the proxy: the rightmost X-Forwarded-For entry, masked', () => {
    expect(limiterKeyIp(req('127.0.0.1', '9.9.9.9, 2001:db8:a:b:1:2:3:4'))).toBe('2001:db8:a:b::/64');
  });

  it('a direct public IPv6 peer is masked; a direct IPv4-mapped peer keys as IPv4', () => {
    expect(limiterKeyIp(req('2001:db8:a:b::77'))).toBe('2001:db8:a:b::/64');
    expect(limiterKeyIp(req('::ffff:203.0.113.9'))).toBe('203.0.113.9');
  });
});
