// @vitest-environment node
//
// t/3581 — POST /api/inquiry + GET /api/inquiry/:jobId route behavior. The job-store internals are
// covered by inquiryJobs.test.ts; here the collaborators are mocked so we test the ROUTE logic:
// authenticated-only gate (ADR-0002 #8), strict validation, model-override registry check, rate
// limit, concurrency cap, idempotency, and the GET state / persisted-result / 404 paths.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';

const h = vi.hoisted(() => ({
  user: null as { principalName: string; idp: string; isAnonymous: boolean } | null,
  storageUserId: 'alice',
  rpmAllowed: true,
  backendBlocked: false,
  registered: true,
  running: 0,
  idempotent: null as { jobId: string } | null,
  jobById: new Map<string, Record<string, unknown>>(),
  hasById: new Set<string>(),
  persisted: new Map<string, unknown>(),
  summaries: [] as unknown[],
  /** Controls the markJobFailedIfStale mock (t/3728 tier-3).
   *  false = null (no record / past window); 'stale' = failed verdict; 'live' = live verdict. */
  markStaleReturn: false as false | 'stale' | 'live',
  /** Controls durable cap/idempotency mocks (t/182). */
  capCountError: null as null | { reason: string },
  capCount: 0,
  durableIdempotent: null as { jobId: string } | null,
  /** t/1124: observers for the slot release and the lock kind. */
  releaseSlot: vi.fn(),
  lockKinds: [] as string[],
  claimArgs: [] as Array<Record<string, unknown>>,
  ctxModels: [] as Array<string | undefined>,
  idemLocalArgs: [] as unknown[][],
  durableArgs: [] as unknown[][],
  livenessKinds: [] as string[],
  isLiveSentinel: async () => true,
  pipelineSentinel: (() => undefined) as unknown,
}));

