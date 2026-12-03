// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3581 — inquiry REST routes (the transport leg of the "Ask a question" feature, t/3571):
//   POST /api/inquiry          → 202 { jobId }   (starts an async inquiry job)
//   GET  /api/inquiry/:jobId    → job state, or the InquiryResult when done
//
// AUTHENTICATED-ONLY, fail-closed (ADR-0002 #8; Server Auth confirmed p/601#10 — a straight gate
// application, not an accessControl change). An inquiry is a multi-minute debate + ~16 QBAF runs, so
// the anonAiRoutes precedent doesn't transfer. Rate-limited on the per-user request window at
// debate/brief-class sizing (Server Auth p/601#11), plus the 1/user concurrency cap.
//
// The job store (t/3578) owns lifecycle/persistence; the shared pipeline (t/3585) owns stage
// sequencing; this route is the single production wiring — it hands startInquiryJob the real
// runPipeline from buildInquiryRunPipeline() (server deps, inquiryPipelineDeps.ts). Self-cert
// /add-rest-endpoint (routes); the deps wiring is the only non-routine part and was TL-scoped (t/3581).

import type { IncomingMessage, ServerResponse } from 'http';
import type { Router } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param } from '../httpKit.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getCurrentUser, getStorageUserId } from '../security/userContext.js';
import * as rateLimiter from '../security/rateLimiter.js';
import { resolveGenerationContext, enforceBackendAllowed } from './generationContext.js';
import { isRegisteredModel } from '../ai/aiBackends.js';
import { InquiryRequestSchema, type InquiryRequest, type InquiryResult } from '../../../../lib/inquiry/index.js';
import {
  startInquiryJob, getInquiryJob, hasInquiryJob, countRunningInquiryJobs, dropInquiryJob,
  findIdempotentInquiryJob, deriveTruncation, markJobFailedIfStale, buildPollView, isTerminalStatus,
  MAX_CONCURRENT_INQUIRY_JOBS, type InquiryJob, type InquiryPollProjection,
} from '../inquiryJobs.js';
import { findRunningJobByIdempotencyKey, slotHolderLiveness, withSubmissionLock } from '../storage/jobCapChecker.js';
import { claimJobSlot, releaseJobSlot } from '../storage/jobSlots.js';
import { getInquiryJobsDir } from '../storage/inquiryJobStore.js';
import { getUserContentBackend } from '../storage/fileIO.js';
import { randomUUID } from 'crypto';
import { loadInquiryResult, listInquiryResults, renameInquiryResult, deleteInquiryResult } from '../storage/inquiryResultStore.js';
import { publishInquiryShare, unpublishInquiryShare } from '../storage/inquiryShareStore.js';
import { isSafeId } from '../storage/fileIO.js';
import { buildInquiryRunPipeline } from '../inquiryPipelineDeps.js';

/** Map an in-memory job to the shared poll projection (tier-1 path for buildPollView). */
/** Exported for t/4917's regression test — the real path the route uses, not a hand-rolled projection. */
export function jobProjection(job: InquiryJob): InquiryPollProjection {
  const projection: InquiryPollProjection = {
    jobId: job.jobId, status: job.status, resultId: job.resultId,
    error: job.error, debateId: job.debateId,
    terminationReason: job.terminationReason ?? null,
    // t/4917: tier 1 (in-memory job) is the only tier with a live debate fraction —
    // buildPollView needs it to move progressPct past the debating-stage floor (15%).
    debateFraction: job.currentDebateFraction,
    // t/326: stage start and end times, for the status response (tier 1).
    stageTimings: job.stageTimings,
  };
  if (job.currentStageDetail) projection.stageDetail = job.currentStageDetail;
  return projection;
}

/** Idempotency key from the standard header (kept OUT of the strict request body schema). */
function idempotencyKeyOf(req: IncomingMessage): string | undefined {
  const h = req.headers['idempotency-key'];
  return typeof h === 'string' && h.length > 0 ? h : undefined;
}

/** Validate any model override against ai-models.json at the boundary (t/3563; not a baked enum).
 *  Returns true when it has sent a 400 (caller must return). */
function rejectUnregisteredModel(res: ServerResponse, request: InquiryRequest): boolean {
  for (const m of [request.models?.debaters, request.models?.evaluator]) {
    if (m !== undefined && !isRegisteredModel(m)) { error(res, `Unknown model id: ${m}`, 400); return true; }
  }
  return false;
}

