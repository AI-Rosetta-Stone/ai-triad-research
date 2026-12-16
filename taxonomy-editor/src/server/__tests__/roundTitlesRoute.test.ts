// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293: POST /api/debates/:id/round-titles, the hosted run of the round titles pass. Fake deps stand in for the stored debate, the pass, the
// budget and the save; the route's own decisions are what is tested: who may call, when a run is due, the spend and limit gates (a limit is a
// 200 'skipped', never an error), one run in flight per debate, and the versioned server write.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const logWarn = vi.hoisted(() => vi.fn());
const recorded = vi.hoisted(() => [] as unknown[]);
vi.mock('../logger.js', () => ({
  log: { api: { warn: logWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }, server: { warn: logWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } },
  getRequestId: () => 'r', getRequestContext: () => undefined,
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: unknown) => recorded.push(e) }) }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerRoundTitlesRoutes, type RoundTitlesDeps } from '../routes/roundTitles.js';

const PATH = '/api/debates/:id/round-titles';
const SYNTH = { id: 'e9', speaker: 'system', type: 'concluding', content: 'done' };
const DUE = (over: Record<string, unknown> = {}) => ({ id: 'd1', topic: { final: 'Should AI be paused?' }, transcript: [{ id: 'e1', type: 'opening', speaker: 'a', content: 'x' }, SYNTH], _saveVersion: 4, ...over });
const TITLES = { model: 'm', generated_at: 't', items: [{ entry_id: 'e1', round: 1, title: 'Pausing costs lives now' }] };
const STORED_RESULT = { round_titles: TITLES, round_titles_attempt: { at: 't', outcome: 'stored' } };
const PLAN = { model: 'gemini-3.5-flash-lite', maxTokens: 2048, timeoutMs: 30000, temperature: 0.2, pricing: { inputPer1M: 0.3, outputPer1M: 2.5 }, estimateMicroUsd: 5_000 };

type Res = ServerResponse & { statusCode: number; body: string; headers: Record<string, string> };
function res(): Res {
  const r = { statusCode: 0, body: '', headers: {} as Record<string, string>, writableEnded: false, headersSent: false,
    writeHead(s: number, h?: Record<string, string>) { r.statusCode = s; Object.assign(r.headers, h ?? {}); r.headersSent = true; return r; },
    setHeader(k: string, v: string) { r.headers[k] = v; }, write() { return true; }, end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; } };
  return r as unknown as Res;
}
const req = (url: string) => ({ url, method: 'POST', headers: {}, socket: { remoteAddress: '10.0.0.1' } } as unknown as IncomingMessage);

interface Rig {
  deps: RoundTitlesDeps; saved: { debateId: string; fields: Record<string, unknown>; version: number }[];
  stored: { value: Record<string, unknown> | null }; run: ReturnType<typeof vi.fn>; admit: ReturnType<typeof vi.fn>; settle: ReturnType<typeof vi.fn>; plan: ReturnType<typeof vi.fn>;
  call: (url?: string, body?: unknown) => Promise<Res>;
}
function rig(over: Partial<RoundTitlesDeps> = {}): Rig {
  const stored = { value: DUE() as Record<string, unknown> | null };
  const saved: Rig['saved'] = [];
  const run = vi.fn(async () => ({ result: STORED_RESULT, usage: { inputTokens: 1000, outputTokens: 400 }, servedModel: 'gemini-3.5-flash-lite' }));
  const admit = vi.fn(async () => ({ admitted: true as const, reservation: { day: '2026-12-16', adminKey: 'k', estimateMicroUsd: 5_000 }, countToday: 1 }));
  const settle = vi.fn(async () => undefined);
  const plan = vi.fn(() => PLAN);
  const deps: RoundTitlesDeps = {
    isAnonymous: () => false, userId: () => 'alice', loadStored: async () => (stored.value === null ? null : { ...stored.value }),
    plan: plan as never, run: run as never, admit: admit as never, settle: settle as never,
    limits: () => ({ perUserPerDay: 20, dailyUsdCap: 1 }), saveFields: async (debateId, fields, version) => { saved.push({ debateId, fields, version }); },
    now: () => new Date('2026-12-16T10:00:00Z'), ...over,
  };
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerRoundTitlesRoutes(createRouter(routes as never) as never, {} as never, deps);
  const handler = routes.find(r => r.method === 'POST' && r.path === PATH)!.handler;
  return { deps, saved, stored, run, admit, settle, plan, call: async (url = '/api/debates/d1/round-titles', body: unknown = {}) => { const r = res(); await handler(req(url), r, body); return r; } };
}
const bodyOf = (r: Res) => JSON.parse(r.body) as Record<string, unknown>;