vi.mock('../security/userContext.js', () => ({
  getCurrentUser: () => h.user,
  getStorageUserId: () => h.storageUserId,
}));
vi.mock('../security/rateLimiter.js', () => ({
  checkRequestRate: () => ({ allowed: h.rpmAllowed, retryAfterMs: 1000 }),
}));
vi.mock('../routes/generationContext.js', () => ({
  resolveGenerationContext: (_req: unknown, model?: string) => { h.ctxModels.push(model); return { tier: { limits: { requestsPerMinute: 100 } }, limitKey: 'alice', backend: 'gemini' }; },
  enforceBackendAllowed: (res: ServerResponse) => { if (h.backendBlocked) { (res as unknown as { writeHead: (n: number) => void }).writeHead(403); (res as unknown as { end: (s?: string) => void }).end(JSON.stringify({ error: 'backend' })); return true; } return false; },
}));
vi.mock('../ai/aiBackends.js', () => ({ isRegisteredModel: () => h.registered }));
const startInquiryJob = vi.fn((args: { userId: string }) => { const jobId = 'job-new'; h.jobById.set(jobId, { jobId, status: 'queued' }); return { jobId, userId: args.userId, status: 'queued', progressPct: 0, resultId: null, error: null }; });
const dropInquiryJob = vi.fn((jobId: string) => { h.jobById.delete(jobId); });
vi.mock('../inquiryJobs.js', async () => ({
  MAX_CONCURRENT_INQUIRY_JOBS: 1,
  INQUIRY_BOOT_ID: 'boot-test',
  startInquiryJob: (args: { userId: string }) => startInquiryJob(args),
  getInquiryJob: (jobId: string, userId: string) => { const j = h.jobById.get(jobId); return j && (j.userId === userId || j.userId === undefined) ? j : null; },
  hasInquiryJob: (jobId: string) => h.hasById.has(jobId) || h.jobById.has(jobId),
  countRunningInquiryJobs: () => h.running,
  findIdempotentInquiryJob: (...a: unknown[]) => { h.idemLocalArgs.push(a); return h.idempotent; },
  deriveTruncation: (r: { truncated?: boolean }) => ({ truncated: !!r.truncated, terminationReason: r.truncated ? 'api_ceiling' : undefined }),
  buildPollView: (p: { jobId: string; status: string; resultId: string | null; error: string | null; debateId: string | null; terminationReason: string | null }) => ({
    jobId: p.jobId, status: p.status, progressPct: 0, terminationReason: p.terminationReason, resultId: p.resultId, error: p.error, debateId: p.debateId,
  }),
  // t/3728 tier-3: three-state mock matching InquiryTier3Result discriminated union.
  markJobFailedIfStale: async (_jobId: string) => {
    if (h.markStaleReturn === 'stale') return { verdict: 'failed' as const, error: { code: 'restart', message: 'Server restarted while this inquiry was in progress.' } };
    if (h.markStaleReturn === 'live') return { verdict: 'live' as const, record: { jobId: _jobId, userId: 'alice', bootId: 'boot-x', status: 'debating', lastHeartbeatAt: new Date().toISOString(), resultId: null, error: null, debateId: null, startedAt: Date.now() - 5_000 } };
    return null;
  },
  // t/4897 (Quality review t/4897#4): use the REAL classifier, not a hand-rolled status
  // list — a hand-rolled list can drift from lib/inquiry/jobStatus.ts and silently let the
  // 409-while-running test pass even if the route started checking only 'debating'.
  isTerminalStatus: (await vi.importActual<typeof import('../../../../lib/inquiry/index.js')>('../../../../lib/inquiry/index.js')).isTerminalStatus,
  dropInquiryJob: (jobId: string) => dropInquiryJob(jobId),
}));
// The cap is the slot claim (t/400): h.capCount >= 1 means every slot is held by a live job.
vi.mock('../storage/jobSlots.js', () => ({
  claimJobSlot: async (args: Record<string, unknown>) => {
    h.claimArgs.push(args);
    if (h.capCountError) throw new Error('storage down');
    return h.capCount >= 1 ? null : { index: 0, generation: 1, dir: 'slots' };
  },
  releaseJobSlot: async (...a: unknown[]) => { h.releaseSlot(...a); },
}));
vi.mock('../storage/jobCapChecker.js', () => ({
  slotHolderLiveness: (kind: string) => { h.livenessKinds.push(kind); return h.isLiveSentinel; },
  findRunningJobByIdempotencyKey: async (userId: string, kind: string, idempotencyKey: string | undefined, debateId: string | undefined, isRunning: (r: unknown) => boolean) => {
    h.durableArgs.push([userId, kind, idempotencyKey, debateId, isRunning]);
    if (!idempotencyKey) return null;
    return h.durableIdempotent;
  },
  withSubmissionLock: async (_userId: string, kind: string, fn: () => Promise<unknown>) => { h.lockKinds.push(kind); return fn(); }, // serialization is covered by jobCapRoutes.test.ts
}));
const renameInquiryResult = vi.fn(async (jobId: string, title: string) => { h.persisted.set(jobId, { ...(h.persisted.get(jobId) as object ?? {}), title }); });
const deleteInquiryResult = vi.fn(async (jobId: string) => { h.persisted.delete(jobId); });
vi.mock('../storage/inquiryResultStore.js', () => ({
  loadInquiryResult: async (jobId: string) => h.persisted.get(jobId) ?? null,
  listInquiryResults: async () => h.summaries,
  renameInquiryResult: (jobId: string, title: string) => renameInquiryResult(jobId, title),
  deleteInquiryResult: (jobId: string) => deleteInquiryResult(jobId),
}));
vi.mock('../inquiryPipelineDeps.js', () => ({ buildInquiryRunPipeline: () => h.pipelineSentinel }));
const recordMock = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));

import { createRouter, type Handler } from '../httpKit.js';
import { registerInquiryRoutes } from '../routes/inquiry.js';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/builtinContext.js';

function res() {
  const r = { statusCode: 0, body: '', writableEnded: false, headersSent: false,
    writeHead(s: number) { r.statusCode = s; r.headersSent = true; return r; },
    setHeader() {}, write() { return true; },
    end(b?: string) { r.body = b ?? ''; r.writableEnded = true; return r; } };
  return r as unknown as ServerResponse & { statusCode: number; body: string };
}
function req(url: string, headers: Record<string, string> = {}): IncomingMessage {
  return { url, method: 'POST', headers } as unknown as IncomingMessage;
}
function handler(method: string, path: string): Handler {
  const routes: { method: string; path: string; handler: Handler }[] = [];
  registerInquiryRoutes(createRouter(routes as never), { topic: { current: async () => BUILTIN_AI_CONTEXT } } as never);
  return routes.find(r => r.method === method && r.path === path)!.handler;
}
const AUTHED = { principalName: 'alice@example.com', idp: 'aad', isAnonymous: false };
const VALID = { question: 'What counts as an AI harm?', fidelity: 'standard' };

