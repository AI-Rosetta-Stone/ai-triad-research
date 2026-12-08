// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1650: the WebSocket upgrade's auth decision at handler level: a guest cookie, a signed-in session (Easy Auth principal),
// neither, and the other modes. This pins today's behaviour so a change to upgrade auth shows up as a failing test.
import { describe, it, expect } from 'vitest';
import type http from 'http';
import { webSocketAuthVerdict, type WsAuthDeps } from '../wsAuth.js';

const reqWith = (cookie?: string): http.IncomingMessage => ({ headers: cookie === undefined ? {} : { cookie } }) as unknown as http.IncomingMessage;
const deps = (over: Partial<WsAuthDeps> = {}): WsAuthDeps => ({
  env: { AUTH_OPTIONAL: '1' }, principalName: null, idp: '', hasAllowlist: false, isUserAuthorized: () => false, ...over,
});

describe('hosted web app (AUTH_OPTIONAL=1)', () => {
  it('a guest carrying the auth_anonymous=1 cookie the mint sets is allowed', () => {
    expect(webSocketAuthVerdict(reqWith('auth_anonymous=1; anon_session_id=abc'), deps())).toBe('allowed');
    expect(webSocketAuthVerdict(reqWith('theme=dark; auth_anonymous=1'), deps())).toBe('allowed');
  });

  it('a signed-in user (Easy Auth principal) is allowed with or without the guest cookie', () => {
    expect(webSocketAuthVerdict(reqWith(), deps({ principalName: 'github|42' }))).toBe('allowed');
    expect(webSocketAuthVerdict(reqWith('auth_anonymous=1'), deps({ principalName: 'github|42' }))).toBe('allowed');
  });

  it('a visitor with no principal and no guest cookie is refused no_session (the first-load race, before the mint)', () => {
    expect(webSocketAuthVerdict(reqWith(), deps())).toBe('no_session');
    expect(webSocketAuthVerdict(reqWith(''), deps())).toBe('no_session');
    expect(webSocketAuthVerdict(reqWith('theme=dark'), deps())).toBe('no_session');
  });

  it('a returning guest whose session-scoped auth_anonymous cookie is gone (only the persistent anon_session_id remains) is refused too', () => {
    expect(webSocketAuthVerdict(reqWith('anon_session_id=abc'), deps())).toBe('no_session');
  });

  it('only the exact value 1 counts as the guest cookie', () => {
    for (const v of ['0', '', 'true', '01']) expect(webSocketAuthVerdict(reqWith(`auth_anonymous=${v}`), deps()), v).toBe('no_session');
  });
});

describe('other modes', () => {
  it('AUTH_DISABLED=1 (local operator) allows everyone', () => {
    expect(webSocketAuthVerdict(reqWith(), deps({ env: { AUTH_DISABLED: '1' } }))).toBe('allowed');
  });

  it('required-auth with an allowlist: only an allowlisted principal; the cookie does not help', () => {
    const d = deps({ env: {}, hasAllowlist: true, principalName: 'github|42', idp: 'github', isUserAuthorized: (p) => p === 'github|42' });
    expect(webSocketAuthVerdict(reqWith(), d)).toBe('allowed');
    expect(webSocketAuthVerdict(reqWith('auth_anonymous=1'), { ...d, principalName: 'github|99' })).toBe('not_allowlisted');
    expect(webSocketAuthVerdict(reqWith('auth_anonymous=1'), { ...d, principalName: null })).toBe('not_allowlisted');
  });

  it('AUTH_DISABLED=1 decides first: an unauthorised caller is allowed even with an allowlist or AUTH_OPTIONAL and no cookie', () => {
    const unauth = { hasAllowlist: true, principalName: 'github|99', isUserAuthorized: () => false };
    expect(webSocketAuthVerdict(reqWith(), deps({ ...unauth, env: { AUTH_DISABLED: '1' } }))).toBe('allowed');
    expect(webSocketAuthVerdict(reqWith(), deps({ env: { AUTH_DISABLED: '1', AUTH_OPTIONAL: '1' } }))).toBe('allowed');
  });

  it('only the exact value 1 turns on AUTH_DISABLED or AUTH_OPTIONAL', () => {
    for (const v of ['0', '', 'true', 'yes']) {
      expect(webSocketAuthVerdict(reqWith(), deps({ env: { AUTH_DISABLED: v, AUTH_OPTIONAL: '1' } })), `AUTH_DISABLED=${v}`).toBe('no_session');
      expect(webSocketAuthVerdict(reqWith(), deps({ env: { AUTH_OPTIONAL: v }, hasAllowlist: true })), `AUTH_OPTIONAL=${v}`).toBe('not_allowlisted');
    }
  });

  it('the allowlist check receives the principal and the idp header', () => {
    const seen: Array<[string, string]> = [];
    const d = deps({ env: {}, hasAllowlist: true, principalName: 'github|42', idp: 'github', isUserAuthorized: (p, i) => { seen.push([p, i]); return true; } });
    expect(webSocketAuthVerdict(reqWith(), d)).toBe('allowed');
    expect(seen).toEqual([['github|42', 'github']]);
  });

  it('required-auth with no allowlist configured is open', () => {
    expect(webSocketAuthVerdict(reqWith(), deps({ env: {}, hasAllowlist: false }))).toBe('allowed');
  });
});
