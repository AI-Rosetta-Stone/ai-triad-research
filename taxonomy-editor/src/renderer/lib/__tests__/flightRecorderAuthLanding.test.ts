// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * t/901: auth.callback_landing recorded `principal: null, has_session_cookie: false` for a signed-in
 * web user (the PI, t/898), so triage read them as anonymous. `has_session_cookie` read an HttpOnly
 * cookie JS can never see; `principal` read a field the auth state never had. Now:
 * - auth.callback_landing stays synchronous (an auth-loop dump persists right after it) and carries
 *   only provider, redirect_count and elapsed_ms;
 * - a `state.change` 'auth.identity_resolved' event follows once /api/auth/me settles, with the
 *   identity class (user_type, idp, is_admin), never a name.
 */

type Rec = { type: string; message?: string; data?: Record<string, unknown> };
const h = vi.hoisted(() => ({ records: [] as Rec[], dumpSnapshots: [] as Rec[][] }));

vi.mock('@lib/flight-recorder/index', () => ({
  FlightRecorder: class {
    record = vi.fn((e: Rec) => { h.records.push(e); });
    intern = vi.fn((_category: string, value: string) => ({ id: value }));
    setEventContext = vi.fn();
    setContextProvider = vi.fn();
    // A dump holds what was recorded when it was built: snapshot the events at that moment.
    buildDump = vi.fn(() => { h.dumpSnapshots.push([...h.records]); return { ndjson: '', droppedByCategory: {}, meta: {} }; });
  },
  getGlobalRecorder: () => null,
  setGlobalRecorder: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: { dumpFlightRecorder: vi.fn().mockResolvedValue({ filePath: '/tmp/d.ndjson', filename: 'd.ndjson' }) } }));
vi.mock('../dumpToast', () => ({ showDumpToast: vi.fn(), showDumpErrorToast: vi.fn(), showDumpPendingToast: vi.fn(() => () => {}) }));

const SIGNED_IN_GOOGLE = { user: 'pi@example.com', idp: 'google', anonymous: false, admin: true, storageUserId: 'u-123' };
const ANON = { user: 'anon-abc', idp: '', anonymous: true, admin: false, storageUserId: 'anon-abc' };

const landing = () => h.records.find(r => r.type === 'auth.callback_landing');
const identity = () => h.records.find(r => r.type === 'state.change' && r.message === 'auth.identity_resolved');
const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));

async function initAfterCallback(me: Promise<Response>, redirectCount = 1) {
  vi.stubGlobal('fetch', vi.fn((url: string) => (url === '/api/auth/me' ? me : Promise.resolve(new Response('{}')))));
  // A login link click just before the redirect left this tracking entry.
  sessionStorage.setItem('auth-redirect-tracking', JSON.stringify({ provider: 'google', timestamp: Date.now() - 2_000, redirectCount }));
  const mod = await import('../flightRecorderInit');
  mod.initFlightRecorder();
  return mod;
}

describe('auth.callback_landing and auth.identity_resolved (t/901)', () => {
  beforeEach(() => {
    vi.resetModules();
    h.records.length = 0;
    h.dumpSnapshots.length = 0;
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

  it('the landing event is recorded synchronously, without the dead cookie and principal fields', async () => {
    await initAfterCallback(new Promise<Response>(() => { /* probe still pending */ }));
    const data = landing()?.data;
    expect(data).toMatchObject({ provider: 'google', redirect_count: 1, elapsed_ms: expect.any(Number) });
    for (const dead of ['has_session_cookie', 'principal', 'user_type', 'idp', 'is_admin']) expect(data).not.toHaveProperty(dead);
  });

  it('an auth-loop dump contains the landing event, even with the probe still pending', async () => {
    await initAfterCallback(new Promise<Response>(() => { /* a loop navigates away before the probe answers */ }), 3);
    expect(h.dumpSnapshots).toHaveLength(1);
    const types = h.dumpSnapshots[0].map(r => r.type);
    expect(types).toContain('auth.callback_landing');
    expect(types.indexOf('auth.callback_landing')).toBeLessThan(types.indexOf('auth.loop_detected'));
    expect(h.dumpSnapshots[0].find(r => r.type === 'auth.callback_landing')?.data).toMatchObject({ redirect_count: 3 });
  });

  it('a signed-in web user resolves as authenticated with idp and admin, and no name or user id', async () => {
    await initAfterCallback(ok(SIGNED_IN_GOOGLE));
    await vi.waitFor(() => expect(identity()).toBeDefined());
    const data = identity()!.data!;
    expect(data).toMatchObject({ provider: 'google', auth_resolved: true, user_type: 'authenticated', idp: 'google', is_admin: true });
    expect(JSON.stringify(h.records)).not.toMatch(/pi@example\.com|u-123/);
  });

  it('an anonymous user resolves as anonymous, idp null', async () => {
    await initAfterCallback(ok(ANON));
    await vi.waitFor(() => expect(identity()).toBeDefined());
    expect(identity()!.data).toMatchObject({ auth_resolved: true, user_type: 'anonymous', idp: null, is_admin: false });
  });

  it('a failed probe resolves as unknown, never anonymous, with a WARN', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await initAfterCallback(Promise.resolve(new Response('nope', { status: 500 })));
    await vi.waitFor(() => expect(identity()).toBeDefined());
    expect(identity()!.data).toMatchObject({ auth_resolved: false, user_type: 'unknown', idp: null, is_admin: null });
    expect(warn.mock.calls.some(c => String(c[0]).includes('WARN auth.identity_resolved'))).toBe(true);
    warn.mockRestore();
  });

  it('a probe that never answers resolves as unknown after the wait, once', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mod = await initAfterCallback(new Promise<Response>(() => { /* never settles */ }));
    expect(identity()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(mod.AUTH_IDENTITY_WAIT_MS);
    expect(identity()!.data).toMatchObject({ auth_resolved: false, user_type: 'unknown' });
    expect(h.records.filter(r => r.message === 'auth.identity_resolved')).toHaveLength(1);
    warn.mockRestore();
  });
});