/** Per-user request-window rate limit at the resolved (debate/brief-class) tier — Server Auth p/601#11.
 *  Returns true when it has already responded (403 disallowed backend, or 429 rate-limited). */
function enforceInquiryRateLimit(req: IncomingMessage, res: ServerResponse, model: string | undefined): boolean {
  const { tier, limitKey, backend } = resolveGenerationContext(req, model);
  if (enforceBackendAllowed(res, tier, backend)) return true;
  const rpm = rateLimiter.checkRequestRate(limitKey, tier.limits.requestsPerMinute);
  if (!rpm.allowed) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Rate limit exceeded', limitType: 'requests_per_minute', retryAfterMs: rpm.retryAfterMs }));
    return true;
  }
  return false;
}

/** Extracted handler for POST /api/inquiry */
async function handlePostInquiry(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required to run an inquiry', 401); return; }
  try {
    const parsed = InquiryRequestSchema.safeParse(body);
    if (!parsed.success) { error(res, 'Invalid inquiry request: ' + parsed.error.message, 400); return; }
    const request: InquiryRequest = parsed.data;

    if (rejectUnregisteredModel(res, request)) return;
    if (enforceInquiryRateLimit(req, res, request.models?.debaters)) return;

    const userId = getStorageUserId();
    const idempotencyKey = idempotencyKeyOf(req);

    const result = await createInquiryJobIfAdmitted(userId, request, idempotencyKey, res);
    if (result === null) return;

    json(res, { jobId: result }, 202);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'POST /api/inquiry failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    error(res, String(err), 500, err);
  }
}

/** Try to create an inquiry job if the user is admitted. Returns the jobId if created, null if rate-limited. */
async function createInquiryJobIfAdmitted(
  userId: string,
  request: InquiryRequest,
  idempotencyKey: string | undefined,
  res: ServerResponse,
): Promise<string | null> {
  const admitted = await withSubmissionLock(userId, 'inquiry', async () => {
    const local = findIdempotentInquiryJob(userId, idempotencyKey);
    if (local) return { status: 202 as const, jobId: local.jobId };
    const byKey = await findRunningJobByIdempotencyKey(
      userId, 'inquiry', idempotencyKey, undefined, rec => !isTerminalStatus(rec.status),
    );
    if (byKey) return { status: 202 as const, jobId: byKey.jobId };

    const jobId = randomUUID();
    const slot = await claimJobSlot({
      backend: getUserContentBackend(), jobsDir: getInquiryJobsDir(userId), cap: MAX_CONCURRENT_INQUIRY_JOBS,
      jobId, isLive: slotHolderLiveness('inquiry'),
    });
    if (slot === null) return { status: 429 as const };

    let job: InquiryJob;
    try {
      job = await startInquiryJob({ userId, jobId, request, idempotencyKey, runPipeline: buildInquiryRunPipeline() });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'inquiry', level: 'error', message: 'Inquiry job start failed — slot released',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      await releaseJobSlot(getUserContentBackend(), slot);
      throw err;
    }
    getGlobalRecorder()?.record({
      type: 'inquiry.created', component: 'inquiry', level: 'info',
      message: `Inquiry job created: ${job.jobId}`,
      data: { jobId: job.jobId, fidelity: request.fidelity, hasIdempotencyKey: !!idempotencyKey },
    });
    return { status: 202 as const, jobId: job.jobId };
  });
  if (admitted.status === 429) {
    error(res, 'An inquiry is already running — wait for it to finish before starting another', 429);
    return null;
  }
  return admitted.jobId;
}

/** Reject a path-traversal-unsafe `:jobId` with a 400 before any store call (defense-in-depth;
 *  the store's loadInquiryResult also asserts, but a route-level guard returns a clean 400 not a 500). */
function rejectUnsafeJobId(res: ServerResponse, jobId: string): boolean {
  if (!isSafeId(jobId)) { error(res, 'Invalid job id', 400); return true; }
  return false;
}

/** Extracted handler for GET /api/inquiry */
async function handleGetInquiries(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required', 401); return; }
  try {
    json(res, await listInquiryResults());
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'GET /api/inquiry failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    error(res, String(err), 500, err);
  }
}

