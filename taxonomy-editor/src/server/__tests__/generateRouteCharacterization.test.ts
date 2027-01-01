// @vitest-environment node
//
// t/1877: POST /api/ai/generate, characterised BEFORE its handler was refactored to CC <= 10. The arms the other generate tests do not
// pin: the debateId stamp, the search flag and the anonymous-debate gate wiring, the pool-funded flag of the daily reserve, the request
// record, the model and timeout overrides, the success record, what the daily hold is settled with (chat and search), the token-budget
// headers, the retry and abort hooks handed to the provider, the cancel record, the 500 record, and the clean-arm `finished` flag.
// The same file passes on the original handler and on the refactored one.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import http from 'http';

const S = vi.hoisted(() => ({
  tier: undefined as unknown, anonApply: false, anonRefuse: false, milestone: null as number | null,
  requestContext: {} as Record<string, unknown>,
  reserveDailyTokens: undefined as unknown, settle: undefined as unknown, searchBlock: undefined as unknown, anonRefuseSpy: undefined as unknown,
  emit: undefined as unknown, generateTextByUsage: undefined as unknown, generateTextWithSearchByUsage: undefined as unknown,
}));
const records: Array<Record<string, any>> = [];
const BYOK = { level: 'byok', allowedBackends: ['gemini', 'claude'], pinnedModel: undefined, limits: { requestsPerMinute: 100, tokensPerDay: 1_000_000 }, serverProvidedKey: false };
const PLATFORM = { ...BYOK, level: 'platform' };

vi.mock('../routes/dailyTokenGate.js', () => {
  const hold = { id: 'h', docName: 'd', keyTag: 't', reserved: 0, limit: 0, inMemory: false };
  S.reserveDailyTokens = vi.fn(async () => ({ ok: true, hold }));
  S.settle = vi.fn(async () => undefined);
  return {
    reserveDailyTokens: (...a: unknown[]) => (S.reserveDailyTokens as any)(...a),
    refuseDailyReserve: vi.fn(),
    settleDailyTokens: (...a: unknown[]) => (S.settle as any)(...a),
    assumedOutputCapTokens: () => 65_536,
    estimateUsage: () => ({ inputTokens: 11, outputTokens: 22 }),
    getDailyTokenBudget: vi.fn(),
    bookDailyTokens: vi.fn(async () => undefined),
    reservePaidFallback: vi.fn(async () => ({ proceed: true, hold: null })),
    estimateCallTokens: () => 2_000,
    dailyTokenBudgetHealth: () => ({ store: 'unused', durable: false }),
  };
});
vi.mock('../ai/proxyTiers.js', () => ({
  resolveTier: () => S.tier,
  isBackendAllowed: () => true,
  parseFreeTierKeys: () => [],
  byokGeminiFallbackApplies: () => false,
}));
S.generateTextByUsage = vi.fn();
S.generateTextWithSearchByUsage = vi.fn();
vi.mock('../ai/aiBackends.js', () => ({
  resolveBackend: (m: string) => { if (m === 'no-such-model') throw new Error('names no backend'); return 'gemini'; },
  generateTextByUsage: (...a: unknown[]) => (S.generateTextByUsage as any)(...a),
  generateTextWithSearchByUsage: (...a: unknown[]) => (S.generateTextWithSearchByUsage as any)(...a),
  is429Error: () => false,
  isContextTooLongError: () => false,
  retryAfterMs: () => 0,
}));
vi.mock('../config.js', () => ({ hasApiKey: async () => true, getPaidGeminiFallbackKey: async () => null, getApiKey: async () => 'test-key' }));
vi.mock('../storage/allowlistStore.js', () => ({ isAllowlisted: () => false }));
vi.mock('../security/rateLimiter.js', () => ({
  checkRate: () => ({ allowed: true }), checkRequestRate: () => ({ allowed: true }), checkTokenLimit: () => ({ allowed: true }),
  recordTokenUsage: () => S.milestone, nextDailyResetUtc: () => '2026-12-11T00:00:00Z',
}));
vi.mock('../../../../lib/ai-client/index.js', () => ({ DEFAULT_MODEL: 'gemini-2.5-flash' }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, any>) => { records.push(r); } }) }));
vi.mock('../logger.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../logger.js')>()), getRequestContext: () => S.requestContext }));
vi.mock('../routes/anonDebateLimits.js', async (importOriginal) => {
  S.anonRefuseSpy = vi.fn(async () => S.anonRefuse);
  return { ...(await importOriginal<typeof import('../routes/anonDebateLimits.js')>()), anonDebateLimitsApply: () => S.anonApply, refuseAnonDebateCall: (...a: unknown[]) => (S.anonRefuseSpy as any)(...a) };
});
vi.mock('../routes/freePoolSearchBlock.js', () => {
  S.searchBlock = vi.fn(() => false);
  return { enforceFreePoolSearchBlock: (...a: unknown[]) => (S.searchBlock as any)(...a) };
});

