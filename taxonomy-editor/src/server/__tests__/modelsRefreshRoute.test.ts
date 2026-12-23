// @vitest-environment node

/**
 * t/4162 Part 2 (T2/SO; TL p/522#398) — route-level gating for `POST /api/models/refresh`:
 * Zod validation (malformed body → 400), and `accept` (the actual write path) now requires
 * admin via the real `requireAdmin` (not mocked — same pattern as dataPullAdminGate.test.ts:
 * real `isAdmin()` reading `ADMIN_USERS` + ALS via `runWithUser`). `principal` is always
 * host-set inside `ai.refreshAIModels` (t/4162#1/#3 C3, covered in refreshAIModels.test.ts) —
 * not re-tested here. A Zod-valid plain/dryRun body passes through unchanged (dryRun-coercion
 * is ai.refreshAIModels's own concern, refreshAIModels.test.ts).
 *
 * Six SO-designed arms (t/4162#1): (1) admin accept → passes through to refreshAIModels here;
 * (2) non-admin accept → 403, nothing reaches refreshAIModels, here; (3) anonymous → 403, already
 * covered globally by accessControl's isAnonBlockedRoute (accessControl.test.ts), not this
 * route's own gate; (4) malformed → 400, here; (5) non-admin non-dryRun without accept →
 * coerced, covered in refreshAIModels.test.ts (the route passes the body through unchanged,
 * covered by the "plain refresh" test here); (6) a hand-edited/stale proposal → refused
 * `proposal-changed`, the lib already does this (modelDiscovery.ts) — the route-level test here
 * confirms the route surfaces that result unchanged, not re-testing the lib's own refusal logic.
 *
 * SO finding (e/334#2), TL ruling A1 (p/522#430): on hosted (STORAGE_MODE=github-api), a hosted
 * `accept` would write a container-local, non-durable copy of ai-models.json — refused with 409
 * ACCEPT_NOT_DURABLE_ON_HOSTED before ever reaching refreshAIModels. Desktop/local (filesystem
 * mode) keeps the admin-gated accept from arm 1 above. STORAGE_MODE is mocked explicitly in all
 * arms below rather than relying on the test runner's implicit default.
 *
 * SO follow-up (e/334#4, the t/4229 trap): STORAGE_MODE alone fails open during the prod
 * rollback runbook, which sets STORAGE_MODE=filesystem on HOSTED prod — isLocalDeployment()
 * (config.ts) adds the NODE_ENV!=='production' check. The filesystem-plus-production arm below
 * proves the gate still refuses in that exact state, not just under github-api.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const refreshAIModelsMock = vi.hoisted(() => vi.fn(async () => ({ written: false, dryRun: true, totalModels: 0 })));
vi.mock('../ai/aiBackends.js', () => ({ refreshAIModels: refreshAIModelsMock }));

// isLocalDeployment is a function closing over config.ts's real module-scope STORAGE_MODE —
// overriding the exported STORAGE_MODE getter alone does NOT change what isLocalDeployment()
// (called internally by the route) evaluates, so it's overridden explicitly here too, computed
// from the same mocked mode + the real process.env.NODE_ENV (the SO's filesystem-plus-production trap).
const storageModeMock = vi.hoisted(() => ({ current: 'filesystem' as 'filesystem' | 'github-api' }));
vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return {
    ...actual,
    get STORAGE_MODE() { return storageModeMock.current; },
    isLocalDeployment: () => storageModeMock.current === 'filesystem' && process.env.NODE_ENV !== 'production',
  };
});

import { runWithUser, type UserContext } from '../security/userContext.js';
import type { ServerCtx } from '../routes/context.js';
import { createRouter, type Handler } from '../httpKit.js';
import { registerDataRoutes } from '../routes/data.js';

interface InvokeResult { status: number; body: unknown }

function asUser<T>(storageUserId: string, fn: () => T): T {
  const c: UserContext = { principalName: storageUserId, idp: 'github', storageUserId, stableId: `github:${storageUserId}`, isAnonymous: false };
  return runWithUser(c, fn);
}

async function postRefresh(body: unknown, userId?: string): Promise<InvokeResult> {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerDataRoutes(createRouter(routes), { serverRecorder: { record: vi.fn() } } as unknown as ServerCtx);
  const route = routes.find(r => r.path === '/api/models/refresh' && r.method === 'POST');
  if (!route) throw new Error('POST /api/models/refresh route not registered');

  const req = { url: '/api/models/refresh', method: 'POST', headers: {}, socket: {} } as unknown as IncomingMessage;
  const result: InvokeResult = { status: 200, body: undefined };
  const res = {
    writableEnded: false, headersSent: false,
    setHeader() {}, getHeader() { return undefined; },
    writeHead(s: number) { result.status = s; this.headersSent = true; return this; },
    end(b?: string) { result.body = b ? JSON.parse(b) : undefined; this.writableEnded = true; },
  } as unknown as ServerResponse;

  const run = () => route.handler(req, res, body);
  await (userId ? asUser(userId, run) : run());
  return result;
}

const PROPOSAL = { catalogFingerprint: 'fp1', hash: 'h1', changes: [], addedIds: ['m-new'], removedIds: [], apiModelIdChanges: [{ id: 'm', from: 'm-1', to: 'm-2' }], labelChanges: [] }; // t/3005
const ACCEPT_BODY = { accept: { proposal: PROPOSAL, approvedBy: 'Alice', reason: 'r' } };

const ADMIN_ID = 'admin-user';
let prevAdminUsers: string | undefined;

beforeEach(() => {
  refreshAIModelsMock.mockClear();
  storageModeMock.current = 'filesystem';
  prevAdminUsers = process.env.ADMIN_USERS;
  process.env.ADMIN_USERS = `github:${ADMIN_ID}`; // t/4328: idp-qualified entry
});
afterEach(() => { if (prevAdminUsers === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = prevAdminUsers; });

describe('POST /api/models/refresh — Part 2: admin-gated accept (t/4162, t/4234)', () => {
  it('a malformed body (unknown key) gets 400 and never reaches refreshAIModels', async () => {
    const res = await postRefresh({ bogusField: true }, ADMIN_ID);
    expect(res.status).toBe(400);
    expect(refreshAIModelsMock).not.toHaveBeenCalled();
  });

  it('(arm 1) admin + accept, LOCAL (filesystem mode) → passes through to refreshAIModels, no 403', async () => {
    storageModeMock.current = 'filesystem';
    refreshAIModelsMock.mockResolvedValueOnce({ written: true, dryRun: false, totalModels: 3 });
    const res = await postRefresh(ACCEPT_BODY, ADMIN_ID);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ written: true, dryRun: false, totalModels: 3 });
    expect(refreshAIModelsMock).toHaveBeenCalledWith(ACCEPT_BODY);
  });

  it('(SO e/334#4, the t/4229 trap) STORAGE_MODE=filesystem on HOSTED PROD (NODE_ENV=production, prod rollback runbook) → still refused 409, not a false-open local-allow', async () => {
    storageModeMock.current = 'filesystem'; // the rollback runbook's exact state — mode alone would fail open here
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const res = await postRefresh(ACCEPT_BODY, ADMIN_ID);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'ACCEPT_NOT_DURABLE_ON_HOSTED' });
      expect(refreshAIModelsMock).not.toHaveBeenCalled();
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('(SO e/334#2, TL A1) admin + accept, HOSTED (github-api mode) → 409 ACCEPT_NOT_DURABLE_ON_HOSTED, nothing written', async () => {
    storageModeMock.current = 'github-api';
    const res = await postRefresh(ACCEPT_BODY, ADMIN_ID);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'ACCEPT_NOT_DURABLE_ON_HOSTED' });
    expect(refreshAIModelsMock).not.toHaveBeenCalled();
  });

  it('a plain/dry-run refresh (no accept) still works on hosted — only accept is refused', async () => {
    storageModeMock.current = 'github-api';
    const res = await postRefresh({ dryRun: true }, ADMIN_ID);
    expect(res.status).toBe(200);
    expect(refreshAIModelsMock).toHaveBeenCalledWith({ dryRun: true });
  });

  it('(arm 2) non-admin + accept → 403, nothing written', async () => {
    const res = await postRefresh(ACCEPT_BODY, 'someone-else');
    expect(res.status).toBe(403);
    expect(refreshAIModelsMock).not.toHaveBeenCalled();
  });

  it('(arm 2) no-context (_local) + accept is also rejected', async () => {
    const res = await postRefresh(ACCEPT_BODY);
    expect(res.status).toBe(403);
    expect(refreshAIModelsMock).not.toHaveBeenCalled();
  });

  it('(arm 6) a stale/hand-edited proposal is surfaced as proposal-changed, unchanged, not an error', async () => {
    const refusal = { reason: 'proposal-changed', accepted: PROPOSAL, recomputed: { ...PROPOSAL, hash: 'h2' } };
    refreshAIModelsMock.mockResolvedValueOnce(refusal);
    const res = await postRefresh(ACCEPT_BODY, ADMIN_ID);
    expect(res.status).toBe(200); // not an HTTP error — a structured refusal in the 200 body
    expect(res.body).toEqual(refusal);
  });

  it('(arm 5) a plain refresh (no accept) passes the parsed body through to refreshAIModels for any signed-in caller', async () => {
    const res = await postRefresh({ dryRun: false }, 'someone-else');
    expect(res.status).toBe(200);
    expect(refreshAIModelsMock).toHaveBeenCalledWith({ dryRun: false });
  });

  it('a missing body (undefined) is treated as a plain refresh, not a parse failure', async () => {
    const res = await postRefresh(undefined, ADMIN_ID);
    expect(res.status).toBe(200);
    expect(refreshAIModelsMock).toHaveBeenCalledWith({});
  });
});
