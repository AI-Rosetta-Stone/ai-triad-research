// @vitest-environment node
//
// t/4372 (t/4264#2) — POST /api/data/set-root is a desktop/local-server-only feature; refuse it
// on hosted. Keyed on isLocalDeployment() (STORAGE_MODE==='filesystem' && NODE_ENV!=='production'),
// not STORAGE_MODE alone, because the prod rollback runbook can set STORAGE_MODE=filesystem on
// hosted prod (t/4229's exact trap) — same predicate /api/models/refresh's `accept` gate uses.
// STORAGE_MODE is a module-load const, so it's mocked via a controllable getter (NODE_ENV is a
// real env var, set directly per test).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import http from 'http';

const cfgMock = vi.hoisted(() => ({ storageMode: 'filesystem' as string }));
vi.mock('../config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../config.js')>();
  return {
    ...actual,
    get STORAGE_MODE() { return cfgMock.storageMode; },
    isLocalDeployment: () => cfgMock.storageMode === 'filesystem' && process.env.NODE_ENV !== 'production',
  };
});

import { runWithUser, type UserContext } from '../security/userContext.js';
import { createRouter } from '../httpKit.js';
import { registerDataRoutes } from '../routes/data.js';

const ADMIN_ID = 'admin-user';
let prevAdminUsers: string | undefined;
let prevNodeEnv: string | undefined;

function mockRes(): http.ServerResponse & { statusCode: number; body: string } {
  const r = {
    statusCode: 0, body: '', writableEnded: false, headersSent: false,
    writeHead(code: number) { r.statusCode = code; return r; },
    setHeader() {}, write() { return true; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; },
    on() { return r; },
  };
  return r as unknown as http.ServerResponse & { statusCode: number; body: string };
}
function asAdmin<T>(fn: () => T): T {
  const c: UserContext = { principalName: ADMIN_ID, idp: 'github', storageUserId: ADMIN_ID, stableId: `github:${ADMIN_ID}`, isAnonymous: false };
  return runWithUser(c, fn);
}
function setRootHandler(topicIds: string[] = ['ai-policy'], current: () => Promise<unknown> = async () => ({})): (req: unknown, res: unknown, body: unknown) => Promise<void> {
  const routes: Array<{ method: string; path: string; handler: (req: unknown, res: unknown, body: unknown) => Promise<void> }> = [];
  registerDataRoutes(createRouter(routes as never), { serverRecorder: null, topic: { registry: { ids: () => topicIds }, current } } as never);
  return routes.find(r => r.method === 'POST' && r.path === '/api/data/set-root')!.handler;
}