beforeEach(() => { logWarn.mockClear(); recorded.length = 0; });

describe('who may call, and which debate', () => {
  it('an anonymous session is 403 anon_route_blocked and nothing is read or run', async () => {
    const r = rig({ isAnonymous: () => true }); const out = await r.call();
    expect(out.statusCode).toBe(403);
    expect(bodyOf(out)).toMatchObject({ reason: 'anon_route_blocked' });
    expect(r.run).not.toHaveBeenCalled(); expect(r.admit).not.toHaveBeenCalled();
  });

  it.each(['/api/debates/%00/round-titles', '/api/debates/__proto__/round-titles', '/api/debates/a%2Fb/round-titles', '/api/debates/-x/round-titles', '/api/debates/%E0%A4%A/round-titles'])('%s is a 400 and nothing runs', async (url) => {
    const r = rig(); const out = await r.call(url);
    expect(out.statusCode).toBe(400);
    expect(r.run).not.toHaveBeenCalled();
  });

  it('a debate the caller cannot load (not theirs, not stored) is 404', async () => {
    const r = rig(); r.stored.value = null;
    expect((await r.call()).statusCode).toBe(404);
    expect(r.run).not.toHaveBeenCalled();
  });
});

describe('when a run is due (Debate Engine\'s one rule)', () => {
  it.each([
    ['no synthesis yet', DUE({ transcript: [{ id: 'e1', type: 'opening', speaker: 'a', content: 'x' }] })],
    ['round_titles already stored', DUE({ round_titles: TITLES })],
    ['an attempt already recorded', DUE({ round_titles_attempt: { at: 't', outcome: 'failed' } })],
  ])('%s: due:false, the stored fields come back, and the plan, the budget and the pass are not touched', async (_n, debate) => {
    const r = rig(); r.stored.value = debate;
    const out = await r.call(); const b = bodyOf(out);
    expect(out.statusCode).toBe(200);
    expect(b.due).toBe(false);
    expect(r.plan).not.toHaveBeenCalled(); expect(r.admit).not.toHaveBeenCalled(); expect(r.run).not.toHaveBeenCalled(); expect(r.saved).toHaveLength(0);
    expect(out.headers['Cache-Control']).toBe('no-store');
  });

  it('a stored result is returned as it is stored', async () => {
    const r = rig(); r.stored.value = DUE({ round_titles: TITLES, round_titles_attempt: { at: 't', outcome: 'stored' } });
    expect(bodyOf(await r.call())).toMatchObject({ due: false, round_titles: TITLES, round_titles_attempt: { outcome: 'stored' } });
  });
});

