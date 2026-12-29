// @vitest-environment node
// t/3697 (Quality p/17#647, SO p/252#474): the chat stream and op-ed routes, through the real handlers, run a signed-in user
// without a Gemini key on the free model. Reverting either call site fails its case. No provider is called: the chat turn is
// stopped at the daily-token reservation and the op-ed at its funding step.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const S = vi.hoisted(() => ({ keys: [] as string[], records: [] as Array<Record<string, any>>, daily: [] as number[], funded: [] as string[] }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, any>) => { S.records.push(r); } }) }));
vi.mock('../config.js', async (orig) => ({
  ...(await orig<typeof import('../config.js')>()),
  getStoredUserKeysBeforeFreePool: async (backend: string) => (backend === 'gemini' ? S.keys : []),
  hasApiKey: async () => true,
}));
vi.mock('../ai/freePoolKeyAccess.js', () => ({ getFreePoolKeys: async () => ({ ok: true, keys: ['pool-key'] }) }));
vi.mock('../ai/freePoolBudgetGate.js', () => ({
  reserveFreePoolCall: async () => ({ ok: true, reservationId: 'r' }), commitFreePoolCall: async () => undefined,
  releaseFreePoolCall: async () => undefined, admitOrDrawDownDebateCall: async () => ({ ok: true, debateReservationId: undefined }),
  reconcileDebateDrawDown: async () => undefined, getFreePoolHeadroomSnapshot: async () => 'not-enforced', FREE_POOL_CALL_TOKEN_ESTIMATE: 2_000,
}));
vi.mock('../routes/dailyTokenGate.js', async (orig) => ({
  ...(await orig<typeof import('../routes/dailyTokenGate.js')>()),
  reserveDailyTokens: async (_key: string, limit: number) => { S.daily.push(limit); return { ok: false }; },
  refuseDailyReserve: (res: ServerResponse) => { res.writeHead(429); res.end(); },
}));
vi.mock('../routes/opedFunding.js', () => ({ resolveOpEdFunding: async (_q: unknown, res: ServerResponse, o: { model: string }) => { S.funded.push(o.model); res.writeHead(418); res.end(); return { ok: false }; } }));
vi.mock('../storage/opedStore.js', async (orig) => ({ ...(await orig<typeof import('../storage/opedStore.js')>()), getOpedSetsQuotaStatus: async () => ({ allowed: true }) }));
vi.mock('../storage/fileIO.js', async (orig) => ({ ...(await orig<typeof import('../storage/fileIO.js')>()), countRunningOpedRuns: async () => 0 }));

import { registerChatRoutes } from '../routes/chat.js';
import { registerOpedRoutes } from '../routes/oped.js';
import { runWithUser } from '../security/userContext.js';
import { getConfig } from '../runtimeConfig.js';

type Handler = (req: IncomingMessage, res: ServerResponse, body?: unknown) => Promise<void> | void;
const handlers: Record<string, Handler> = {};
const reg = (m: string) => (p: string, fn: Handler) => { handlers[`${m} ${p}`] = fn; };
const router = { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), del: reg('DELETE') } as never;
registerChatRoutes(router, {} as never);
registerOpedRoutes(router, {} as never);

const OTHER = 'gemini-3.1-pro-preview';
async function post(path: string, body: Record<string, unknown>): Promise<number> {
  let status = 200;
  const res = {
    writableEnded: false, headersSent: false, setHeader: vi.fn(), on: vi.fn(), write: vi.fn(() => true), end: vi.fn(),
    writeHead: (s: number) => { status = s; },
  } as unknown as ServerResponse;
  const req = { headers: {}, socket: { remoteAddress: '203.0.113.9' }, on: vi.fn(), url: path } as unknown as IncomingMessage;
  await runWithUser({ principalName: 'user-1', idp: 'aad', storageUserId: 'user-1', isAnonymous: false } as never,
    () => handlers[`POST ${path}`](req, res, body));
  return status;
}
const chat = () => post('/api/ai/chat-stream', { messages: [{ role: 'user', content: 'hi' }], model: OTHER });
const oped = () => post('/api/oped-sets', { topic: 'AI safety', params: { model: OTHER, wordCount: 800 }, povs: ['accelerationist'] });
const chatModel = () => S.records.find(r => r.type === 'ai.request')?.data.model;

const env = process.env.FREE_TIER_GEMINI_KEY;
beforeEach(() => { process.env.FREE_TIER_GEMINI_KEY = 'AIzaFAKE-NOT-A-KEY'; S.keys = []; S.records = []; S.daily = []; S.funded = []; });
afterEach(() => { if (env === undefined) delete process.env.FREE_TIER_GEMINI_KEY; else process.env.FREE_TIER_GEMINI_KEY = env; });

describe('t/3697: the free model and token allowance on the chat stream and op-ed routes', () => {
  it('chat stream, no key: the free model and the free daily tokens', async () => {
    expect(await chat()).toBe(429);
    expect(chatModel()).toBe(getConfig().tiers.free.pinnedModel);
    expect(S.daily).toEqual([getConfig().tiers.free.tokensPerDay]);
  });

  it('chat stream, a stored Gemini key: the model asked for', async () => {
    S.keys = ['AIza-own'];
    expect(await chat()).toBe(429);
    expect(chatModel()).toBe(OTHER);
    expect(S.daily).toEqual([getConfig().tiers.byok.tokensPerDay]);
  });

  it('op-ed, no key: funded on the free model', async () => {
    expect(await oped()).toBe(418);
    expect(S.funded).toEqual([getConfig().tiers.free.pinnedModel]);
  });

  it('op-ed, a stored Gemini key: the model asked for', async () => {
    S.keys = ['AIza-own'];
    expect(await oped()).toBe(418);
    expect(S.funded).toEqual([OTHER]);
  });
});
