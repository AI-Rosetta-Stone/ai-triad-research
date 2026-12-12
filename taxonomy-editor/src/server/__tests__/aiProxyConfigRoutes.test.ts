// @vitest-environment node
//
// t/1877 (RefactorerComplex's gate, #6743 range e): the small config routes of routes/ai.ts that sit between the refactored handlers.
// GET /api/proxy/tier names the caller (principalName, null when anonymous), GET /api/proxy/usage reads the usage of the caller's
// principal ('_anonymous' without one), POST /api/ai/temperature logs the change on stdout and in the flight recorder at info.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const S = vi.hoisted(() => ({
  principal: '' as string, getUsage: undefined as any, resolveTier: undefined as any, setTemp: undefined as any, apiInfo: undefined as any,
}));
const records: Array<Record<string, any>> = [];

vi.mock('../security/userContext.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/userContext.js')>()),
  getCurrentUser: () => ({ principalName: S.principal, idp: S.principal ? 'aad' : '' }),
}));
vi.mock('../security/accessControl.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/accessControl.js')>()),
  callerTierIdentity: (u: { principalName: string; idp: string }) => ({ principalName: u.principalName, idp: u.idp }),
}));
S.getUsage = vi.fn(() => ({ requestsInWindow: 1, tokensToday: 2, resetsAt: 'r' }));
vi.mock('../security/rateLimiter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../security/rateLimiter.js')>()),
  getUsage: (...a: unknown[]) => S.getUsage(...a),
}));
S.resolveTier = vi.fn(() => ({ level: 'byok', limits: { requestsPerMinute: 5, tokensPerDay: 9 }, allowedBackends: [] }));
vi.mock('../ai/proxyTiers.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/proxyTiers.js')>()),
  resolveTier: (...a: unknown[]) => S.resolveTier(...a),
}));
S.setTemp = vi.fn();
vi.mock('../ai/aiBackends.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/aiBackends.js')>()),
  setDebateTemperature: (t: unknown) => S.setTemp(t),
  getDebateTemperature: () => 0.4,
}));
vi.mock('../routes/dailyTokenGate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../routes/dailyTokenGate.js')>()),
  getDailyTokenBudget: () => ({ usage: async () => ({ tokensToday: 77 }) }),
}));
vi.mock('../ai/freePoolBudgetGate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/freePoolBudgetGate.js')>()),
  getFreePoolHeadroomSnapshot: async () => ({ state: 'not-enforced' }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, any>) => { records.push(r); } }) }));
S.apiInfo = vi.fn();
vi.mock('../logger.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../logger.js')>();
  const api = Object.create(orig.log.api); api.info = (...a: unknown[]) => S.apiInfo(...a);
  return { ...orig, log: { ...orig.log, api } };
});

import { createRouter } from '../httpKit.js';
import { registerAiRoutes } from '../routes/ai.js';

function mockRes() {
  const r = {
    statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false,
    writeHead(code: number, h?: Record<string, string>) { r.statusCode = code; if (h) Object.assign(r.headers, h); return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; }, end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; }, write() { return true; }, on() { return r; },
  };
  return r;
}
async function call(method: string, path: string, body?: unknown) {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  registerAiRoutes(createRouter(routes as never) as never, { emitToUser: () => {} } as never);
  const res = mockRes();
  const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' }, on: () => {} } as unknown as http.IncomingMessage;
  await routes.find((r) => r.method === method && r.path === path)!.handler(req, res, body);
  return res;
}

beforeEach(() => { records.length = 0; S.principal = ''; S.getUsage.mockClear(); S.resolveTier.mockClear(); S.setTemp.mockClear(); S.apiInfo.mockClear(); });

describe('t/1877: GET /api/proxy/tier', () => {
  it('names the caller: the principal, or null for an anonymous caller (not an empty string)', async () => {
    S.principal = 'alice@example.com';
    expect(JSON.parse((await call('GET', '/api/proxy/tier')).body)).toMatchObject({ level: 'byok', principalName: 'alice@example.com', freePoolHeadroom: { state: 'not-enforced' } });
    S.principal = '';
    const anon = JSON.parse((await call('GET', '/api/proxy/tier')).body);
    expect(anon.principalName).toBeNull();
    expect(S.resolveTier).toHaveBeenLastCalledWith('', '');
  });
});

describe('t/1877: GET /api/proxy/usage', () => {
  it('reads the usage of the caller\'s principal, and of "_anonymous" without one', async () => {
    S.principal = 'alice@example.com';
    await call('GET', '/api/proxy/usage');
    expect(S.getUsage).toHaveBeenLastCalledWith('alice@example.com');
    S.principal = '';
    const res = await call('GET', '/api/proxy/usage');
    expect(S.getUsage).toHaveBeenLastCalledWith('_anonymous');
    expect(JSON.parse(res.body)).toMatchObject({ tier: 'byok', limits: { requestsPerMinute: 5, tokensPerDay: 9 }, usage: { requestsInWindow: 1, tokensToday: 77 } });
  });
});

describe('t/1877: POST /api/ai/temperature', () => {
  it('sets the temperature, logs the change on stdout at info and records a lifecycle event at info with the previous and the new value', async () => {
    const res = await call('POST', '/api/ai/temperature', { temp: 0.9 });
    expect(res.statusCode).toBe(200);
    expect(S.setTemp).toHaveBeenCalledWith(0.9);
    expect(S.apiInfo).toHaveBeenCalledTimes(1);
    expect(S.apiInfo).toHaveBeenCalledWith({ component: 'ai-config', previous: 0.4, temp: 0.9 }, 'Debate temperature changed');
    const rec = records.find((r) => r.component === 'ai-config');
    expect(rec).toMatchObject({ type: 'lifecycle', level: 'info', message: 'Debate temperature changed', data: { previous: 0.4, temp: 0.9 } });
  });
  it('null clears the override', async () => {
    await call('POST', '/api/ai/temperature', { temp: null });
    expect(S.setTemp).toHaveBeenCalledWith(null);
  });
});
