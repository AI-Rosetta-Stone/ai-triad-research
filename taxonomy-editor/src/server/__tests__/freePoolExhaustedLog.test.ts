// @vitest-environment node
// t/3737: the line written when the free pool's daily limit refuses a request: which limit, the count, and no personal data.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ServerResponse } from 'http';

const S = vi.hoisted(() => ({ warn: [] as Array<[Record<string, unknown>, string]>, store: null as unknown }));
vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn((o: Record<string, unknown>, m: string) => { S.warn.push([o, m]); }), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../featureFlags.js', async (orig) => ({ ...(await orig<typeof import('../featureFlags.js')>()), isFreePoolBudgetEnforced: () => true }));
vi.mock('../storage/freePoolBudget.js', async (orig) => ({ ...(await orig<typeof import('../storage/freePoolBudget.js')>()), getFreePoolBudget: () => S.store }));

import { reserveFreePoolCall, reserveFreePoolCallInBand, admitOrDrawDownDebateCall } from '../ai/freePoolBudgetGate.js';
import { admitOpEdRun } from '../ai/opedPoolAdmission.js';
import { noteFreePoolExhausted, _resetFreePoolExhaustedLogForTest, EXHAUSTED_LOG_WINDOW_MS } from '../ai/freePoolExhaustedLog.js';
import { runWithUser } from '../security/userContext.js';

const RESETS = '2026-12-31T00:00:00.000Z';
const full = { callsUsed: 100, callsCap: 100, tokensUsed: 10, tokensHeld: 0, tokensDrawn: 10, tokensCap: 1_000_000, day: '2026-12-30' };
const refused = { ok: false as const, reason: 'daily_cap' as const, resetsAt: RESETS };
const storeWith = (headroom: () => Promise<unknown>) => ({ reserve: async () => refused, reserveForKey: async () => refused, headroom });
const lines = () => S.warn.filter(([o]) => o.event === 'free-pool-exhausted').map(([o]) => o);
const res = () => ({ writeHead: vi.fn(), end: vi.fn(), setHeader: vi.fn() }) as unknown as ServerResponse;
const settle = () => new Promise<void>((r) => setImmediate(r));
const asUser = <T>(isAnonymous: boolean, fn: () => Promise<T>): Promise<T> =>
  runWithUser({ principalName: 'secret.person@example.invalid', idp: 'aad', storageUserId: 'storage-id-123', isAnonymous } as never, fn) as Promise<T>;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); S.warn = []; S.store = storeWith(async () => full); _resetFreePoolExhaustedLogForTest(); });
afterEach(() => { vi.useRealTimers(); });

describe('noteFreePoolExhausted (t/3737)', () => {
  const note = (h: unknown = full) => noteFreePoolExhausted({ headroom: async () => h as typeof full }, { calls: 1, tokens: 2_000 }, RESETS);

  it('says the call limit, used and cap, signed in or not, and the reset time', async () => {
    await asUser(false, () => note());
    expect(lines()).toEqual([{ component: 'free-pool-budget', event: 'free-pool-exhausted', limit: 'calls', used: 100, cap: 100, signed_in: true, resets_at: RESETS, refusals: 1 }]);
  });

  it('says the token limit when the tokens are what ran out', async () => {
    await asUser(true, () => note({ ...full, callsUsed: 1, tokensUsed: 999_000 }));
    expect(lines()[0]).toMatchObject({ limit: 'tokens', used: 999_000, cap: 1_000_000, signed_in: false });
  });

  it('writes one line per window and counts the refusals it did not write', async () => {
    for (let i = 0; i < 4; i++) await note();
    expect(lines()).toHaveLength(1);
    vi.advanceTimersByTime(EXHAUSTED_LOG_WINDOW_MS);
    await note();
    expect(lines().map((l) => l.refusals)).toEqual([1, 4]);
  });

  it('keeps a separate window for each limit', async () => {
    await note();
    await note({ ...full, callsUsed: 1, tokensUsed: 999_000 });
    expect(lines().map((l) => l.limit)).toEqual(['calls', 'tokens']);
  });

  it('still writes the line when the numbers cannot be read', async () => {
    await noteFreePoolExhausted({ headroom: async () => { throw new Error('store down'); } }, { calls: 1, tokens: 2_000 }, RESETS);
    expect(lines()[0]).toMatchObject({ limit: 'unknown', resets_at: RESETS });
  });

  it('holds no user id, name or address', async () => {
    await asUser(false, () => note());
    expect(JSON.stringify(S.warn)).not.toMatch(/secret\.person|storage-id-123|example\.invalid/);
  });
});

describe('every daily-limit refusal writes it (t/3737)', () => {
  it.each([
    ['one call', () => reserveFreePoolCall(res(), 'k')],
    ['a mid-run op-ed call', () => reserveFreePoolCallInBand('k')],
    ['a debate admission', () => admitOrDrawDownDebateCall(res(), 'u', 'd')],
    ['an op-ed admission', () => admitOpEdRun(res(), 'u', 'run', { calls: 5, tokens: 5_000 })],
  ])('%s', async (_name, run) => {
    await run();
    await settle();
    expect(lines()).toHaveLength(1);
    expect(lines()[0]).toMatchObject({ limit: 'calls', resets_at: RESETS });
  });
});
