// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * t/901: auth.callback_landing recorded `principal: null, has_session_cookie: false` for a signed-in
 * web user (the PI, t/898), so triage read them as anonymous. `has_session_cookie` read an HttpOnly
 * cookie JS can never see; `principal` read a field the auth state never had. The event now waits
 * for /api/auth/me and records the identity class (user_type, idp, is_admin), never a name.
 */

const h = vi.hoisted(() => ({ records: [] as Array<{ type: string; data?: Record<string, unknown> }> }));

vi.mock('@lib/flight-recorder/index', () => ({
  FlightRecorder: class {
    record = vi.fn((e: { type: string; data?: Record<string, unknown> }) => { h.records.push(e); });
    intern = vi.fn((_category: string, value: string) => ({ id: value }));
    setEventContext = vi.fn();
    setContextProvider = vi.fn();
    buildDump = vi.fn(() => ({ ndjson: '', droppedByCategory: {}, meta: {} }));
  },
  getGlobalRecorder: () => null,
  setGlobalRecorder: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('../dumpToast', () => ({ showDumpToast: vi.fn(), showDumpErrorToast: vi.fn(), showDumpPendingToast: vi.fn(() => () => {}) }));

const SIGNED_IN_GOOGLE = { user: 'pi@example.com', idp: 'google', anonymous: false, admin: true, storageUserId: 'u-123' };
const ANON = { user: 'anon-abc', idp: '', anonymous: true, admin: false, storageUserId: 'anon-abc' };

function landing() {
  return h.records.find(r => r.type === 'auth.callback_landing');
}

async function initAfterCallback(me: Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/auth/me' ? me : Promise.resolve(new Response('{}')))));
  // A login link click just before the redirect left this tracking entry.
  sessionStorage.setItem('auth-redirect-tracking', JSON.stringify({ provider: 'google', timestamp: Date.now() - 2_000, redirectCount: 1 }));
  const mod = await import('../flightRecorderInit');
  mod.initFlightRecorder();
  return mod;
}

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));

describe('auth.callback_landing identity (t/901)', () => {
  beforeEach(() => {
    vi.resetModules();
    h.records.length = 0;
    sessionStorage.clear();
    window.location.hash = '';
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    // A browser main window has opener === null (the auth instrumentation's gate); jsdom leaves it undefined.
    Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a signed-in web user lands as authenticated with idp and admin, and no name, cookie or principal field', async () => {
    await initAfterCallback(ok(SIGNED_IN_GOOGLE));
    await vi.waitFor(() => expect(landing()).toBeDefined());
    const data = landing()!.data!;
    expect(data).toMatchObject({ provider: 'google', auth_resolved: true, user_type: 'authenticated', idp: 'google', is_admin: true, redirect_count: 1 });
    expect(data).not.toHaveProperty('has_session_cookie');
    expect(data).not.toHaveProperty('principal');
    expect(JSON.stringify(data)).not.toMatch(/pi@example\.com|u-123/);
  });

  it('an anonymous user lands as anonymous, idp null', async () => {
    await initAfterCallback(ok(ANON));
    await vi.waitFor(() => expect(landing()).toBeDefined());
    expect(landing()!.data).toMatchObject({ auth_resolved: true, user_type: 'anonymous', idp: null, is_admin: false });
  });

  it('a failed probe records unknown, never anonymous, with a WARN', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await initAfterCallback(Promise.resolve(new Response('nope', { status: 500 })));
    await vi.waitFor(() => expect(landing()).toBeDefined());
    expect(landing()!.data).toMatchObject({ auth_resolved: false, user_type: 'unknown', idp: null, is_admin: null });
    expect(warn.mock.calls.some(c => String(c[0]).includes('WARN auth.callback_landing'))).toBe(true);
    warn.mockRestore();
  });

  it('a probe that never answers records unknown after the wait, once', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mod = await initAfterCallback(new Promise<Response>(() => { /* never settles */ }));
    expect(landing()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(mod.AUTH_LANDING_WAIT_MS);
    expect(landing()!.data).toMatchObject({ auth_resolved: false, user_type: 'unknown' });
    expect(h.records.filter(r => r.type === 'auth.callback_landing')).toHaveLength(1);
    warn.mockRestore();
  });
});