beforeEach(() => {
  h.user = AUTHED; h.storageUserId = 'alice'; h.rpmAllowed = true; h.backendBlocked = false;
  h.registered = true; h.running = 0; h.idempotent = null; h.markStaleReturn = false;
  h.capCountError = null; h.capCount = 0; h.durableIdempotent = null;
  h.jobById.clear(); h.hasById.clear(); h.persisted.clear(); h.summaries = [];
  startInquiryJob.mockClear();
  recordMock.mockClear();
  h.releaseSlot.mockClear(); h.lockKinds.length = 0; h.claimArgs.length = 0;
  h.ctxModels.length = 0; h.idemLocalArgs.length = 0; h.durableArgs.length = 0; h.livenessKinds.length = 0;
  dropInquiryJob.mockClear();
  renameInquiryResult.mockClear();
  deleteInquiryResult.mockClear();
});

describe('t/3581 — POST /api/inquiry', () => {
  const post = () => handler('POST', '/api/inquiry');

  it('401 when anonymous (authenticated-only, ADR-0002 #8)', async () => {
    h.user = { ...AUTHED, isAnonymous: true };
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(401);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('401 when no user context at all', async () => {
    h.user = null;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(401);
  });

  it('400 on an unknown key (strict schema)', async () => {
    const r = res(); await post()(req('/api/inquiry'), r, { ...VALID, situationID: 'x' }); // wrong case
    expect(r.statusCode).toBe(400);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('400 on an unregistered model override', async () => {
    h.registered = false;
    const r = res(); await post()(req('/api/inquiry'), r, { ...VALID, models: { debaters: 'gemini-retired' } });
    expect(r.statusCode).toBe(400);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('429 when the concurrency cap is already reached', async () => {
    h.capCount = 1;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(429);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('5xx when the slot claim cannot be written (fail-closed: nothing starts)', async () => {
    h.capCountError = { reason: 'list_failed' };
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBeGreaterThanOrEqual(500);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('429 when rate-limited', async () => {
    h.rpmAllowed = false;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(429);
  });

  it('idempotency: returns the in-window jobId without starting a new job', async () => {
    h.durableIdempotent = { jobId: 'job-existing' };
    const r = res(); await post()(req('/api/inquiry', { 'idempotency-key': 'k1' }), r, VALID);
    expect(r.statusCode).toBe(202);
    expect(JSON.parse(r.body)).toEqual({ jobId: 'job-existing' });
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('valid → 202 { jobId } and starts the job', async () => {
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(202);
    expect(JSON.parse(r.body)).toEqual({ jobId: 'job-new' });
    expect(startInquiryJob).toHaveBeenCalledTimes(1);
  });

  // t/495: a multi-line question reaches the job start as ONE string, unchanged, and one job is created.
  it('t/495 — a multi-line question reaches startInquiryJob as one unchanged string, one job', async () => {
    const question = 'A large frontier developer shall retain records pertaining to:\n(i) A catastrophic risk;\n(ii) A critical safety incident; or\n(iii) The developer’s compliance with this law.';
    const r = res(); await post()(req('/api/inquiry'), r, { question, fidelity: 'standard' });
    expect(r.statusCode).toBe(202);
    expect(startInquiryJob).toHaveBeenCalledTimes(1);
    const args = startInquiryJob.mock.calls[0][0] as unknown as { request: { question: string } };
    expect(args.request.question).toBe(question);
  });

  // t/3724 change 3: creation event, independent of t/3728.
  it('t/3724 — records inquiry.created after startInquiryJob succeeds', async () => {
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(202);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'inquiry.created', level: 'info',
      data: expect.objectContaining({ jobId: 'job-new', fidelity: 'standard', hasIdempotencyKey: false }),
    }));
  });

  it('t/3724 — does NOT record inquiry.created when the request is rejected before starting a job', async () => {
    h.capCount = 1; // 429 concurrency cap
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(429);
    expect(recordMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'inquiry.created' }));
  });
});

// t/1124 — characterization of the POST handler's exact messages and orderings, pinned on the ORIGINAL code before
// the CC refactor: the mutation gate's 20-mutant cap only samples the first half of the handler.
describe('t/1124 — POST /api/inquiry characterization', () => {
  const post = () => handler('POST', '/api/inquiry');

  it('401 body carries the exact authentication message', async () => {
    h.user = null;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.body).toContain('Authentication required to run an inquiry');
  });

  it('400 body is prefixed "Invalid inquiry request: " and carries the schema message', async () => {
    const r = res(); await post()(req('/api/inquiry'), r, { ...VALID, bogusKey: 1 });
    expect(r.statusCode).toBe(400);
    expect(JSON.parse(r.body).error).toMatch(/^Invalid inquiry request: .+/);
  });

  it('400 body names the unknown evaluator model', async () => {
    h.registered = false;
    const r = res(); await post()(req('/api/inquiry'), r, { ...VALID, models: { evaluator: 'gone-model' } });
    expect(r.statusCode).toBe(400);
    expect(JSON.parse(r.body).error).toBe('Unknown model id: gone-model');
  });

  it('rate limit body carries limitType and retryAfterMs', async () => {
    h.rpmAllowed = false;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(JSON.parse(r.body)).toEqual({ error: 'Rate limit exceeded', limitType: 'requests_per_minute', retryAfterMs: 1000 });
  });

  it('a blocked backend answers 403 and nothing starts', async () => {
    h.backendBlocked = true;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(403);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('submission is serialized under the inquiry lock kind', async () => {
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(h.lockKinds).toEqual(['inquiry']);
  });

  it('the in-memory idempotent job short-circuits: 202 with its jobId, no slot claimed, no job started', async () => {
    h.idempotent = { jobId: 'job-local' };
    const r = res(); await post()(req('/api/inquiry', { 'idempotency-key': 'k1' }), r, VALID);
    expect(r.statusCode).toBe(202);
    expect(JSON.parse(r.body)).toEqual({ jobId: 'job-local' });
    expect(h.claimArgs).toHaveLength(0);
    expect(startInquiryJob).not.toHaveBeenCalled();
  });

  it('the slot claim uses the user, the cap and a fresh jobId that becomes the job id passed to startInquiryJob', async () => {
    const r = res(); await post()(req('/api/inquiry', { 'idempotency-key': 'k9' }), r, VALID);
    expect(h.claimArgs).toHaveLength(1);
    expect(h.claimArgs[0]).toMatchObject({ cap: 1 });
    const started = startInquiryJob.mock.calls[0][0] as unknown as { userId: string; jobId: string; idempotencyKey: string };
    expect(started.userId).toBe('alice');
    expect(started.idempotencyKey).toBe('k9');
    expect(h.claimArgs[0].jobId).toBe(started.jobId);
  });

  it('the rate limiter context is resolved for the debaters model override (undefined without one)', async () => {
    await post()(req('/api/inquiry'), res(), { ...VALID, models: { debaters: 'm-deb' } });
    await post()(req('/api/inquiry'), res(), VALID);
    expect(h.ctxModels).toEqual(['m-deb', undefined]);
  });

  it('the idempotency lookups are keyed by the user and the Idempotency-Key header, and only live records count', async () => {
    await post()(req('/api/inquiry', { 'idempotency-key': 'k7' }), res(), VALID);
    expect(h.idemLocalArgs).toEqual([['alice', 'k7']]);
    const [userId, kind, key, debateId, isRunning] = h.durableArgs[0] as [string, string, string, unknown, (r: { status: string }) => boolean];
    expect([userId, kind, key, debateId]).toEqual(['alice', 'inquiry', 'k7', undefined]);
    expect(isRunning({ status: 'debating' })).toBe(true);
    expect(isRunning({ status: 'queued' })).toBe(true);
    expect(isRunning({ status: 'done' })).toBe(false);
    expect(isRunning({ status: 'failed' })).toBe(false);
  });

  it('the slot claim uses the inquiry liveness kind, the per-user jobs dir, and the job gets the built pipeline', async () => {
    await post()(req('/api/inquiry'), res(), VALID);
    expect(h.livenessKinds).toEqual(['inquiry']);
    expect(h.claimArgs[0].isLive).toBe(h.isLiveSentinel);
    expect(String(h.claimArgs[0].jobsDir)).toContain('alice');
    expect(h.claimArgs[0].backend).toBeDefined();
    const started = startInquiryJob.mock.calls[0][0] as unknown as { runPipeline: unknown };
    expect(started.runPipeline).toBe(h.pipelineSentinel);
  });

  it('the 429 cap body says an inquiry is already running', async () => {
    h.capCount = 1;
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(JSON.parse(r.body).error).toBe('An inquiry is already running — wait for it to finish before starting another');
  });

  it('a start failure records system.error, releases the slot, and answers 500', async () => {
    startInquiryJob.mockImplementationOnce(() => { throw new Error('disk gone'); });
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(500);
    expect(h.releaseSlot).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'Inquiry job start failed — slot released',
      error: expect.objectContaining({ name: 'Error', message: 'Error: disk gone' }),
    }));
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'POST /api/inquiry failed',
    }));
    expect(recordMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'inquiry.created' }));
  });

  it('a slot-claim failure records only the outer failure, with no slot to release', async () => {
    h.capCountError = { reason: 'list_failed' };
    const r = res(); await post()(req('/api/inquiry'), r, VALID);
    expect(r.statusCode).toBe(500);
    expect(h.releaseSlot).not.toHaveBeenCalled();
    expect(recordMock).toHaveBeenCalledTimes(1);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ message: 'POST /api/inquiry failed' }));
  });

  it('inquiry.created reports hasIdempotencyKey true and the message names the job', async () => {
    const r = res(); await post()(req('/api/inquiry', { 'idempotency-key': 'k2' }), r, VALID);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'inquiry.created', component: 'inquiry', message: 'Inquiry job created: job-new',
      data: { jobId: 'job-new', fidelity: 'standard', hasIdempotencyKey: true },
    }));
  });
});