import { runWithUser, type UserContext } from '../security/userContext.js';
import { createRouter } from '../httpKit.js';
import { registerAiRoutes } from '../routes/ai.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

type CloseCb = () => void;
function mockReq(headers: Record<string, string> = {}): http.IncomingMessage {
  return { headers, socket: { remoteAddress: '127.0.0.1' }, on: () => {} } as unknown as http.IncomingMessage;
}
function mockRes() {
  const closers: CloseCb[] = [];
  const r = {
    statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false, closers,
    writeHead(code: number, hdrs?: Record<string, string>) { r.statusCode = code; if (hdrs) Object.assign(r.headers, hdrs); return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; },
    write() { return true; },
    on(ev: string, cb: CloseCb) { if (ev === 'close') closers.push(cb); return r; },
  };
  return r;
}
function handler() {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => unknown }> = [];
  registerAiRoutes(createRouter(routes as never) as never, { emitToUser: (...a: unknown[]) => (S.emit as any)(...a), topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
  return routes.find(r => r.method === 'POST' && r.path === '/api/ai/generate')!.handler;
}
function asUser<T>(fn: () => T): T {
  const c: UserContext = { principalName: 'user-1', idp: 'aad', storageUserId: 'user-1', isAnonymous: false };
  return runWithUser(c, fn);
}
async function call(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const res = mockRes();
  await asUser(() => handler()(mockReq(headers), res, body));
  return res;
}
const OK = { text: 'hello', tokenUsage: { inputTokens: 3, outputTokens: 4 }, servedModel: 'gemini-2.5-flash' };
const MODEL = 'gemini-2.5-flash';

describe('t/1877: POST /api/ai/generate (arms the other tests do not pin)', () => {
  beforeEach(() => {
    records.length = 0; S.tier = BYOK; S.anonApply = false; S.anonRefuse = false; S.milestone = null; S.requestContext = {};
    (S.generateTextByUsage as any).mockReset(); (S.generateTextWithSearchByUsage as any).mockReset();
    (S.reserveDailyTokens as any).mockClear(); (S.settle as any).mockClear(); (S.searchBlock as any).mockClear(); (S.anonRefuseSpy as any).mockClear();
    S.emit = vi.fn();
    (S.generateTextByUsage as any).mockResolvedValue(OK);
    (S.generateTextWithSearchByUsage as any).mockResolvedValue({ text: 'found', citations: [] });
  });

  it('stamps the debateId on the request context cut to 64 characters, and not an empty one', async () => {
    await call({ prompt: 'q', model: MODEL, debateId: 'd'.repeat(70) });
    expect((S.requestContext.debateId as string).length).toBe(64);
    S.requestContext = {};
    await call({ prompt: 'q', model: MODEL, debateId: '' });
    expect(S.requestContext.debateId).toBeUndefined();
  });

  it('hands the search flag, and only an explicit true, to the free-pool search gate', async () => {
    await call({ prompt: 'q', model: MODEL, debateId: 'dbg', search: true });
    expect((S.searchBlock as any).mock.calls[0].slice(1)).toEqual([false, 'dbg', true]);
    (S.searchBlock as any).mockClear();
    await call({ prompt: 'q', model: MODEL, debateId: 'dbg' });
    expect((S.searchBlock as any).mock.calls[0][3]).toBe(false);
  });

  it('the anonymous-debate check runs only when its flag applies, gets a string debateId or undefined, and a refusal stops the call', async () => {
    S.anonApply = false;
    await call({ prompt: 'q', model: MODEL, debateId: 'dbg' });
    expect(S.anonRefuseSpy).not.toHaveBeenCalled();
    S.anonApply = true;
    await call({ prompt: 'q', model: MODEL, debateId: 'dbg' });
    expect((S.anonRefuseSpy as any).mock.calls[0][1]).toBe('dbg');
    (S.anonRefuseSpy as any).mockClear();
    await call({ prompt: 'q', model: MODEL, debateId: 123 });
    expect((S.anonRefuseSpy as any).mock.calls[0][1]).toBeUndefined();
    S.anonRefuse = true;
    (S.generateTextByUsage as any).mockClear();
    await call({ prompt: 'q', model: MODEL, debateId: 'dbg' });
    expect(S.generateTextByUsage).not.toHaveBeenCalled();
  });

  it('reserves the daily allowance with the prompt bytes, and marks only a platform (or free) call pool-funded', async () => {
    await call({ prompt: 'héllo', model: MODEL });
    let [, , opts] = (S.reserveDailyTokens as any).mock.calls[0];
    expect(opts).toMatchObject({ promptBytes: 6, outputCapTokens: 65_536, poolFunded: false });
    S.tier = PLATFORM;
    (S.reserveDailyTokens as any).mockClear();
    await call({ prompt: 'q', model: MODEL });
    [, , opts] = (S.reserveDailyTokens as any).mock.calls[0];
    expect(opts.poolFunded).toBe(true);
  });

  it('records the request, passes the model and timeout overrides to the provider, and the hooks (retry progress, abort signal)', async () => {
    await call({ prompt: 'hi', model: MODEL, timeout: 5000, debateId: 'dbg' });
    expect(records.find(r => r.type === 'ai.request')).toMatchObject({
      component: 'ai-generate', level: 'info', message: `generate gemini/${MODEL}`,
      data: { model: MODEL, backend: 'gemini', tier: 'byok', promptLength: 2, debateId: 'dbg' },
    });
    const args = (S.generateTextByUsage as any).mock.calls[0];
    expect(args[0]).toBe('server.chat-response');
    expect(args[1]).toEqual({ prompt: 'hi' });
    expect(args[2]).toEqual({ model: MODEL, timeoutMs: 5000 });
    args[3]({ attempt: 2 });
    expect(S.emit).toHaveBeenCalledWith('user-1', 'generate-text-progress', { attempt: 2 });
    expect(args[5]).toBeInstanceOf(AbortSignal);
    (S.generateTextByUsage as any).mockClear();
    await call({ prompt: 'hi', model: MODEL });
    expect((S.generateTextByUsage as any).mock.calls[0][2]).toEqual({ model: MODEL });
  });

  it('a chat success records ai.response, settles the daily hold with the real usage (or the estimate), and sets the budget headers', async () => {
    S.milestone = 80;
    const res = await call({ prompt: 'hi', model: MODEL });
    expect(records.find(r => r.type === 'ai.response')).toMatchObject({
      level: 'info', message: `generate success gemini/${MODEL}`,
      data: { model: MODEL, backend: 'gemini', responseLength: 5, usage: { inputTokens: 3, outputTokens: 4 } },
    });
    expect((S.settle as any).mock.calls.at(-1)[1]).toEqual({ inputTokens: 3, outputTokens: 4 });
    expect(res.headers['X-Token-Budget-Warning']).toBe('80');
    expect(res.headers['X-Token-Budget-Resets']).toBe('2026-12-11T00:00:00Z');
    (S.generateTextByUsage as any).mockResolvedValue({ text: 'x', tokenUsage: undefined, servedModel: undefined });
    await call({ prompt: 'hi', model: MODEL });
    expect((S.settle as any).mock.calls.at(-1)[1]).toEqual({ inputTokens: 11, outputTokens: 22 });
  });

  it('a search success answers the provider result and settles the daily hold with its usage (or the estimate)', async () => {
    (S.generateTextWithSearchByUsage as any).mockResolvedValue({ text: 'found', tokenUsage: { inputTokens: 5, outputTokens: 6 } });
    const res = await call({ prompt: 'hi', model: MODEL, search: true });
    expect(JSON.parse(res.body).text).toBe('found');
    expect((S.settle as any).mock.calls.at(-1)[1]).toEqual({ inputTokens: 5, outputTokens: 6 });
    (S.generateTextWithSearchByUsage as any).mockResolvedValue({ text: 'found' });
    await call({ prompt: 'hi', model: MODEL, search: true });
    expect((S.settle as any).mock.calls.at(-1)[1]).toEqual({ inputTokens: 11, outputTokens: 22 });
    expect(records.some(r => r.message === `generate+search success gemini/${MODEL}`)).toBe(true);
  });

  it('a client disconnect mid-call records ai.cancelled with the request id, answers nothing, and records no failure', async () => {
    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    (S.generateTextByUsage as any).mockRejectedValue(abortErr);
    const res = await call({ prompt: 'hi', model: MODEL }, { 'x-request-id': 'req-77' });
    expect(res.statusCode).toBe(0);
    expect(records.find(r => r.type === 'ai.cancelled')).toMatchObject({
      type: 'ai.cancelled', component: 'ai-generate', level: 'info', message: `generate cancelled (client disconnect): ${MODEL}`,
      data: { model: MODEL, requestId: 'req-77', reason: 'client_disconnect' },
    });
    expect(records.some(r => r.type === 'system.error')).toBe(false);
    expect((S.settle as any).mock.calls.at(-1)[1]).toBeNull(); // the hold is released with zero usage
  });

  it('t/3976: a model id that names no backend answers 400 unknown_model, calls no provider and records no error', async () => {
    const res = await call({ prompt: 'hi', model: 'no-such-model' });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: 'unknown_model', message: 'Choose an AI model from the list for this call.' });
    expect(S.generateTextByUsage).not.toHaveBeenCalled();
    expect(records.some(r => r.level === 'error')).toBe(false);
  });

  it('t/3956: the caller\'s own rejected key answers 424 and does not repeat the provider\'s text', async () => {
    (S.generateTextByUsage as any).mockRejectedValue(new Error('OpenAI API error 401: Incorrect API key provided: sk-abc123456789'));
    const res = await call({ prompt: 'hi', model: MODEL, apiKey: 'sk-abc123456789' });
    expect(res.statusCode).toBe(424); // not 400 or 422: the page consumes those bodies and loses the message
    expect(JSON.parse(res.body)).toEqual({ error: 'api_key_rejected', message: 'OpenAI rejected your API key for this model. Check it in Settings.' });
  });

  it.each(['platform', 'free', 'anonymous'])('t/3958: a rejected server-owned key (%s tier) stays a 500 recorded as an error, so the alert sees it', async (level) => {
    S.tier = { ...BYOK, level };
    (S.generateTextByUsage as any).mockRejectedValue(new Error('OpenAI API error 401: x'));
    const res = await call({ prompt: 'hi', model: MODEL });
    expect(res.statusCode).toBe(500);
    expect(records.find(r => r.type === 'system.error')).toMatchObject({ level: 'error', component: 'ai-generate' });
  });

  it('an unexpected failure answers 500 and records the error with the model and the prompt length', async () => {
    (S.generateTextByUsage as any).mockRejectedValue(new Error('kaput'));
    const res = await call({ prompt: 'four', model: MODEL });
    expect(res.statusCode).toBe(500);
    expect(records.find(r => r.type === 'system.error')).toMatchObject({ level: 'error', component: 'ai-generate', message: 'AI generate failed: Error: kaput', data: { model: MODEL, promptLength: 4 } });
  });

  it('a close after the response was sent does not abort the provider signal (the clean arm)', async () => {
    const res = await call({ prompt: 'hi', model: MODEL });
    const signal = (S.generateTextByUsage as any).mock.calls[0][5] as AbortSignal;
    res.closers.forEach(cb => cb());
    expect(signal.aborted).toBe(false);
  });
});