describe('a due run on the server\'s key', () => {
  it('is admitted by the budget (20 a day, $1.00, the plan\'s estimate), runs on the STORED topic and transcript, is written at the stored version and returned', async () => {
    const r = rig(); const out = await r.call(); const b = bodyOf(out);
    expect(out.statusCode).toBe(200);
    expect(r.admit).toHaveBeenCalledWith('alice', { perCallerPerDay: 20, dailyCapMicroUsd: 1_000_000, estimateMicroUsd: 5_000 }, new Date('2026-12-16T10:00:00Z'));
    const [input, , key] = r.run.mock.calls[0];
    expect(input).toEqual({ debateId: 'd1', topic: 'Should AI be paused?', transcript: DUE().transcript });
    expect(key).toBeUndefined();
    expect(r.saved).toHaveLength(1);
    expect(r.saved[0].version).toBe(4);
    expect(r.saved[0].debateId).toBe('d1');
    expect(r.saved[0].fields).toEqual(STORED_RESULT); // ONLY the two fields, never the whole debate
    expect(b).toMatchObject({ due: true, stored: true, round_titles: TITLES, round_titles_attempt: { outcome: 'stored' } });
    expect(out.headers['Cache-Control']).toBe('no-store');
  });

  it('the reservation is settled with the cost of the tokens the run reported (USD per 1M times tokens is micro-dollars)', async () => {
    const r = rig(); await r.call();
    expect(r.settle).toHaveBeenCalledTimes(1);
    expect(r.settle).toHaveBeenCalledWith({ day: '2026-12-16', adminKey: 'k', estimateMicroUsd: 5_000 }, Math.round(1000 * 0.3 + 400 * 2.5), false);
  });

  it('a limit (per user) is a 200 skipped, not an error: not stored, not run, one WARN', async () => {
    const r = rig(); r.admit.mockResolvedValue({ admitted: false, reason: 'caller_daily', limit: 20, resetsAt: '2026-12-17T00:00:00.000Z' });
    const out = await r.call();
    expect(out.statusCode).toBe(200);
    expect(bodyOf(out)).toMatchObject({ due: true, stored: false, round_titles_attempt: { outcome: 'skipped', reason: 'user-daily-limit' } });
    expect(r.run).not.toHaveBeenCalled(); expect(r.saved).toHaveLength(0);
    expect(logWarn).toHaveBeenCalled();
    expect(JSON.stringify(logWarn.mock.calls)).toContain('caller_daily');
  });

  it('the site budget is the same: skipped, reason site-daily-budget', async () => {
    const r = rig(); r.admit.mockResolvedValue({ admitted: false, reason: 'server_budget', limit: 1_000_000, resetsAt: 'x' });
    expect(bodyOf(await r.call())).toMatchObject({ stored: false, round_titles_attempt: { outcome: 'skipped', reason: 'site-daily-budget' } });
    expect(r.saved).toHaveLength(0);
  });

  it('a budget that cannot be checked fails CLOSED as skipped (never a run, never an error)', async () => {
    const r = rig(); r.admit.mockRejectedValue(Object.assign(new Error('blob down /secret/path'), { code: 'JSON_DOC_READ_FAILED' }));
    const out = await r.call();
    expect(out.statusCode).toBe(200);
    expect(bodyOf(out)).toMatchObject({ round_titles_attempt: { outcome: 'skipped', reason: 'budget-unavailable' } });
    expect(r.run).not.toHaveBeenCalled();
    expect(JSON.stringify(logWarn.mock.calls)).toContain('JSON_DOC_READ_FAILED');
    expect(JSON.stringify(logWarn.mock.calls)).not.toContain('/secret/path');
  });

  it('a model that cannot be priced is not admitted (nothing to reserve) and the pass itself records skipped or disabled', async () => {
    const r = rig(); r.plan.mockReturnValue({ ...PLAN, pricing: undefined, estimateMicroUsd: null });
    r.run.mockResolvedValue({ result: { round_titles_attempt: { at: 't', outcome: 'skipped', reason: 'no-price' } }, usage: { inputTokens: 0, outputTokens: 0 }, servedModel: undefined });
    const out = await r.call();
    expect(r.admit).not.toHaveBeenCalled();
    expect(r.run).toHaveBeenCalledTimes(1);
    expect(bodyOf(out)).toMatchObject({ stored: true, round_titles_attempt: { outcome: 'skipped' } }); // a missing price is permanent for the debate: the attempt is stored
  });

  it.each([['null', null], ['NaN', Number.NaN], ['negative', -5], ['zero', 0], ['Infinity', Number.POSITIVE_INFINITY]])(
    'a priced model with a %s estimate is skipped (budget-unavailable): nothing is reserved, the pass is NEVER run, nothing is stored (TL p/32#789)', async (_n, estimate) => {
      const r = rig(); r.plan.mockReturnValue({ ...PLAN, estimateMicroUsd: estimate });
      const out = await r.call();
      expect(out.statusCode).toBe(200);
      expect(bodyOf(out)).toMatchObject({ due: true, stored: false, round_titles_attempt: { outcome: 'skipped', reason: 'budget-unavailable' } });
      expect(r.run).not.toHaveBeenCalled();
      expect(r.admit).not.toHaveBeenCalled();
      expect(r.saved).toHaveLength(0);
    });

  it('a settle that throws loses nothing: the result is written and returned, the failure is a WARN with a code only', async () => {
    const r = rig(); r.settle.mockRejectedValue(Object.assign(new Error('blob down /secret/path'), { code: 'SETTLE_BOOM' }));
    const out = await r.call();
    expect(out.statusCode).toBe(200);
    expect(bodyOf(out)).toMatchObject({ due: true, stored: true, round_titles: TITLES });
    expect(r.saved).toHaveLength(1);
    expect(JSON.stringify([logWarn.mock.calls, recorded])).toContain('SETTLE_BOOM');
    expect(JSON.stringify([logWarn.mock.calls, recorded])).not.toContain('/secret/path');
  });

  it('the result is written BEFORE the budget is settled', async () => {
    const order: string[] = [];
    const r = rig({ saveFields: async () => { order.push('write'); } }); r.settle.mockImplementation(async () => { order.push('settle'); });
    await r.call();
    expect(order).toEqual(['write', 'settle']);
  });

  it('the request body (a caller key) is never logged, even when the run fails and the save fails', async () => {
    const r = rig({ saveFields: async () => { throw Object.assign(new Error('x'), { code: 'SAVE_BOOM' }); } });
    r.run.mockResolvedValue({ result: { round_titles_attempt: { at: 't', outcome: 'failed' } }, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: undefined });
    await r.call('/api/debates/d1/round-titles', { apiKey: 'sk-CANARY-SECRET-123' });
    r.run.mockRejectedValueOnce(new Error('boom'));
    await r.call('/api/debates/d1/round-titles', { apiKey: 'sk-CANARY-SECRET-123' });
    expect(JSON.stringify([logWarn.mock.calls, recorded])).not.toContain('CANARY');
  });

  it.each([
    ['disabled', { at: 't', outcome: 'disabled', reason: 'no-model' }, { inputTokens: 0, outputTokens: 0 }, true],
    ['skipped (cost over the cap)', { at: 't', outcome: 'skipped', reason: 'cost-over-cap' }, { inputTokens: 0, outputTokens: 0 }, true],
    ['failed with no tokens reported (a call was made)', { at: 't', outcome: 'failed' }, { inputTokens: 0, outputTokens: 0 }, false],
  ])('settling a run that %s: released=%s', async (_n, attempt, usage, released) => {
    const r = rig(); r.run.mockResolvedValue({ result: { round_titles_attempt: attempt }, usage, servedModel: undefined });
    await r.call();
    expect(r.settle).toHaveBeenCalledWith(expect.anything(), 5_000, released);
  });

  it('a failed run is STORED (a debate is asked once): only the attempt, never round_titles', async () => {
    const r = rig(); r.run.mockResolvedValue({ result: { round_titles_attempt: { at: 't', outcome: 'failed', reason: 'bad-json' } }, usage: { inputTokens: 900, outputTokens: 10 }, servedModel: 'm' });
    const b = bodyOf(await r.call());
    expect(b).toMatchObject({ stored: true, round_titles_attempt: { outcome: 'failed' } });
    expect(b).not.toHaveProperty('round_titles');
    expect(r.saved[0].fields).not.toHaveProperty('round_titles');
  });
});

