// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/997 (PI report; Security t/897, TL p/16#615): GET /api/auth/logout expires the Easy Auth session cookies and sends the
// browser straight to `/` with no-store. It must not hand off to /.auth/logout (an empty 200 on ACA: a blank page).
// Real handler and real expiredAuthCookies; only the router is a stub.

import { describe, it, expect, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { registerAiRoutes } from '../routes/ai.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
registerAiRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, {} as never);

function logout(cookie: string): { status: number; headers: Record<string, unknown>; ended: boolean } {
  const out = { status: 0, headers: {} as Record<string, unknown>, ended: false };
  const res = { writeHead: (s: number, h: Record<string, unknown>) => { out.status = s; out.headers = h; }, end: () => { out.ended = true; } } as unknown as ServerResponse;
  handlers['GET /api/auth/logout']({ headers: { cookie } } as unknown as IncomingMessage, res);
  return out;
}

describe('t/997: GET /api/auth/logout', () => {
  it('302s straight to / with no-store, never to /.auth/logout', () => {
    const r = logout('AppServiceAuthSession=abc');
    expect(r.status).toBe(302);
    expect(r.headers['Location']).toBe('/');
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(r.ended).toBe(true);
  });
  it('expires the session cookie and every chunk present (t/897)', () => {
    const r = logout('AppServiceAuthSession=a; AppServiceAuthSession0=b; AppServiceAuthSession1=c; theme=dark');
    const set = ([] as string[]).concat(r.headers['Set-Cookie'] as string[]).join('\n');
    expect(set).toMatch(/AppServiceAuthSession=;/);
    expect(set).toMatch(/AppServiceAuthSession0=;/);
    expect(set).toMatch(/AppServiceAuthSession1=;/);
    expect(set).toMatch(/Max-Age=0|Expires=/);
  });
  it('with no cookies it still redirects home', () => {
    const r = logout('');
    expect(r.status).toBe(302);
    expect(r.headers['Location']).toBe('/');
  });
});
