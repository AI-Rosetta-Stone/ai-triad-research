// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/929 (Security ruling t/929#2): GET /api/auth/fresh-login/:provider honours `?return=` for exactly one shape,
// `/community/draft/<drf_ + 32 lowercase hex>`, through the real handler. Everything else must give `/`, and the
// Location must be built only from the provider constant and the rebuilt target, so nothing from the input reaches it.

import { describe, it, expect, vi } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { registerAiRoutes } from '../routes/ai.js';
import { log } from '../logger.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
registerAiRoutes({ get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never, {} as never);
const freshLogin = handlers['GET /api/auth/fresh-login/:provider'];

const ID = `drf_${'a1b2c3d4'.repeat(4)}`;
const VALID = `/community/draft/${ID}`;
const HOME = '/.auth/login/github?post_login_redirect_uri=/'; // byte-for-byte what the route sent before t/929 (SO p/252#130)
const DRAFT = `/.auth/login/github?post_login_redirect_uri=${encodeURIComponent(VALID)}`;

function call(url: string): { status: number; location: string | undefined; headers: Record<string, unknown> } {
  const out = { status: 0, location: undefined as string | undefined, headers: {} as Record<string, unknown> };
  const res = {
    writeHead: (s: number, h: Record<string, unknown>) => { out.status = s; out.headers = h; out.location = h.Location as string; },
    end: vi.fn(),
  } as unknown as ServerResponse;
  freshLogin({ url, headers: {} } as IncomingMessage, res);
  return out;
}
const withReturn = (value: string) => `/api/auth/fresh-login/github?return=${value}`;

describe('t/929: fresh-login ?return=', () => {
  it('the exact valid draft link returns the rebuilt, encoded target', () => {
    expect(call(withReturn(encodeURIComponent(VALID))).location).toBe(DRAFT);
  });

  it('an unencoded valid link also works (the slashes are legal in a query value)', () => {
    expect(call(withReturn(VALID)).location).toBe(DRAFT);
  });

  it('no return, and the unchanged provider behaviour: the target is `/`', () => {
    expect(call('/api/auth/fresh-login/github').location).toBe(HOME);
  });

  it('an unknown provider still lands on `/` with no login redirect', () => {
    const r = call(`/api/auth/fresh-login/evil?return=${encodeURIComponent(VALID)}`);
    expect(r.location).toBe('/');
  });

  const probes: Array<[string, string]> = [
    ['protocol-relative', '//evil.example'],
    ['backslash', '/\\evil'],
    ['absolute URL', 'https://evil.example'],
    ['encoded protocol-relative', '%2F%2Fevil'],
    ['query on the draft path', `${VALID}?x=1`],
    ['fragment on the draft path', `${VALID}#f`],
    ['trailing slash', `${VALID}/`],
    ['trailing text', `${VALID}x`],
    ['uppercase hex', `/community/draft/drf_${'A1B2C3D4'.repeat(4)}`],
    ['31 hex', `/community/draft/drf_${'a'.repeat(31)}`],
    ['33 hex', `/community/draft/drf_${'a'.repeat(33)}`],
    ['empty value', ''],
    ['CRLF', `${VALID}\r\nSet-Cookie: x=1`],
    ['other path', '/admin'],
    ['no id', '/community/draft/'],
    ['path traversal', '/community/draft/../../evil'],
    ['leading space', ` ${VALID}`],
    ['a different 17-character prefix before a valid id (the slice alone would accept it)', `/communityXdraft/${ID}`],
    ['the id with no path at all', ID],
  ];
  it.each(probes)('refused (falls back to `/`): %s', (_name, value) => {
    const r = call(withReturn(encodeURIComponent(value)));
    expect(r.location).toBe(HOME);
    expect(JSON.stringify(r.headers)).not.toContain('evil');
    expect(JSON.stringify(r.headers)).not.toMatch(/\r|\n.*Set-Cookie: x/);
  });

  it('a double-encoded valid path is refused (decoded exactly once)', () => {
    expect(call(withReturn(encodeURIComponent(encodeURIComponent(VALID)))).location).toBe(HOME);
  });

  it('an encoded CRLF in the raw query (not re-encoded) is refused', () => {
    expect(call(`/api/auth/fresh-login/github?return=${VALID}%0d%0aSet-Cookie:%20x=1`).location).toBe(HOME);
  });

  it('a second `return` is refused even when both are valid', () => {
    expect(call(`/api/auth/fresh-login/github?return=${encodeURIComponent(VALID)}&return=${encodeURIComponent(VALID)}`).location).toBe(HOME);
  });

  it('an over-long value is refused before any match', () => {
    expect(call(withReturn(encodeURIComponent(VALID + 'a'.repeat(100)))).location).toBe(HOME);
  });

  it('the Location carries only the provider and the rebuilt target, never the raw input', () => {
    const r = call(withReturn(encodeURIComponent(VALID)));
    expect(r.location).toBe(`/.auth/login/github?post_login_redirect_uri=${encodeURIComponent(`/community/draft/${ID}`)}`);
    expect(r.status).toBe(302);
  });

  it('logs nothing from the request (the raw value is never logged)', () => {
    const spies = (['info', 'warn', 'error', 'debug'] as const).map(l => vi.spyOn(log.server, l).mockImplementation(() => undefined as never));
    call(withReturn('https://evil.example'));
    call(withReturn(encodeURIComponent(VALID)));
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain('evil');
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain(ID);
    vi.restoreAllMocks();
  });
});
