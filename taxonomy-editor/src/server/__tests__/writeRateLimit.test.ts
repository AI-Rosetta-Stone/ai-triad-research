// @vitest-environment node
//
// t/1026: the generic API write limiter. Exempt routes are an explicit list, signed-in callers are
// counted per principal, anonymous callers per IP, and the 429 never says "use your own API key".

import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import type http from 'http';
import { extractRoutes } from './extractRoutes.js';
import {
  enforceWriteLimit, isWriteLimitExempt, WRITE_LIMIT_EXEMPT_ROUTES, WRITE_LIMIT_MESSAGE, WRITE_LIMIT_PER_MINUTE,
} from '../writeRateLimit.js';
import { runWithUser, type UserContext } from '../security/userContext.js';

const warn = vi.hoisted(() => vi.fn());
vi.mock('../logger.js', async (orig) => {
  const real = await orig<typeof import('../logger.js')>();
  return { ...real, log: { ...real.log, server: { ...real.log.server, warn } } };
});

const here = path.dirname(fileURLToPath(import.meta.url));

let seq = 0;
const uniq = (p: string) => `${p}-${process.pid}-${++seq}`;

function ctx(principalName: string, isAnonymous = false): UserContext {
  return { principalName, idp: 'github', storageUserId: principalName || 'anon', isAnonymous };
}
function req(method: string, ip: string): http.IncomingMessage {
  return { method, headers: {}, socket: { remoteAddress: ip } } as unknown as http.IncomingMessage;
}
function res() {
  const headers: Record<string, string> = {};
  return { setHeader: (k: string, v: string) => { headers[k] = v; }, headers } as unknown as http.ServerResponse & { headers: Record<string, string> };
}
type Out = { body?: Record<string, unknown>; status?: number };
function call(user: UserContext, method: string, routePath: string, ip: string): { limited: boolean; out: Out } {
  const out: Out = {};
  const limited = runWithUser(user, () =>
    enforceWriteLimit(req(method, ip), res(), { routePath }, routePath, (_r, body, status) => { out.body = body as Record<string, unknown>; out.status = status; }));
  return { limited, out };
}

beforeEach(() => { warn.mockClear(); });

describe('exempt route list (t/1026)', () => {
  it('is exactly the four AI/compute routes, matched exactly', () => {
    expect([...WRITE_LIMIT_EXEMPT_ROUTES].sort()).toEqual([
      'POST /api/ai/generate', 'POST /api/embeddings/compute', 'POST /api/embeddings/query', 'POST /api/nli/classify',
    ]);
    expect(isWriteLimitExempt('POST', '/api/ai/generate')).toBe(true);
    expect(isWriteLimitExempt('POST', '/api/ai/generate/extra')).toBe(false); // no prefix match
    expect(isWriteLimitExempt('PUT', '/api/ai/generate')).toBe(false);
    expect(isWriteLimitExempt('POST', '/api/ai/temperature')).toBe(false);
  });

  it('every exempt entry is a registered route (a rename cannot leave a stale exemption)', () => {
    const table = new Set(extractRoutes(path.join(here, '..', 'server.ts')).map(r => `${r.method} ${r.path}`));
    for (const entry of WRITE_LIMIT_EXEMPT_ROUTES) expect(table.has(entry), entry).toBe(true);
  });
});

describe('write limiter behaviour (t/1026)', () => {
  it('a signed-in own-key debate burst (150 AI calls) plus its saves passes', () => {
    const user = ctx(uniq('burst'));
    for (let i = 0; i < 150; i++) {
      const route = ['/api/ai/generate', '/api/embeddings/query', '/api/nli/classify'][i % 3];
      expect(call(user, 'POST', route, '10.0.0.1').limited).toBe(false);
    }
    for (let i = 0; i < 40; i++) expect(call(user, 'PATCH', '/api/debates/:id', '10.0.0.1').limited).toBe(false);
  });

  it('removing a route from the exempt list would fail: a non-listed route counts toward 100', () => {
    const user = ctx(uniq('nonlisted'));
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) expect(call(user, 'POST', '/api/ai/temperature', '10.0.0.2').limited).toBe(false);
    expect(call(user, 'POST', '/api/ai/temperature', '10.0.0.2').limited).toBe(true);
  });

  it('a signed-in user over 100 non-AI writes/min is refused, with the honest message and logged limit/current', () => {
    const user = ctx(uniq('saver'));
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) expect(call(user, 'PUT', '/api/debates', '10.0.0.3').limited).toBe(false);
    const { limited, out } = call(user, 'PUT', '/api/debates', '10.0.0.3');
    expect(limited).toBe(true);
    expect(out.status).toBe(429);
    expect(out.body?.message).toBe(WRITE_LIMIT_MESSAGE);
    expect(String(out.body?.message)).not.toMatch(/own api key/i);
    expect(out.body?.source).toBe('write_rpm');
    const [fields] = warn.mock.calls.at(-1)!;
    expect(fields).toMatchObject({ type: 'write_per_minute', source: 'write_rpm', scope: 'principal', limit: WRITE_LIMIT_PER_MINUTE, current: WRITE_LIMIT_PER_MINUTE });
    expect(JSON.stringify(fields)).not.toContain('saver'); // no principal value in the log
  });

  it('an anonymous IP over 100 writes/min is still refused, per IP', () => {
    const ip = `203.0.113.${(++seq % 200) + 1}`;
    const a = ctx('', true);
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) expect(call(a, 'POST', '/api/anon/x', ip).limited).toBe(false);
    const { limited, out } = call(a, 'POST', '/api/anon/x', ip);
    expect(limited).toBe(true);
    expect(warn.mock.calls.at(-1)![0]).toMatchObject({ scope: 'ip' });
    expect(out.body?.message).toBe(WRITE_LIMIT_MESSAGE);
  });

  it('is keyed by principal: two users on one IP are independent; one user across IPs shares one budget', () => {
    const a = ctx(uniq('ua')); const b = ctx(uniq('ub'));
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) call(a, 'DELETE', '/api/k/:id', '10.0.0.9');
    expect(call(a, 'DELETE', '/api/k/:id', '10.0.0.9').limited).toBe(true);
    expect(call(b, 'DELETE', '/api/k/:id', '10.0.0.9').limited).toBe(false); // same IP, other account
    expect(call(a, 'DELETE', '/api/k/:id', '10.9.9.9').limited).toBe(true); // rotating IPs does not dodge it
  });

  it('the key carries the identity provider: the same principal name under two providers is two budgets (SO t/1026 condition 3)', () => {
    const name = uniq('same');
    const gh = { ...ctx(name), idp: 'github' }; const g = { ...ctx(name), idp: 'google' };
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) call(gh, 'DELETE', '/api/k2/:id', '10.0.0.8');
    expect(call(gh, 'DELETE', '/api/k2/:id', '10.0.0.8').limited).toBe(true);
    expect(call(g, 'DELETE', '/api/k2/:id', '10.0.0.8').limited).toBe(false);
  });

  it('GET and non-/api paths are never counted', () => {
    const user = ctx(uniq('reader'));
    for (let i = 0; i < 300; i++) expect(call(user, 'GET', '/api/x', '10.0.0.4').limited).toBe(false);
  });
});