describe('t/3581 — GET /api/inquiry/:jobId', () => {
  const get = () => handler('GET', '/api/inquiry/:jobId');

  it('401 when anonymous', async () => {
    h.user = null;
    const r = res(); await get()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(401);
  });

  it('returns the job state for a running job', async () => {
    h.jobById.set('job-1', { jobId: 'job-1', userId: 'alice', status: 'debating', progressPct: 40, resultId: null, error: null });
    const r = res(); await get()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).status).toBe('debating');
  });

  it('includes the persisted result on a terminal job', async () => {
    h.jobById.set('job-1', { jobId: 'job-1', userId: 'alice', status: 'done', progressPct: 100, resultId: 'job-1', error: null });
    h.persisted.set('job-1', { schemaVersion: 1, singleRunCaveat: 'one run' });
    const r = res(); await get()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).result).toMatchObject({ schemaVersion: 1 });
  });

  it('cross-restart fallback: job absent from map → serves the persisted result', async () => {
    h.persisted.set('job-gone', { truncated: true, schemaVersion: 1 });
    const r = res(); await get()(req('/api/inquiry/job-gone'), r, undefined);
    expect(r.statusCode).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(parsed.status).toBe('done_truncated');       // derived from the result's truncation
    expect(parsed.terminationReason).toBe('api_ceiling');
    expect(parsed.result).toBeTruthy();
  });

  it('404 when neither a job nor a persisted result exists', async () => {
    const r = res(); await get()(req('/api/inquiry/nope'), r, undefined);
    expect(r.statusCode).toBe(404);
  });
});

