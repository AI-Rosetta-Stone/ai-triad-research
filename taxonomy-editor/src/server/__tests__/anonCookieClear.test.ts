// @vitest-environment node

/**
 * t/959 (CodeQL js/clear-text-cookie): the cookies that clear the anonymous session at sign-in carry `Secure` exactly when
 * the cookies that set them do (production, or ALLOWED_ORIGINS set), so a hosted browser accepts the clear. clearAnonCookiesOnSignin is
 * a closure in server.ts and cannot be imported, so a wiring pin checks that server.ts uses the helper and holds no literal
 * clearing string of its own.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { anonCookieClearHeaders } from '../anonCookieClear.js';
import { anonymousSessionCookies } from '../security/accessControl.js';

const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const n of ['NODE_ENV', 'ALLOWED_ORIGINS']) saved[n] = process.env[n]; });
afterEach(() => { for (const [n, v] of Object.entries(saved)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; } });

const hasSecure = (headers: string[]) => headers.map(h => /;\s*Secure\b/.test(h));

describe('anonCookieClearHeaders (t/959)', () => {
  it('in production both clearing cookies carry Secure, HttpOnly, SameSite=Lax and expire at once', () => {
    process.env.NODE_ENV = 'production'; delete process.env.ALLOWED_ORIGINS;
    const h = anonCookieClearHeaders();
    expect(h).toHaveLength(2);
    expect(h[0]).toMatch(/^auth_anonymous=;/);
    expect(h[1]).toMatch(/^anon_session_id=;/);
    for (const c of h) expect(c).toMatch(/Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
  });

  it('with ALLOWED_ORIGINS set (cross-origin configured) they carry Secure outside production too', () => {
    process.env.NODE_ENV = 'development'; process.env.ALLOWED_ORIGINS = 'https://app.example';
    expect(hasSecure(anonCookieClearHeaders())).toEqual([true, true]);
  });

  it('on a local http server they do not carry Secure (a Secure cookie would not be stored there)', () => {
    process.env.NODE_ENV = 'development'; delete process.env.ALLOWED_ORIGINS;
    expect(hasSecure(anonCookieClearHeaders())).toEqual([false, false]);
  });

  it.each([
    ['production', 'production', undefined],
    ['cross-origin', 'development', 'https://app.example'],
    ['local', 'development', undefined],
  ])('the clear matches the setter on Secure: %s', (_name, nodeEnv, origins) => {
    process.env.NODE_ENV = nodeEnv;
    if (origins === undefined) delete process.env.ALLOWED_ORIGINS; else process.env.ALLOWED_ORIGINS = origins;
    expect(hasSecure(anonCookieClearHeaders())).toEqual(hasSecure(anonymousSessionCookies('0f8fad5b-d9cb-469f-a165-8c7c0e2c1a11')));
  });
});

describe('server.ts wiring (t/959)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf8');

  it('clears the anonymous cookies through the helper', () => {
    expect(src).toMatch(/res\.setHeader\('Set-Cookie', anonCookieClearHeaders\(\)\)/);
  });

  it('holds no literal clearing cookie string of its own', () => {
    expect(src).not.toMatch(/auth_anonymous=;/);
    expect(src).not.toMatch(/anon_session_id=;/);
  });
});
