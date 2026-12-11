// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1982 follow-up (Quality, p/418#13): pins the sign-in assumption behind the silent service-worker update (t/1988).
// Today every sign-in is a full-page Easy Auth redirect, so the tab reloads and the flag restarts at false. If a future in-tab sign-in
// (a popup or a silent refresh) leaves the tab loaded, the flag must follow /api/auth/me back to false, and an answer that is not a
// clear 'anonymous: boolean' must never move it, or a signed-in tab would be reloaded silently.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const bridgeGet = vi.hoisted(() => vi.fn());
vi.mock('../bridge/web-bridge', () => ({ bridgeGet }));
vi.mock('../lib/clientConfig', () => ({
  getClientConfig: () => ({ pollGate: { enabled: false }, analytics: { bufferRequeueLimit: 100 } }),
  onClientConfigRefresh: () => () => undefined,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { useAuthStatus } = await import('./useAuthStatus');
const { resolveAnalyticsUser } = await import('../lib/analyticsEmitter');
const { isViewerAnonymous, setViewerAnonymous, __resetPollGateForTests } = await import('../lib/pollGate');

const fetchMock = vi.fn();
type Me = { ok?: boolean; body?: unknown; throws?: boolean };
const wireMe = (me: Me) => fetchMock.mockImplementation(async (url: string) => {
  if (url === '/api/auth/me') {
    if (me.throws) throw new Error('network');
    return { ok: me.ok ?? true, json: async () => me.body };
  }
  return { ok: true, json: async () => ({ isAnonymous: true }) };
});
const mountAuth = async () => { renderHook(() => useAuthStatus()); await waitFor(() => expect(bridgeGet).toHaveBeenCalled()); await Promise.resolve(); await Promise.resolve(); };

beforeEach(() => {
  vi.stubEnv('VITE_TARGET', 'web');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset(); bridgeGet.mockReset();
  __resetPollGateForTests(Date.now());
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('useAuthStatus keeps the flag in step with /api/auth/me', () => {
  it('anonymous:true sets it; a later anonymous:false clears it', async () => {
    bridgeGet.mockResolvedValueOnce({ user: 'a', anonymous: true, idp: '' });
    await mountAuth();
    await waitFor(() => expect(isViewerAnonymous()).toBe(true));
    bridgeGet.mockResolvedValueOnce({ user: 'me@x', anonymous: false, idp: 'aad' });
    await mountAuth();
    await waitFor(() => expect(isViewerAnonymous()).toBe(false));
  });

  it.each([
    ['a rejected request', () => bridgeGet.mockRejectedValueOnce(new Error('503'))],
    ['an empty body (null)', () => bridgeGet.mockResolvedValueOnce(null)],
    ['a body without the field', () => bridgeGet.mockResolvedValueOnce({ user: 'x' })],
    ['a non-boolean field', () => bridgeGet.mockResolvedValueOnce({ anonymous: 'true' })],
  ])('%s leaves the flag as it was, true stays true', async (_name, arrange) => {
    setViewerAnonymous(true);
    arrange();
    await mountAuth();
    await new Promise(r => setTimeout(r, 0));
    expect(isViewerAnonymous()).toBe(true);
  });

  it.each([
    ['a rejected request', () => bridgeGet.mockRejectedValueOnce(new Error('503'))],
    ['an empty body (null)', () => bridgeGet.mockResolvedValueOnce(null)],
    ['a body without the field', () => bridgeGet.mockResolvedValueOnce({ user: 'x' })],
  ])('%s never sets it to true', async (_name, arrange) => {
    arrange();
    await mountAuth();
    await new Promise(r => setTimeout(r, 0));
    expect(isViewerAnonymous()).toBe(false);
  });
});

describe('resolveAnalyticsUser keeps the flag in step with /api/auth/me', () => {
  it('anonymous:true sets it; a later anonymous:false clears it', async () => {
    wireMe({ body: { user: 'a', anonymous: true } });
    await resolveAnalyticsUser();
    expect(isViewerAnonymous()).toBe(true);
    wireMe({ body: { user: 'me@x', anonymous: false } });
    await resolveAnalyticsUser();
    expect(isViewerAnonymous()).toBe(false);
  });

  it.each([
    ['a non-OK answer', { ok: false, body: { anonymous: false } }],
    ['a thrown fetch', { throws: true }],
    ['an empty body (null)', { body: null }],
    ['a body without the field', { body: { user: 'x' } }],
  ] as Array<[string, Me]>)('%s leaves a true flag true', async (_name, me) => {
    setViewerAnonymous(true);
    wireMe(me);
    await resolveAnalyticsUser();
    expect(isViewerAnonymous()).toBe(true);
  });

  it.each([
    ['a non-OK answer', { ok: false, body: { anonymous: true } }],
    ['a thrown fetch', { throws: true }],
    ['an empty body (null)', { body: null }],
    ['a body without the field', { body: { user: 'x' } }],
  ] as Array<[string, Me]>)('%s never sets it to true', async (_name, me) => {
    wireMe(me);
    await resolveAnalyticsUser();
    expect(isViewerAnonymous()).toBe(false);
  });
});