/** Extracted handler for GET /api/inquiry/:jobId */
async function handleGetInquiryJob(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required', 401); return; }
  try {
    const jobId = param(req, 'jobId', '/api/inquiry/:jobId');
    const userId = getStorageUserId();

    const job = getInquiryJob(jobId, userId);
    if (job) {
      // Tier 1: in-memory job (this process).
      const view = buildPollView(jobProjection(job));
      if ((job.status === 'done' || job.status === 'done_truncated') && job.resultId) {
        const result = await loadInquiryResult(job.resultId);
        json(res, { ...view, result });
      } else {
        json(res, view);
      }
      return;
    }

    // Not in this process's map. If it's genuinely absent here (not just owned by another user),
    // serve the durable result. owned-by-other-user case is handled by getInquiryJob returning null
    // while hasInquiryJob returns true, so we skip the fallback entirely.
    if (!hasInquiryJob(jobId)) {
      const response = await getInquiryJobFallbackResponse(jobId);
      if (response) {
        json(res, response);
      } else {
        error(res, 'Inquiry not found', 404);
      }
    } else {
      // Job exists but owned by another user — return 404 without logging inquiry.not_found
      error(res, 'Inquiry not found', 404);
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'GET /api/inquiry/:jobId failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    error(res, String(err), 500, err);
  }
}

/** Get response for missing in-memory job: tier 2 (durable result) or tier 3 (durable job record).
 *  Returns null if the job is genuinely absent (no persisted result, no durable job record). */
async function getInquiryJobFallbackResponse(jobId: string): Promise<Record<string, unknown> | null> {
  // Tier 2: completed result (cross-restart durability).
  const result: InquiryResult | null = await loadInquiryResult(jobId);
  if (result) {
    const { truncated, terminationReason } = deriveTruncation(result);
    return {
      ...buildPollView({ jobId, status: truncated ? 'done_truncated' : 'done', resultId: jobId, error: null, debateId: null, terminationReason: terminationReason ?? null }),
      result,
    };
  }
  // Tier 3 (t/3728): check for a durable job record.
  const tier3 = await markJobFailedIfStale(jobId);
  if (tier3 === null) {
    getGlobalRecorder()?.record({
      type: 'inquiry.not_found', component: 'inquiry', level: 'warn',
      message: 'Inquiry not found: not in Map and no persisted result',
      data: { jobId, fallback_attempted: true, fallback_outcome: 'no_persisted_result' },
    });
    return null;
  }
  if (tier3.verdict === 'failed') {
    return buildPollView({ jobId, status: 'failed', resultId: null, error: tier3.error.message, debateId: null, terminationReason: null });
  }
  if (tier3.verdict === 'live') {
    return buildPollView({ jobId, status: tier3.record.status, resultId: tier3.record.resultId, error: null, debateId: tier3.record.debateId, terminationReason: null, stageTimings: tier3.record.stageTimings });
  }
  return null;
}

/** Extracted handler for PATCH /api/inquiry/:jobId */
async function handlePatchInquiryJob(req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required', 401); return; }
  try {
    const jobId = param(req, 'jobId', '/api/inquiry/:jobId');
    if (rejectUnsafeJobId(res, jobId)) return;
    const title = (body as Record<string, unknown> | undefined)?.title;
    // t/4897 (Quality review t/4897#4): check the TRIMMED length, matching the store's own
    // check — a 199-char title with surrounding whitespace was being rejected here even
    // though renameInquiryResult would have accepted it.
    if (typeof title !== 'string' || title.trim().length === 0 || title.trim().length > 200) {
      error(res, 'Invalid title: must be a non-empty string of at most 200 characters', 400);
      return;
    }

    const existing = await loadInquiryResult(jobId);
    if (!existing) { error(res, 'Inquiry not found', 404); return; }

    await renameInquiryResult(jobId, title);
    json(res, { jobId, title: title.trim() });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'PATCH /api/inquiry/:jobId failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    // t/4897 (Quality review t/4897#4): pass the store's own status code through (404 on a
    // delete race, 400 on validation) instead of flattening every ActionableError to 500.
    error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500, err);
  }
}

/** Extracted handler for DELETE /api/inquiry/:jobId */
async function handleDeleteInquiryJob(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required', 401); return; }
  try {
    const jobId = param(req, 'jobId', '/api/inquiry/:jobId');
    if (rejectUnsafeJobId(res, jobId)) return;
    const userId = getStorageUserId();

    const job = getInquiryJob(jobId, userId);
    if (job && !isTerminalStatus(job.status)) {
      error(res, 'Inquiry is still running — wait for it to finish before deleting', 409);
      return;
    }

    const existing = await loadInquiryResult(jobId);
    if (!existing) { error(res, 'Inquiry not found', 404); return; }

    await deleteInquiryResult(jobId);
    dropInquiryJob(jobId);
    json(res, { jobId, deleted: true });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'DELETE /api/inquiry/:jobId failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    // t/4897 (Quality review t/4897#4): pass the store's own status code through (404 on a
    // delete race) instead of flattening every ActionableError to 500.
    error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500, err);
  }
}

/** Extracted handler for POST /api/inquiry/:jobId/share */
async function handlePostInquiryShare(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required', 401); return; }
  const jobId = param(req, 'jobId', '/api/inquiry/:jobId/share');
  if (rejectUnsafeJobId(res, jobId)) return;
  // Modest per-user write rate guard — this writes to a public container.
  if (!rateLimiter.checkRate(`inquiry-share-write:${getStorageUserId()}`, 20, 60_000).allowed) {
    json(res, { error: 'rate_limited' }, 429); return;
  }
  try {
    const result = await publishInquiryShare(jobId);
    if (!result) { error(res, 'Inquiry not found', 404); return; }
    json(res, { shareId: result.shareId, url: `/inquiries/${result.shareId}` });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'Failed to publish inquiry share',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    error(res, String(err), 500, err);
  }
}

/** Extracted handler for DELETE /api/inquiry/:jobId/share */
async function handleDeleteInquiryShare(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = getCurrentUser();
  if (!user || user.isAnonymous) { error(res, 'Authentication required', 401); return; }
  const jobId = param(req, 'jobId', '/api/inquiry/:jobId/share');
  if (rejectUnsafeJobId(res, jobId)) return;
  try {
    const existed = await unpublishInquiryShare(jobId);
    json(res, { ok: existed }); // idempotent: revoking a never-shared inquiry is a no-op { ok: false }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'inquiry', level: 'error', message: 'Failed to unpublish inquiry share',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    error(res, String(err), 500, err);
  }
}

export function registerInquiryRoutes(r: Router, _ctx: ServerCtx): void {
  const { get, post, del, patch } = r;

  // POST /api/inquiry — start an inquiry job. NB: string-literal path so extractRoutes.ts sees it.
  post('/api/inquiry', handlePostInquiry);

  // GET /api/inquiry — list the authenticated user's past inquiries (the "My Questions" surface, t/3619).
  // Bare `InquiryResultSummary[]`, mirroring the /api/debates + /api/chats list shape (t/3619 asks to mirror
  // those; they return a bare array, not an envelope). Registered before /api/inquiry/:jobId — the bare path
  // and the one-segment :jobId path don't unify, but list-before-detail matches the debates.ts convention.
  // Authenticated-only like the rest of this group (ADR-0002 #8): we fail closed at the gate even though
  // listInquiryResults is already per-user (anon → []) as defense in depth.
  get('/api/inquiry', handleGetInquiries);

  // GET /api/inquiry/:jobId — poll job state; include the InquiryResult on a terminal job, and fall
  // back to the persisted result when the in-memory job is gone (cross-restart / post-sweep).
  get('/api/inquiry/:jobId', handleGetInquiryJob);

  // PATCH /api/inquiry/:jobId {title} — rename a stored inquiry result (t/4897/t/4885-C).
  // Ownership is inherent: loadInquiryResult/renameInquiryResult read from the caller's own
  // storage scope, so another user's jobId reads as absent — same precedent as GET's 404.
  patch('/api/inquiry/:jobId', handlePatchInquiryJob);

  // DELETE /api/inquiry/:jobId — delete a stored inquiry result and drop any in-memory job
  // entry (t/4897/t/4885-C). 409 while the job is still running; ownership is inherent (same
  // as PATCH above).
  del('/api/inquiry/:jobId', handleDeleteInquiryJob);

  // ── t/3626: owner-authed public-share mint/revoke for an inquiry result. Mirrors the oped pair
  // (routes/oped.ts /api/oped-sets/:setId/share POST+DELETE). publishInquiryShare is owner-scoped
  // (reads via the caller's getStorageUserId), so a non-owner or absent job is an indistinguishable
  // 404 — never leaks existence. The public read is GET /api/public/inquiry/:shareId
  // (routes/inquiryShare.ts, t/3653). 4-segment paths → no collision with the :jobId wildcard. ──
  post('/api/inquiry/:jobId/share', handlePostInquiryShare);

  del('/api/inquiry/:jobId/share', handleDeleteInquiryShare);
}