describe('t/3619 — GET /api/inquiry (My Questions list)', () => {
  const get = () => handler('GET', '/api/inquiry');

  it('401 when anonymous (authenticated-only, ADR-0002 #8)', async () => {
    h.user = { ...AUTHED, isAnonymous: true };
    const r = res(); await get()(req('/api/inquiry'), r, undefined);
    expect(r.statusCode).toBe(401);
  });

  it('401 when no user context at all', async () => {
    h.user = null;
    const r = res(); await get()(req('/api/inquiry'), r, undefined);
    expect(r.statusCode).toBe(401);
  });

  it('returns the caller\'s inquiry summaries as a bare array (mirrors /api/debates shape)', async () => {
    h.summaries = [
      { jobId: 'job-1', question: 'What counts as an AI harm?', debateId: 'deb-1', truncated: false, createdAt: '2026-02-01T00:00:00.000Z' },
      { jobId: 'job-2', question: 'Is alignment tractable?', debateId: null, truncated: true, terminationReason: 'api_ceiling', createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    const r = res(); await get()(req('/api/inquiry'), r, undefined);
    expect(r.statusCode).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(Array.isArray(parsed)).toBe(true); // bare array, not an { items } envelope
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({ jobId: 'job-1', question: 'What counts as an AI harm?' });
  });

  it('returns an empty array when the caller has no inquiries', async () => {
    const r = res(); await get()(req('/api/inquiry'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toEqual([]);
  });
});

describe('t/3728 — tier-3 fallback ordering (AC arms)', () => {
  const get = () => handler('GET', '/api/inquiry/:jobId');

  it('arm 1 — stale heartbeat: absent from map + no result → fails with restart error, NOT 404', async () => {
    h.markStaleReturn = 'stale';  // markJobFailedIfStale returns failed verdict (heartbeat expired)
    const r = res(); await get()(req('/api/inquiry/job-stale'), r, undefined);
    expect(r.statusCode).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(parsed.status).toBe('failed');
    expect(typeof parsed.error).toBe('string');
    expect(parsed.debateId).toBe(null);   // shape-compatible with buildPollView (SO condition 5)
  });

  it('arm 2 — fresh heartbeat: absent from map + no result → 200 in-progress (deploy overlap — must NOT 404)', async () => {
    h.markStaleReturn = 'live';  // markJobFailedIfStale returns live verdict (another process owns the job)
    const r = res(); await get()(req('/api/inquiry/job-fresh'), r, undefined);
    expect(r.statusCode).toBe(200);
    const parsed = JSON.parse(r.body);
    expect(parsed.status).toBe('debating');   // live record's own status — honest "still running"
    expect(parsed.error).toBe(null);
  });

  it('arm 3 — unknown jobId → 404 (no in-map entry, no persisted result, no job record)', async () => {
    const r = res(); await get()(req('/api/inquiry/no-such-job'), r, undefined);
    expect(r.statusCode).toBe(404);
  });

  // This is the critical regression: if tier 3 ever ran before tier 2, a completed job would report
  // `failed` and this arm would catch it. h.markStaleReturn=true ensures tier 3 would fire if reached.
  it('arm 4 — completed job (tier 2 precedence): serves the persisted result, tier 3 never consulted', async () => {
    h.persisted.set('job-done', { schemaVersion: 1, truncated: false });
    h.markStaleReturn = 'stale';  // would fire if tier ordering were wrong
    const r = res(); await get()(req('/api/inquiry/job-done'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).status).toBe('done');   // NOT 'failed' — tier 2 wins
  });

  it("arm 5 — cross-user: another user's jobId → 404, tiers 2/3 never entered", async () => {
    h.jobById.set('job-bob', { jobId: 'job-bob', userId: 'bob', status: 'debating', progressPct: 40 });
    const r = res(); await get()(req('/api/inquiry/job-bob'), r, undefined);
    expect(r.statusCode).toBe(404);   // hasInquiryJob=true → !hasInquiryJob block skipped → straight 404
  });
});

describe('t/3724 — inquiry.not_found event', () => {
  const get = () => handler('GET', '/api/inquiry/:jobId');

  it('records inquiry.not_found with the jobId on genuine absence (no map entry, no persisted result, no durable record)', async () => {
    const r = res(); await get()(req('/api/inquiry/no-such-job'), r, undefined);
    expect(r.statusCode).toBe(404);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'inquiry.not_found', level: 'warn',
      data: expect.objectContaining({ jobId: 'no-such-job', fallback_attempted: true, fallback_outcome: 'no_persisted_result' }),
    }));
  });

  it("does NOT record inquiry.not_found for the owned-by-other-user case — must not log that jobId", async () => {
    h.jobById.set('job-bob', { jobId: 'job-bob', userId: 'bob', status: 'debating', progressPct: 40 });
    const r = res(); await get()(req('/api/inquiry/job-bob'), r, undefined);
    expect(r.statusCode).toBe(404);
    expect(recordMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'inquiry.not_found' }));
  });

  it('does NOT record inquiry.not_found when the persisted-result fallback succeeds (tier 2)', async () => {
    h.persisted.set('job-gone', { truncated: false, schemaVersion: 1 });
    const r = res(); await get()(req('/api/inquiry/job-gone'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(recordMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'inquiry.not_found' }));
  });

  it('does NOT record inquiry.not_found when tier 3 resolves the job as failed or live', async () => {
    h.markStaleReturn = 'stale';
    const r = res(); await get()(req('/api/inquiry/job-stale'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(recordMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'inquiry.not_found' }));
  });
});