beforeEach(() => {
  prevAdminUsers = process.env.ADMIN_USERS;
  process.env.ADMIN_USERS = `github:${ADMIN_ID}`; // t/4328: idp-qualified entry
  prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test'; // non-production baseline
  cfgMock.storageMode = 'filesystem';
});
afterEach(() => {
  if (prevAdminUsers === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = prevAdminUsers;
  if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
});

describe('POST /api/data/set-root hosted gate (t/4372, t/4264#2)', () => {
  it('filesystem + non-production (genuine desktop/local server): not refused by the gate', async () => {
    const res = mockRes();
    await asAdmin(() => setRootHandler()({}, res, { newRoot: '/does/not/exist' }));
    // Past the gate, it 400s on the nonexistent directory — proves the gate let it through.
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).message).toMatch(/does not exist/);
  });

  it('github-api mode: refused with 409, nothing touches process.env.AI_TRIAD_DATA_ROOT', async () => {
    cfgMock.storageMode = 'github-api';
    const before = process.env.AI_TRIAD_DATA_ROOT;
    const res = mockRes();
    await asAdmin(() => setRootHandler()({}, res, { newRoot: '/does/not/exist' }));
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).code).toBe('SET_ROOT_NOT_SUPPORTED_ON_HOSTED');
    expect(process.env.AI_TRIAD_DATA_ROOT).toBe(before);
  });

  it('filesystem + production (the t/4229 prod-rollback-runbook trap): refused with 409', async () => {
    process.env.NODE_ENV = 'production';
    cfgMock.storageMode = 'filesystem'; // STORAGE_MODE alone would fail OPEN here
    const res = mockRes();
    await asAdmin(() => setRootHandler()({}, res, { newRoot: '/does/not/exist' }));
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).code).toBe('SET_ROOT_NOT_SUPPORTED_ON_HOSTED');
  });

  it('non-admin is still refused before the hosted gate even runs', async () => {
    const res = mockRes();
    await setRootHandler()({}, res, { newRoot: '/does/not/exist' }); // no user context → not admin
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /api/data/set-root multi-topic gate (t/2169 C1a, TL p/16#1134 ruling b)', () => {
  it('a site that serves two topics refuses set-root with 409 SET_ROOT_REFUSED_MULTI_TOPIC and never touches process.env', async () => {
    const before = process.env.AI_TRIAD_DATA_ROOT;
    const res = mockRes();
    await asAdmin(() => setRootHandler(['ai-policy', 'energy-policy'])({}, res, { newRoot: '/does/not/exist' }));
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).code).toBe('SET_ROOT_REFUSED_MULTI_TOPIC');
    expect(res.body).not.toContain('not/exist'); expect(res.body).not.toContain('energy-policy'); // the refusal names neither the requested path nor a topic
    expect(process.env.AI_TRIAD_DATA_ROOT).toBe(before);
  });

  it('refuses even when the new directory exists (the gate comes before the directory check)', async () => {
    const before = process.env.AI_TRIAD_DATA_ROOT;
    const res = mockRes();
    await asAdmin(() => setRootHandler(['ai-policy', 'energy-policy'])({}, res, { newRoot: process.cwd() }));
    expect(res.statusCode).toBe(409);
    expect(process.env.AI_TRIAD_DATA_ROOT).toBe(before);
  });

  it('one topic: not refused (the desktop app and every single-topic site behave as before)', async () => {
    const res = mockRes();
    await asAdmin(() => setRootHandler(['ai-policy'])({}, res, { newRoot: '/does/not/exist' }));
    expect(res.statusCode).toBe(400); // past the gate, 400 on the missing directory
  });

  it('three topics are refused too, and a non-admin still gets the admin refusal first', async () => {
    const a = mockRes();
    await asAdmin(() => setRootHandler(['a-topic', 'b-topic', 'c-topic'])({}, a, { newRoot: '/x' }));
    expect(a.statusCode).toBe(409);
    const n = mockRes();
    await setRootHandler(['a-topic', 'b-topic'])({}, n, { newRoot: '/x' });
    expect(n.statusCode).not.toBe(409);
  });
});

// t/2875 (PA t/2875#10): the default topic's context is read for the NEW root before set-root answers, so the layout slot never holds the old root's layout.
describe('POST /api/data/set-root reads the default topic context for the new root (t/2875)', () => {
  it('the context is read AFTER the environment holds the new root, once, and the root is taken', async () => {
    const before = process.env.AI_TRIAD_DATA_ROOT;
    const seen: Array<string | undefined> = [];
    const res = mockRes();
    try {
      await asAdmin(() => setRootHandler(['ai-policy'], async () => { seen.push(process.env.AI_TRIAD_DATA_ROOT); return {}; })({}, res, { newRoot: process.cwd() }));
      expect(res.statusCode).toBe(200);
      expect(seen).toEqual([process.cwd()]);
      expect(process.env.AI_TRIAD_DATA_ROOT).toBe(process.cwd());
    } finally { if (before === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = before; }
  });

  it('a new root whose context cannot be read is not taken: the previous root is restored and the answer is a specific 400', async () => {
    const before = process.env.AI_TRIAD_DATA_ROOT;
    const res = mockRes();
    try {
      await asAdmin(() => setRootHandler(['ai-policy'], async () => { throw new Error('manifest unreadable'); })({}, res, { newRoot: process.cwd() }));
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).message).toMatch(/no readable topic manifest/);
      expect(process.env.AI_TRIAD_DATA_ROOT).toBe(before);
    } finally { if (before === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = before; }
  });
});
