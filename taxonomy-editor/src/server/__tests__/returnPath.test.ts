// t/1230: the anonymous link's return target is an open-redirect surface. Unit-test the validator, the login
// page link, and the GET /.auth/anonymous redirect over a fake request/response.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sanitizeReturnPath } from '../returnPath.js';
import { buildLoginPage } from '../loginPage.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', () => ({
  log: new Proxy({}, { get: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }),
}));
vi.mock('../routes/session.js', () => ({ anonSessionCookiesWithCreated: () => ['anon_session_id=x'] }));
vi.mock('../security/rateLimiter.js', () => ({ checkRate: () => ({ allowed: true }) }));
vi.mock('../runtimeConfig.js', () => ({ getConfig: () => ({ sessions: { anonMintPerIpPerHour: 100 } }) }));
vi.mock('../security/anonSessionSigning.js', () => ({ verifyAnonSessionCookie: () => null }));

import { handleAnonAuthEndpoints } from '../anonAuthEndpoints.js';

const GOOD = [
  '/debate/953c4d1e-aaaa?community=1',
  '/',
  '/#debate-window?id=abc',
  '/taxonomy/acc/desires?x=a%20b',
  '/a//b',
];
const BAD = [
  'https://evil.com', 'http://evil.com/x', '//evil.com', '/\\evil.com', '\\\\evil.com', '\\/evil.com',
  '/%2Fevil.com', '/%5Cevil.com', '%2F%2Fevil.com', '/%252Fevil.com', '/%25252Fevil.com',
  'javascript:alert(1)', '/\t/evil.com', '/\n/evil.com', '/\r\nSet-Cookie: x=1', 'evil.com', '',
  '/x/../.auth/anonymous', '/./.auth/anonymous', '/a/%2e%2e/api/x', '/%E0%A4%A', '/café', '/Āx', '/∕evil.com', '/.auth/anonymous', '/.auth/login/google', '/api/community/x',
  `/${'a'.repeat(2100)}`,
];

describe('sanitizeReturnPath (t/1230)', () => {
  for (const p of GOOD) it(`accepts ${p}`, () => expect(sanitizeReturnPath(p)).toBe(p));
  for (const p of BAD) it(`refuses ${JSON.stringify(p.slice(0, 40))}`, () => expect(sanitizeReturnPath(p)).toBeNull());
  it('refuses non-strings', () => {
    expect(sanitizeReturnPath(undefined)).toBeNull();
    expect(sanitizeReturnPath(null)).toBeNull();
    expect(sanitizeReturnPath(['/x'])).toBeNull();
  });
});

describe('login page anonymous link (t/1230)', () => {
  it('the login page headers forbid caching', async () => {
    const { loginPageHeaders } = await import('../loginPage.js');
    expect(loginPageHeaders({ headers: {} } as never)['Cache-Control']).toBe('no-store');
  });
  const href = (html: string) => html.match(/class="anon-link" href="([^"]*)"/)![1];
  it('carries the requested path, encoded', () => {
    expect(href(buildLoginPage(true, '/debate/953c?community=1'))).toBe('/.auth/anonymous?next=%2Fdebate%2F953c%3Fcommunity%3D1');
  });
  it('plain link for no path, "/", or an unsafe path', () => {
    for (const p of [undefined, null, '/', '//evil.com', 'https://evil.com', '/\\x']) {
      expect(href(buildLoginPage(true, p))).toBe('/.auth/anonymous');
    }
  });
  it('a path cannot break out of the attribute', () => {
    const html = buildLoginPage(true, '/x"><script>alert(1)</script>');
    expect(href(html)).not.toMatch(/[<>"]/);
  });
  it('required-auth page has no anonymous link at all', () => {
    expect(buildLoginPage(false, '/debate/x')).not.toContain('class="anon-link"');
  });
});

describe('GET /.auth/anonymous redirect (t/1230)', () => {
  beforeEach(() => warn.mockClear());
  function call(url: string) {
    let head: { status: number; headers: Record<string, unknown> } | null = null;
    const res = { headersSent: false, writeHead: (status: number, headers: Record<string, unknown>) => { head = { status, headers }; }, end: () => {} };
    const handled = handleAnonAuthEndpoints({ url, method: 'GET', headers: {}, socket: { remoteAddress: '1.2.3.4' } } as never, res as never, '/.auth/anonymous', true);
    return { handled, head: head! as { status: number; headers: Record<string, unknown> } };
  }
  it('redirects to the carried same-origin path', () => {
    const { head } = call('/.auth/anonymous?next=%2Fdebate%2F953c%3Fcommunity%3D1');
    expect(head.status).toBe(302);
    expect(head.headers.Location).toBe('/debate/953c?community=1');
    expect(warn).not.toHaveBeenCalled();
  });
  it('no next: / with no WARN', () => {
    expect(call('/.auth/anonymous').head.headers.Location).toBe('/');
    expect(warn).not.toHaveBeenCalled();
  });
  for (const bad of ['https://evil.com', '//evil.com', '/\\evil.com', '%2F%2Fevil.com', '/%2Fevil.com', '/%5Cevil.com']) {
    it(`refuses next=${bad}: / with a WARN`, () => {
      const { head } = call(`/.auth/anonymous?next=${encodeURIComponent(bad)}`);
      expect(head.headers.Location).toBe('/');
      expect(warn).toHaveBeenCalledTimes(1);
    });
  }
  it('refuses a raw (unencoded) //evil.com in the query', () => {
    expect(call('/.auth/anonymous?next=//evil.com').head.headers.Location).toBe('/');
  });
});