describe('t/4897 — PATCH /api/inquiry/:jobId (rename)', () => {
  const patch = () => handler('PATCH', '/api/inquiry/:jobId');

  it('401 when anonymous', async () => {
    h.user = null;
    const r = res(); await patch()(req('/api/inquiry/job-1'), r, { title: 'New title' });
    expect(r.statusCode).toBe(401);
    expect(renameInquiryResult).not.toHaveBeenCalled();
  });

  it('400 on an empty title', async () => {
    h.persisted.set('job-1', { schemaVersion: 1 });
    const r = res(); await patch()(req('/api/inquiry/job-1'), r, { title: '   ' });
    expect(r.statusCode).toBe(400);
    expect(renameInquiryResult).not.toHaveBeenCalled();
  });

  it('400 on a title over 200 characters', async () => {
    h.persisted.set('job-1', { schemaVersion: 1 });
    const r = res(); await patch()(req('/api/inquiry/job-1'), r, { title: 'x'.repeat(201) });
    expect(r.statusCode).toBe(400);
    expect(renameInquiryResult).not.toHaveBeenCalled();
  });

  it('400 when title is not a string', async () => {
    h.persisted.set('job-1', { schemaVersion: 1 });
    const r = res(); await patch()(req('/api/inquiry/job-1'), r, { title: 42 });
    expect(r.statusCode).toBe(400);
  });

  it("404 when the job isn't the caller's (or doesn't exist)", async () => {
    const r = res(); await patch()(req('/api/inquiry/no-such-job'), r, { title: 'New title' });
    expect(r.statusCode).toBe(404);
    expect(renameInquiryResult).not.toHaveBeenCalled();
  });

  it('the owner can rename: 200 and calls renameInquiryResult with the trimmed title', async () => {
    h.persisted.set('job-1', { schemaVersion: 1, title: 'Old title' });
    const r = res(); await patch()(req('/api/inquiry/job-1'), r, { title: '  New title  ' });
    expect(r.statusCode).toBe(200);
    expect(renameInquiryResult).toHaveBeenCalledWith('job-1', '  New title  ');
    expect(JSON.parse(r.body)).toEqual({ jobId: 'job-1', title: 'New title' });
  });
});