describe('a run on the caller\'s own key', () => {
  it('is not counted: no admission, no settlement; the key reaches the pass and nothing else', async () => {
    const r = rig(); const out = await r.call('/api/debates/d1/round-titles', { apiKey: 'MY-OWN-KEY' });
    expect(r.admit).not.toHaveBeenCalled(); expect(r.settle).not.toHaveBeenCalled();
    expect(r.run.mock.calls[0][2]).toBe('MY-OWN-KEY');
    expect(out.body).not.toContain('MY-OWN-KEY');
    expect(JSON.stringify([logWarn.mock.calls, recorded])).not.toContain('MY-OWN-KEY');
  });

  it.each([[''], [123], [null], ['x'.repeat(513)]])('a key that is not a usable string (%j) is the server\'s case', async (key) => {
    const r = rig(); await r.call('/api/debates/d1/round-titles', { apiKey: key });
    expect(r.admit).toHaveBeenCalledTimes(1);
    expect(r.run.mock.calls[0][2]).toBeUndefined();
  });
});

describe('one run in flight per debate', () => {
  it('a second request for the same debate while one runs is 409 round_titles_in_progress; a later one is free', async () => {
    let release!: (v: unknown) => void;
    const r = rig(); r.run.mockImplementation(() => new Promise((res2) => { release = res2; }));
    const first = r.call(); await new Promise<void>((s) => setImmediate(s));
    const second = await r.call();
    expect(second.statusCode).toBe(409);
    expect(bodyOf(second)).toMatchObject({ code: 'round_titles_in_progress' });
    release({ result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' }); await first;
    r.stored.value = DUE();
    r.run.mockResolvedValue({ result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' });
    expect((await r.call()).statusCode).toBe(200);
  });

  it('another USER on the same debate id is not blocked (the mark is per user and debate)', async () => {
    const releases: ((v: unknown) => void)[] = [];
    let who = 'alice';
    const r = rig({ userId: () => who }); r.run.mockImplementation(() => new Promise((res2) => { releases.push(res2); }));
    const first = r.call(); await new Promise<void>((s) => setImmediate(s));
    who = 'bob';
    const other = r.call(); await new Promise<void>((s) => setImmediate(s));
    expect(releases).toHaveLength(2);
    for (const release of releases) release({ result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' });
    expect((await other).statusCode).toBe(200);
    expect((await first).statusCode).toBe(200);
  });

  it('another debate is not blocked', async () => {
    const releases: ((v: unknown) => void)[] = [];
    const r = rig(); r.run.mockImplementation(() => new Promise((res2) => { releases.push(res2); }));
    const first = r.call('/api/debates/d1/round-titles'); await new Promise<void>((s) => setImmediate(s));
    const other = r.call('/api/debates/d2/round-titles'); await new Promise<void>((s) => setImmediate(s));
    expect(releases).toHaveLength(2); // the second debate ran while the first was still in flight
    for (const release of releases) release({ result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' });
    expect((await other).statusCode).toBe(200);
    expect((await first).statusCode).toBe(200);
  });

  it('a pass that throws (it should not) is a fixed 500, the reservation is released and the mark is cleared', async () => {
    const r = rig(); r.run.mockRejectedValueOnce(Object.assign(new Error('secret /data/path'), { code: 'BOOM' }));
    const out = await r.call();
    expect(out.statusCode).toBe(500);
    expect(out.body).not.toContain('/data/path');
    expect(r.settle).toHaveBeenCalledWith(expect.anything(), 0, true);
    r.run.mockResolvedValue({ result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' });
    expect((await r.call()).statusCode).toBe(200); // not stuck in flight
    expect(JSON.stringify([logWarn.mock.calls, recorded])).toContain('BOOM');
    expect(JSON.stringify([logWarn.mock.calls, recorded])).not.toContain('/data/path');
  });
});

describe('the write is the server\'s own and loses to a concurrent client save', () => {
  const conflict = () => Object.assign(new Error('c'), { code: 'VERSION_CONFLICT' });

  it('one lost race: the debate is read again and written at its NEW version, keeping the client\'s change', async () => {
    const r = rig(); let calls = 0;
    r.deps.saveFields = async (debateId, fields, version) => {
      calls++;
      if (calls === 1) { r.stored.value = DUE({ _saveVersion: 5, title: 'edited meanwhile' }); throw conflict(); }
      r.saved.push({ debateId, fields, version });
    };
    const b = bodyOf(await r.call());
    expect(r.saved).toHaveLength(1);
    expect(r.saved[0].version).toBe(5);
    expect(Object.keys(r.saved[0].fields).sort()).toEqual(['round_titles', 'round_titles_attempt']);
    expect(b.stored).toBe(true);
  });

  it('a conflict from the storage layer (code version_conflict, statusCode 409) counts as a lost race and is retried at the NEW version', async () => {
    for (const err of [{ code: 'version_conflict' }, { statusCode: 409 }, { httpStatus: 409 }]) {
      const r = rig(); let calls = 0;
      r.deps.saveFields = async (debateId, fields, version) => { calls++; if (calls === 1) { r.stored.value = DUE({ _saveVersion: 9 }); throw Object.assign(new Error('x'), err); } r.saved.push({ debateId, fields, version }); };
      await r.call();
      expect(r.saved).toHaveLength(1);
      expect(r.saved[0].version).toBe(9);
    }
  });

  it('two lost races: the result is returned but not stored (stored:false), after exactly two attempts', async () => {
    const r = rig(); let attempts = 0; r.deps.saveFields = async () => { attempts++; throw conflict(); };
    const b = bodyOf(await r.call());
    expect(attempts).toBe(2);
    expect(b).toMatchObject({ stored: false, round_titles: TITLES });
  });

  it('another save error is a WARN with its code, no retry, and the answer still says what the pass made', async () => {
    const r = rig(); let attempts = 0; r.deps.saveFields = async () => { attempts++; throw Object.assign(new Error('/secret'), { code: 'EACCES' }); };
    const out = await r.call();
    expect(out.statusCode).toBe(200);
    expect(attempts).toBe(1);
    expect(bodyOf(out)).toMatchObject({ stored: false });
    expect(JSON.stringify(logWarn.mock.calls)).toContain('EACCES');
    expect(JSON.stringify(logWarn.mock.calls)).not.toContain('/secret');
  });

  it('a debate that got titles or an attempt while the pass ran is not overwritten; its fields come back', async () => {
    const r = rig(); r.run.mockImplementation(async () => { r.stored.value = DUE({ round_titles_attempt: { at: 'other', outcome: 'failed' } }); return { result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' }; });
    const b = bodyOf(await r.call());
    expect(r.saved).toHaveLength(0);
    expect(b).toMatchObject({ stored: false, round_titles_attempt: { at: 'other', outcome: 'failed' } });
  });

  it('a debate that got round_titles (and no attempt) while the pass ran is not overwritten either: asked once (t/2339 once-only)', async () => {
    const r = rig(); r.run.mockImplementation(async () => { r.stored.value = DUE({ round_titles: TITLES }); return { result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' }; });
    const b = bodyOf(await r.call());
    expect(r.saved).toHaveLength(0);
    expect(b).toMatchObject({ stored: false, round_titles: TITLES });
  });

  it('a debate deleted while the pass ran is not written back', async () => {
    const r = rig(); r.run.mockImplementation(async () => { r.stored.value = null; return { result: STORED_RESULT, usage: { inputTokens: 1, outputTokens: 1 }, servedModel: 'm' }; });
    expect(bodyOf(await r.call())).toMatchObject({ stored: false });
    expect(r.saved).toHaveLength(0);
  });
});
