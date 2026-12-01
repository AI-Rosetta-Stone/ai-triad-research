// @vitest-environment node

/**
 * t/589: every request on an admin, flight-recorder, analytics or calibration route logs one line when it ends, with the route
 * pattern, the caller CLASS and the status, and nothing that identifies the caller. Tested against a real http server and the real
 * request contexts; a wiring pin checks that server.ts arms the log for every matched route.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';
import fs from 'fs';
import path from 'path';
import type { AddressInfo } from 'net';
import { isSensitiveRoute, currentCallerClass, logSensitiveRoute } from '../sensitiveRouteLog.js';
import { runWithUser } from '../security/userContext.js';
import { log } from '../logger.js';

const ANON = { principalName: '', idp: '', storageUserId: 'anon-secret-id', isAnonymous: true };
const SIGNED_IN = { principalName: 'alice@example.com', idp: 'github', storageUserId: 'alice-secret-storage', isAnonymous: false, stableId: 'github:42' };
const ADMIN = { principalName: 'root@example.com', idp: 'github', storageUserId: 'root-secret-storage', isAnonymous: false, stableId: 'github:1' };

let server: http.Server;
let port: number;
let info: ReturnType<typeof vi.spyOn>;
let savedAdmin: string | undefined;
let current: { who: object; routePath: string; status: number; abort?: boolean };

beforeEach(async () => {
  savedAdmin = process.env.ADMIN_USERS;
  process.env.ADMIN_USERS = 'github:1';
  info = vi.spyOn(log.server, 'info').mockImplementation(() => undefined as never);
  server = http.createServer((req, res) => {
    runWithUser(current.who as never, () => {
      logSensitiveRoute(res, req.method, current.routePath); // what dispatchMatchedRoute does, inside the request context
      if (current.abort) { res.writeHead(200); res.write('partial'); return; } // never ends: the client goes away
      res.writeHead(current.status); res.end('x');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  vi.restoreAllMocks();
  if (savedAdmin === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = savedAdmin;
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

function call(spec: typeof current, method = 'GET'): Promise<void> {
  current = spec;
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: '/whatever/with/an/id-123' }, (res) => {
      if (spec.abort) { res.once('data', () => { req.destroy(); setTimeout(resolve, 50); }); return; }
      res.resume(); res.on('end', () => setTimeout(resolve, 30));
    });
    req.on('error', () => undefined);
    req.end();
  });
}
const lines = () => info.mock.calls.filter(c => (c[0] as { event?: string })?.event === 'sensitive_route').map(c => c[0] as Record<string, unknown>);

describe('isSensitiveRoute', () => {
  it.each(['/api/admin/flags', '/api/admin/flags/:name', '/api/flight-recorder/dump', '/api/flight-recorder/download-merged/:dumpId', '/api/analytics/summary', '/api/calibration/:id', '/api/admin'])(
    'matches %s', (p) => { expect(isSensitiveRoute(p)).toBe(true); });
  it.each(['/api/debates', '/api/admin-x/y', '/api/administrators', '/api/analytics-export', '/api/community/submit', '/health', '/api/flight-recorders'])(
    'does not match %s', (p) => { expect(isSensitiveRoute(p)).toBe(false); });
});

describe('the end-of-request line (real http server)', () => {
  it('an anonymous caller who gets a 200 is logged as anonymous with status 200', async () => {
    await call({ who: ANON, routePath: '/api/flight-recorder/dump', status: 200 }, 'POST');
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ route: '/api/flight-recorder/dump', method: 'POST', caller_class: 'anonymous', status: 200, completed: true });
  });

  it('a signed-in non-admin is logged as signed-in, an admin as admin', async () => {
    await call({ who: SIGNED_IN, routePath: '/api/admin/flags', status: 403 });
    await call({ who: ADMIN, routePath: '/api/admin/flags', status: 200 });
    expect(lines().map(l => [l.caller_class, l.status])).toEqual([['signed-in', 403], ['admin', 200]]);
  });

  it('a request outside any request context counts as anonymous (the safe reading)', () => {
    expect(currentCallerClass()).toBe('anonymous');
  });

  it('a route outside the four prefixes logs nothing', async () => {
    await call({ who: ANON, routePath: '/api/debates', status: 200 });
    expect(lines()).toHaveLength(0);
  });

  it('logs the route PATTERN, never the path, and nothing that identifies the caller', async () => {
    await call({ who: ADMIN, routePath: '/api/flight-recorder/download-merged/:dumpId', status: 200 });
    const text = JSON.stringify(info.mock.calls);
    expect(text).toContain('/api/flight-recorder/download-merged/:dumpId');
    expect(text).not.toContain('id-123'); // the real path parameter
    for (const secret of ['root@example.com', 'root-secret-storage', 'github:1', '127.0.0.1']) expect(text).not.toContain(secret);
  });

  it('a request whose client goes away before the response ends is logged once with completed false', async () => {
    await call({ who: ANON, routePath: '/api/analytics/summary', status: 200, abort: true });
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ caller_class: 'anonymous', completed: false });
  });
});

describe('server.ts wiring (t/589)', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../server.ts'), 'utf8');
  it('arms the log in dispatchMatchedRoute, before the body is read', () => {
    const armed = src.indexOf('logSensitiveRoute(res, req.method, route.routePath)');
    expect(armed).toBeGreaterThan(-1);
    expect(armed).toBeLessThan(src.indexOf('await readBody(req)'));
    expect(src).toMatch(/from '\.\/sensitiveRouteLog\.js'/);
  });
});