describe('t/4897 — DELETE /api/inquiry/:jobId', () => {
  const del = () => handler('DELETE', '/api/inquiry/:jobId');

  it('401 when anonymous', async () => {
    h.user = null;
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(401);
    expect(deleteInquiryResult).not.toHaveBeenCalled();
  });

  // t/4897 (Quality review t/4897#4): every real in-flight status, not just 'debating' — a
  // route that regressed to checking only one status would still pass a single-status test.
  it.each(['queued', 'grounding', 'debating', 'judging', 'synthesizing'])('409 while the job is still running (status: %s)', async (status) => {
    h.jobById.set('job-1', { jobId: 'job-1', userId: 'alice', status });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(409);
    expect(deleteInquiryResult).not.toHaveBeenCalled();
  });

  it('a terminal (done) job in the map is still deletable — 409 only guards in-flight statuses', async () => {
    h.jobById.set('job-1', { jobId: 'job-1', userId: 'alice', status: 'done' });
    h.persisted.set('job-1', { schemaVersion: 1 });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(200);
  });

  it("404 when the job isn't the caller's (or doesn't exist)", async () => {
    const r = res(); await del()(req('/api/inquiry/no-such-job'), r, undefined);
    expect(r.statusCode).toBe(404);
    expect(deleteInquiryResult).not.toHaveBeenCalled();
  });

  it("another user's job in the map → 404 (cross-user), not 409 — getInquiryJob is user-scoped", async () => {
    h.jobById.set('job-bob', { jobId: 'job-bob', userId: 'bob', status: 'debating' });
    const r = res(); await del()(req('/api/inquiry/job-bob'), r, undefined);
    expect(r.statusCode).toBe(404);
  });

  it('the owner can delete: 200, calls deleteInquiryResult, and drops the in-memory job entry', async () => {
    h.jobById.set('job-1', { jobId: 'job-1', userId: 'alice', status: 'done' });
    h.persisted.set('job-1', { schemaVersion: 1 });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ jobId: 'job-1', deleted: true });
    expect(deleteInquiryResult).toHaveBeenCalledWith('job-1');
    expect(dropInquiryJob).toHaveBeenCalledWith('job-1');
  });

  it('deleting a result with no in-memory job entry at all still succeeds (cross-restart durability)', async () => {
    h.persisted.set('job-gone', { schemaVersion: 1 });
    const r = res(); await del()(req('/api/inquiry/job-gone'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(deleteInquiryResult).toHaveBeenCalledWith('job-gone');
  });
});

// t/1124 — characterization of the DELETE handler's messages, guards and error mapping, pinned on the ORIGINAL code.
describe('t/1124 — DELETE /api/inquiry/:jobId characterization', () => {
  const del = () => handler('DELETE', '/api/inquiry/:jobId');
  const bodyError = (r: { body: string }) => JSON.parse(r.body).error;

  it('401 carries the exact authentication message', async () => {
    h.user = { ...AUTHED, isAnonymous: true };
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(bodyError(r)).toBe('Authentication required');
  });

  it('an unsafe job id is a 400 before any lookup or delete', async () => {
    h.persisted.set('a b', { schemaVersion: 1 });
    const r = res(); await del()(req('/api/inquiry/a%20b'), r, undefined);
    expect(r.statusCode).toBe(400);
    expect(bodyError(r)).toBe('Invalid job id');
    expect(deleteInquiryResult).not.toHaveBeenCalled();
    expect(dropInquiryJob).not.toHaveBeenCalled();
  });

  it('the 409 body says to wait for the job to finish', async () => {
    h.jobById.set('job-1', { jobId: 'job-1', userId: 'alice', status: 'debating' });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(bodyError(r)).toBe('Inquiry is still running — wait for it to finish before deleting');
    expect(dropInquiryJob).not.toHaveBeenCalled();
  });

  it('the 404 body is "Inquiry not found" and nothing is dropped', async () => {
    const r = res(); await del()(req('/api/inquiry/nope'), r, undefined);
    expect(bodyError(r)).toBe('Inquiry not found');
    expect(dropInquiryJob).not.toHaveBeenCalled();
  });

  it('a store error carrying a statusCode is passed through and recorded', async () => {
    h.persisted.set('job-1', { schemaVersion: 1 });
    deleteInquiryResult.mockImplementationOnce(async () => { throw Object.assign(new Error('raced'), { statusCode: 404 }); });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(404);
    expect(dropInquiryJob).not.toHaveBeenCalled();
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'DELETE /api/inquiry/:jobId failed',
      error: expect.objectContaining({ name: 'Error', message: 'Error: raced' }),
    }));
  });

  it('a store error without a statusCode is a 500', async () => {
    h.persisted.set('job-1', { schemaVersion: 1 });
    deleteInquiryResult.mockImplementationOnce(async () => { throw new Error('boom'); });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(500);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ message: 'DELETE /api/inquiry/:jobId failed' }));
  });

  it('a successful delete records nothing and deletes before it drops the job', async () => {
    h.persisted.set('job-1', { schemaVersion: 1 });
    const order: string[] = [];
    deleteInquiryResult.mockImplementationOnce(async () => { order.push('delete'); });
    dropInquiryJob.mockImplementationOnce(() => { order.push('drop'); });
    const r = res(); await del()(req('/api/inquiry/job-1'), r, undefined);
    expect(r.statusCode).toBe(200);
    expect(order).toEqual(['delete', 'drop']);
    expect(recordMock).not.toHaveBeenCalled();
  });
});
