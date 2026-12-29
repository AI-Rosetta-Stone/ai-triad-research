// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2573 (parent epic t/2570, Op-Ed Studio spec §9): the /api/oped-sets route
// cluster — the REST *library* surface for the web build (list/load/delete),
// parallel to the debate-session set (routes/debates.ts). Backed by the
// personal oped-set store (storage/opedStore.ts, t/2572).
//
// v1 has NO create/generation route — New-OpEd is PowerShell and the web
// container can't run it (TL feasibility ruling, t/2573). The web UI surfaces a
// "create in the desktop app" affordance; generation stays Electron-only until a
// TS port is decided (separate epic-level call).
//
// Anonymous contract: opedStore returns []/null and no-ops for anonymous users
// (there is no anonymous oped tier). So GET is safe for anon (empty result) and
// DELETE is deliberately left anon-blocked by the default auth gate
// (isAnonAllowedRoute) — an anon caller has no oped-sets to delete.

import type { Router, Handler } from '../httpKit.js';
import type { ServerCtx } from './context.js';
import { json, error, param } from '../httpKit.js';
import { MAX_CONCURRENT_OPED_RUNS, reserveOpedRunSlot } from './opedRunSlots.js';
import { refuseAnonymousOpEdGate, refuseAnonymousUrlFetch, opedModelError } from './opedAnonGate.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { clientSafeMessage } from '../security/accessControl.js';
import { isSafeId, fetchUrlContent, upsertOpedRun, countRunningOpedRuns, getOpedRun } from '../storage/fileIO.js';
import type { RunControlRecord, VoiceState } from '../storage/opedRunStore.js';
import { log } from '../logger.js';
import { listOpedSets, loadOpedSet, deleteOpedSet, getOpedSetsQuotaStatus, finalizeOpedSet } from '../storage/opedStore.js';
import type { OpEdSet, OpEdMember, OpEdParams, PovKey } from '../../../../lib/oped/types.js';
import { parseOpEdRequest } from '../../../../lib/oped/schemas.js';
import type { GenerateOpEdRequest, OpEdGeneratorDeps, OpEdProgressEvent } from '../../../../lib/oped/generate.js';
import { getStorageUserId, isAnonymousUser } from '../security/userContext.js';
import { checkRate } from '../security/rateLimiter.js';
import { publishOpedShare, unpublishOpedShare, refreshOpedShareIfShared } from '../storage/opedShareStore.js';
import { resolveGenerationContext, enforceBackendAllowed } from './generationContext.js';
import { pinModelOnFreeKeys } from './freeKeyModelPin.js';
import { resolveBackend } from '../ai/aiBackends.js';
import { DEFAULT_MODEL } from '../../../../lib/ai-client/index.js';
import { getProjectRoot } from '../config.js';
import { createWebOpEdAdapter, type WebOpEdAdapterOptions } from '../ai/opedAdapter.js';
import { resolveOpEdFunding } from './opedFunding.js';
import { settleOpEdRun } from '../ai/opedPoolAdmission.js';
import { refuseAnonOpEdCreate, opedQuotaStatus, warnIfNearAnonByteCap } from './opedAnonLimits.js';
import * as ai from '../ai/aiBackends.js';
import { OUTLET_BANDS } from '../../../../lib/oped/outletBands.js';
import { randomUUID } from 'crypto';
import path from 'path';

const ROUTE_ID = '/api/oped-sets/:id';

// Set-level topic cap — a short title, not an essay; rejects pathological payloads
// without rejecting legitimately long topic lines. Used by both create and rename.
const MAX_TOPIC_LEN = 2000;

// ── t/2610/t/2893: op-ed generation run registry — SHARED blob store ───────────
// Run-control state (status, per-voice, the per-user concurrency cap, the observational
// GET /api/oped-runs/:runId) lives in a per-user blob store (`opedRunStore`, re-exported via
// fileIO), NOT a per-process Map — so it survives across replicas (maxReplicas>1) and the
// t/2884-class race (an SSE/status request routed to a different replica than the running job)
// is gone. Completion stays authoritative via the durable finalized set (opedStore), NOT this
// store — a cross-replica reconnect / replica recycle recovers via the sets GET (TL Q2, t/2610#3).
// The store lazy-expires stale 'running' blobs (crashed-A protection); no local sweep needed.
// The in-memory job-store marker is removed — this ticket IS that migration.
const OPED_HEARTBEAT_MS = 15_000;

// ── create-request parsing (FromTopic + FromSource-URL) ──
interface ParsedOpEdCreate { topic: string; povs: string[]; params: OpEdParams; url?: string; documentText?: string; sourceName?: string }

// t/276 (t/274#2 contract): an uploaded document arrives as extracted text plus its file name. Same text cap as the
// extractor (lib/extraction TEXT_LIMIT_CHARS), so a document can't exceed what the extractor would have produced.
const MAX_DOCUMENT_TEXT_CHARS = 500_000;
const MAX_SOURCE_NAME_CHARS = 255;

/** The generator fields for a document source: the name travels with the text (lib/oped sets source_mode 'document'). */
function documentSourceFields(documentText: string | undefined, sourceName: string | undefined): { sourceName?: string } {
  return documentText ? { sourceName } : {};
}

/** A document is sent as a pair: the text and the name it came from. Either without the other is an error. */
function documentPairError(b: { documentText?: unknown; sourceName?: unknown }): string | null {
  const hasText = b.documentText !== undefined;
  const hasName = b.sourceName !== undefined;
  if (!hasText && !hasName) return null;
  if (!hasText || typeof b.documentText !== 'string') return 'documentText (string) is required with sourceName';
  if (typeof b.sourceName !== 'string' || !b.sourceName.trim()) return 'sourceName is required with documentText';
  return null;
}

/** Control characters out, as the extractor does (NUL and the C0 controls other than tab, LF and CR), then the caps. */
function normalizeDocument(text: string, name: string): { ok: true; value: { documentText: string; sourceName: string } } | { ok: false; message: string } {
  const documentText = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!documentText) return { ok: false, message: 'documentText is empty' };
  if (documentText.length > MAX_DOCUMENT_TEXT_CHARS) return { ok: false, message: `documentText exceeds ${MAX_DOCUMENT_TEXT_CHARS} characters` };
  const sourceName = name.trim();
  if (sourceName.length > MAX_SOURCE_NAME_CHARS) return { ok: false, message: `sourceName exceeds ${MAX_SOURCE_NAME_CHARS} characters` };
  // The desktop's bare-name rule (t/275): no path separators and no parent references.
  if (/[\\/]/.test(sourceName) || sourceName.includes('..')) return { ok: false, message: 'sourceName must be a bare file name: no path separators and no ".."' };
  return { ok: true, value: { documentText, sourceName } };
}

/** The document source, when present. Mutually exclusive with `url`. */
function parseDocumentSource(b: { url?: unknown; documentText?: unknown; sourceName?: unknown }):
  { ok: true; value?: { documentText: string; sourceName: string } } | { ok: false; message: string } {
  const pairError = documentPairError(b);
  if (pairError) return { ok: false, message: pairError };
  if (b.documentText === undefined) return { ok: true };
  if (b.url !== undefined && b.url !== null && b.url !== '') return { ok: false, message: 'a document and a URL are two sources: send one' };
  return normalizeDocument(b.documentText as string, b.sourceName as string);
}

// t/3858: outlet is OPTIONAL (absent/empty → band default), but if supplied it must be a known key.
// Extracted to keep parseOpEdCreate under the complexity budget.
function validateOutlet(outlet: string | undefined): string | null {
  if (!outlet) return null;
  if (OUTLET_BANDS[outlet]) return null;
  return `params.outlet "${outlet}" is not a known outlet. Valid: ${Object.keys(OUTLET_BANDS).join(', ')}`;
}

/** The create body: the topic, voices and params (parseOpEdCreate), plus an optional document source. */
function parseOpEdCreateRequest(body: unknown): ReturnType<typeof parseOpEdCreate> {
  const b = (body ?? {}) as { topic?: unknown; url?: unknown; documentText?: unknown; sourceName?: unknown };
  const doc = parseDocumentSource(b);
  if (!doc.ok) return { ok: false, status: 400, message: doc.message };
  // t/276: a document can arrive without a topic (the web bridge sends documentText and sourceName only).
  // The file name stands in as the topic, so the set has a label. A topic that is sent is used as sent.
  const hasTopic = typeof b.topic === 'string' && b.topic.trim().length > 0;
  const withTopic = doc.value && !hasTopic ? { ...b, topic: doc.value.sourceName } : b;
  const base = parseOpEdCreate(withTopic);
  if (!base.ok) return base;
  return { ok: true, value: { ...base.value, ...(doc.value ?? {}) } };
}

function parseOpEdCreate(body: unknown): { ok: true; value: ParsedOpEdCreate } | { ok: false; status: number; message: string } {
  const b = (body ?? {}) as { topic?: unknown; params?: OpEdParams; povs?: unknown; url?: unknown; source?: unknown; documentText?: unknown; sourceName?: unknown };
  // t/2807: `url` sources are now supported on web — fetched via the SSRF-hardened
  // fileIO.fetchUrlContent (the same path debates use). `source` (file/PDF/DOCX
  // uploads) still requires the desktop DocConverters path — keep blocking it here
  // (remaining gap tracked as a follow-up; t/2604 P2/P3).
  if (b.source != null) return { ok: false, status: 400, message: 'File/PDF/DOCX sources require the desktop app — paste a URL, or use the desktop app for document uploads' };
  const url = typeof b.url === 'string' && b.url.trim() ? b.url.trim() : undefined;
  const topic = typeof b.topic === 'string' ? b.topic.trim() : '';
  const povs = Array.isArray(b.povs) ? b.povs.filter((p): p is string => typeof p === 'string') : [];
  const params = b.params;
  if (!topic || topic.length > MAX_TOPIC_LEN) return { ok: false, status: 400, message: 'topic is required (non-empty, ≤2000 chars)' };
  if (povs.length === 0) return { ok: false, status: 400, message: 'at least one voice (pov) is required' };
  if (!params || typeof params.model !== 'string') return { ok: false, status: 400, message: 'params.model is required' };
  const outletError = validateOutlet(params.outlet);
  if (outletError) return { ok: false, status: 400, message: outletError };
  // wordCount is OPTIONAL — the outlet band supplies the default (lib/oped/generate.ts resolveOutletBand;
  // New-OpEd.ps1 derives length from the outlet). A default create ("Use outlet band") sends no wordCount,
  // so requiring it 400'd every default web op-ed (t/2685). Coerce absent/invalid/≤0 to the band sentinel 0
  // (mirrors schemas.ts .optional().default(0); generate.ts treats `wordCount > 0 ? … : band.words`).
  const wordCount = typeof params.wordCount === 'number' && params.wordCount > 0 ? params.wordCount : 0;
  return { ok: true, value: { topic, povs, params: { ...params, wordCount }, url } };
}

/** Adapt the global FlightRecorder to OpEdGeneratorDeps.recorder's looser param type
 *  (t/2807). deps.recorder takes Record<string,unknown>; FlightRecorder.record takes the
 *  stricter RecordInput. generate.ts always passes a valid RecordInput shape, so the
 *  forward is safe. Module-level so it doesn't add branch-complexity to driveOpEdRun. */
function toOpEdRecorder(): OpEdGeneratorDeps['recorder'] {
  const r = getGlobalRecorder();
  return r ? { record: (e: Record<string, unknown>) => r.record(e as never) } : null;
}

function applyEventToRun(run: RunControlRecord, event: OpEdProgressEvent, completed: OpEdMember[]): void {
  if (event.type === 'voice_complete') { run.perVoice[event.pov] = 'complete'; completed.push(event.member); }
  else if (event.type === 'voice_failed') run.perVoice[event.pov] = 'failed';
  else if (event.type === 'voice_cancelled') run.perVoice[event.pov] = 'cancelled';
}

/** t/2687: a voice failure is streamed to the client but was NOT logged server-side, so a prod
 *  "voice failed — 0 words" left no diagnostic trail. Emit a structured error with the model/backend/
 *  underlying error so it's detectable, not invisible (silent-degradation rule). No-op for non-failures.
 *  Module-level so it doesn't add branch-complexity to driveOpEdRun. */
function logVoiceFailure(event: OpEdProgressEvent, model: string): void {
  if (event.type !== 'voice_failed') return;
  const evt = event as { pov: string; error?: string };
  // t/4196 Stage 1 (AC3, log-only): null, not the real registry — this module is mocked
  // (partial factory, no getModelRegistry) across many route-level test suites, and this value
  // only ever reaches a diagnostic log line, never a routing decision. Prefix-only, acknowledged.
  const backend = resolveBackend(model || DEFAULT_MODEL, null);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'oped', level: 'error',
    message: `Op-ed voice failed to generate (pov=${evt.pov}, model=${model}, backend=${backend})`,
    error: { name: 'VoiceGenerationError', message: String(evt.error ?? 'unknown') },
  });
}

/** The SSE error frame for a run-level failure. t/467 (Rosetta Stone p/74#28): an ActionableError's stable `code`
 *  (e.g. FREE_POOL_EXHAUSTED, FREE_POOL_UNAVAILABLE, ANON_RUN_COST_CEILING) rides along, so the client maps on a code,
 *  never on message text. */
function runErrorFrame(err: unknown): Record<string, unknown> {
  const ae = err instanceof ActionableError ? err : null;
  return {
    type: 'error',
    ...(ae ? { goal: ae.goal, problem: clientSafeMessage(ae.problem, ae) } : {}),
    ...(ae?.code ? { code: ae.code } : {}),
    message: clientSafeMessage(String(err), err),
  };
}

/** Drive the shared lib/oped generator, streaming each event as an SSE frame and
 *  persisting the assembled set on 'complete' (full OR partial — the core includes
 *  completed members + cancelled markers, so a cancel after 2/3 voices keeps the 2,
 *  TL gap 1). A throw before the core's own 'complete' still persists whatever finished. */
async function driveOpEdRun(
  res: import('http').ServerResponse,
  run: RunControlRecord,
  request: GenerateOpEdRequest,
  writeFrame: (event: Record<string, unknown>) => void,
  heartbeat: ReturnType<typeof setInterval>,
  isClientGone: () => boolean,
  adapterOptions: WebOpEdAdapterOptions = {},
): Promise<void> {
  const completed: OpEdMember[] = [];
  // t/2893: persist the run-control record to the shared store on each transition so the per-user
  // concurrency cap + the observational GET see current state cross-replica. BEST-EFFORT — a persist
  // failure must NOT error the run (the SSE stream + generation continue); it only means the
  // status-GET may lag. Never let a blob write mask a successful generation.
  const persist = async (): Promise<void> => {
    try { await upsertOpedRun(run); }
    catch (e) { log.server.warn({ runId: run.runId, status: run.status, err: String(e) }, 'oped run-control persist failed (best-effort; run continues)'); }
  };
  try {
    // 4-ups matches tsconfig.server rootDir=../ + outDir=dist/server: source
    // src/server/routes/oped.ts + lib/oped/generate.ts land at dist/server/taxonomy-editor/
    // src/server/routes/oped.js and dist/server/lib/oped/generate.js, so ../../../../lib
    // resolves in dist, tsc, AND vitest (a 3-ups path exists in none — it would 500 at runtime).
    const { generateOpEdSet } = await import('../../../../lib/oped/generate.js');
    const deps: OpEdGeneratorDeps = {
      adapter: createWebOpEdAdapter(adapterOptions), // t/616: free-pool funding, when the run uses the pool
      // t/541: grounding's query embedding goes through the server's worker ONNX session (one session per process).
      embedQuery: (text: string) => ai.computeQueryEmbedding(text),
      // t/2609 relocated the op-ed .prompt files from scripts/AITriad/Prompts to
      // lib/oped/prompts; New-OpEd (PS), the parity gate, and Electron main (#1015) already
      // read the new location. The container ships them at /app/lib/oped/prompts via the
      // companion Dockerfile COPY (Rosetta, repo-root-anchored). Repo-root anchor matches.
      promptsDir: path.join(getProjectRoot(), 'lib', 'oped', 'prompts'),
      repoRoot: getProjectRoot(),
      // t/2807: give the core a recorder so Step-0 can flag a supplied-but-unreadable
      // URL source (otherwise it silently degrades to a topic-only op-ed).
      recorder: toOpEdRecorder(),
    };
    for await (const event of generateOpEdSet(request, deps) as AsyncGenerator<OpEdProgressEvent>) {
      applyEventToRun(run, event, completed);
      writeFrame(event as unknown as Record<string, unknown>);
      logVoiceFailure(event, request.params.model);
      if (event.type === 'complete') {
        warnIfNearAnonByteCap(event.set); // t/500#61: anonymous only; size only, never discards the run
        await finalizeOpedSet(event.set);
        run.status = Object.values(run.perVoice).some(s => s === 'cancelled') ? 'cancelled' : 'complete';
      }
      await persist(); // per-event: persist perVoice + status progress for the cross-replica status-GET
    }
    if (run.status === 'running') run.status = 'complete';
    await persist(); // terminal (generator ended without an explicit 'complete' event)
  } catch (err) {
    run.status = 'error';
    await persist(); // terminal: persist the error status for the status-GET
    const opedErrMsg = err instanceof ActionableError
      ? `Op-ed generation failed — goal: ${err.goal} | problem: ${err.problem}`
      : 'Op-ed generation failed';
    getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: opedErrMsg, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    if (completed.length > 0) {
      try { await finalizeOpedSet({ schema_version: 1, set_id: request.set_id, topic: request.topic, params: request.params, created_at: new Date().toISOString(), opeds: completed } as OpEdSet); }
      catch { /* telemetry — silent by design (best-effort partial persist) */ }
    }
    writeFrame(runErrorFrame(err));
  } finally {
    clearInterval(heartbeat);
    // t/721 item 1: settle the run's free-pool admission now (drawn kept, unused hold freed), not at the TTL sweep.
    // Ordering (Security p/93#182): a drawDown after the settle is a no-op on the committed record (a late call is
    // counted through fallbackCall instead). That is safe because voices run sequentially and this run awaits each
    // one before reaching here. If voices ever run in parallel or detached, this settle must wait for all of them.
    await settleOpEdRun(adapterOptions.pool);
    // t/2893: no startedAt restart — that fed the removed in-process TTL sweep. The shared store
    // lazy-expires stale 'running' only; a TERMINAL record persists for the status-GET window (its
    // status is terminal → never counted toward the concurrency cap). Terminal state was persisted above.
    if (!isClientGone()) { try { res.end(); } catch { /* telemetry — silent by design (already closed) */ } }
  }
}

/** The count and size limits on a create, before any spend: t/500's anonymous shape, byte cap and live-set limit
 *  (opedAnonLimits.ts, a no-op for signed-in callers), then the stored-set quota and the one-running-run cap. True when a
 *  429 or 400 was written. Extracted to keep the POST handler under the complexity budget. */
async function refuseOverCreateLimits(res: import('http').ServerResponse, userId: string, voices: number, params: OpEdParams): Promise<boolean> {
  if (await refuseAnonOpEdCreate(res, voices, params.wordCount, params.outlet)) return true;
  const quota = await getOpedSetsQuotaStatus();
  if (!quota.allowed) { json(res, { error: 'quota_exceeded', resource: quota.resource, current: quota.current, limit: quota.limit }, 429); return true; }
  // Shared-store count (self-healing: lazy-expires stale 'running' blobs). No local sweep.
  if (await countRunningOpedRuns(userId) >= MAX_CONCURRENT_OPED_RUNS) {
    json(res, { error: 'concurrency_limit', message: 'You already have an op-ed generating; wait for it to finish.', limit: MAX_CONCURRENT_OPED_RUNS }, 429); return true;
  }
  return false;
}

/** t/3993: validate tagSelection before SSE commits. Logs and returns the client-safe
 *  error message on failure, null on success. Extracted to keep the POST handler under
 *  the complexity budget (same pattern as validateOutlet). */
function tagSelectionError(body: unknown): string | null {
  try {
    parseOpEdRequest(body);
    return null;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'oped', level: 'warn',
      message: 'Op-ed generate request rejected: invalid tagSelection',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return err instanceof ActionableError ? err.problem : clientSafeMessage(String(err));
  }
}

/** set_id validation at the route boundary (the audit class — t/2526 shared
 *  validator): reject a traversal/unsafe id with 400 before the store read. The
 *  store funcs also assertSafeId (defense-in-depth), but pre-validating here maps
 *  a bad id to 400 rather than the store's thrown 400-tagged ActionableError. */
function rejectUnsafeId(res: import('http').ServerResponse, id: string): boolean {
  if (!isSafeId(id)) { error(res, 'Invalid oped-set id', 400); return true; }
  return false;
}

export function registerOpedRoutes(r: Router, _ctx: ServerCtx): void {
  const { get, post, put, del } = r;

  // t/2610 (parent epic t/2604): the web op-ed CREATE surface — an SSE stream that
  // runs the shared lib/oped core server-side (the desktop app runs New-OpEd; the web
  // container can't, so generation moved into the TS core). Mirrors routes/chat.ts:
  // POST opens text/event-stream; every JSON error must be sent BEFORE writeHead(200).
  const createOpEdRun: Handler = async (req, res, body) => {
    // ── Pre-start gate (JSON errors — must precede the SSE headers, TL condition 4) ──
    // t/467 (PI option A): anonymous callers may create op-eds. They route to the free pool via
    // resolveGenerationContext below (t/201), under the PI's monthly provider cap on that key.
    // TL p/16#209: an anonymous caller needs their own storage key (anon_session_id cookie). Without
    // one they would share the '_local' store with the local user, so refuse before any write.
    if (await refuseAnonymousOpEdGate(res)) return;
    const parsed = parseOpEdCreateRequest(body);
    if (!parsed.ok) { error(res, parsed.message, parsed.status); return; }
    const { topic, povs, params, url, documentText, sourceName } = parsed.value;
    // t/500 (t/666): a stored anonymous op-ed has a bounded shape, size and count, all checked before any spend.
    // Tier-backend entitlement via the shared helper (t/2635 — folds op-ed onto the ONE
    // entitlement path in routes/generationContext.ts, replacing the local resolveOpEdModel
    // mirror). Free tier's model is pinned; a free/restricted caller can't reach a premium
    // backend via params.model. Must precede any generation (JSON errors before the SSE headers).
    const { tier, effectiveModel, backend, limitKey } = await pinModelOnFreeKeys(resolveGenerationContext(req, params.model)); // t/3697
    const model = effectiveModel || DEFAULT_MODEL;
    // t/2687: reject an UNREGISTERED model before committing the SSE stream — the shared helper
    // doesn't (resolveBackend only prefix-guesses unknown → 'gemini', so an unregistered id would
    // reach the provider and fail silently mid-generation, "voice failed — 0 words"). Free tier is
    // pinned to a registered model, so this only rejects a caller-chosen unregistered id.
    // t/467 (SO condition 2, TL p/16#213): an unpriced model can't run for an anonymous caller (see opedModelError).
    const modelErr = opedModelError(model, isAnonymousUser());
    if (modelErr) { error(res, modelErr.message, modelErr.status); return; }
    if (enforceBackendAllowed(res, tier, backend)) return;
    // t/3993: validate tagSelection at the server boundary — unknown tag → 400 before SSE commits.
    const tagErr = tagSelectionError(body);
    if (tagErr) { error(res, tagErr, 400); return; }

    const userId = getStorageUserId();
    if (await refuseOverCreateLimits(res, userId, povs.length, params)) return;

    // ── URL source fetch (t/2807) ──
    // Reuse the SSRF-hardened fileIO.fetchUrlContent — the SAME path debates use
    // (t/720-hardened: HTTPS-only, no creds-in-URL, blocks IP-literals/localhost/
    // .local/.internal/.corp, timeout + size-cap + content-type + redirect re-validation).
    // NO second fetch path. Placed AFTER the auth/tier/quota/concurrency gate so an
    // unentitled or over-quota caller can never use this endpoint as a fetch trigger,
    // and BEFORE the SSE stream commits so a fetch failure returns a clean HTTP error
    // instead of a mid-stream frame — never proceed with empty sourceMaterial (t/2722). (TL MUST)
    let sourceMaterial: string | undefined = documentText; // t/276: an extracted document is the source, no fetch
    if (refuseAnonymousUrlFetch(req, res, url)) return;
    if (url) {
      const fetched = await fetchUrlContent(url);
      if (fetched.error || !fetched.content) {
        error(res, `Could not fetch that URL: ${fetched.error || 'no readable content returned'}`, 502);
        return;
      }
      sourceMaterial = fetched.content;
    }

    // ── Funding (t/616): free-pool keys, geo gate and run admission, all refused as JSON before the stream ──
    const runId = randomUUID();
    const funding = await resolveOpEdFunding(req, res, {
      tier, backend, limitKey, model, runId, voices: povs.length, sourceMaterial, outlet: params.outlet, wordCount: params.wordCount,
    });
    if (!funding.ok) return;

    // ── Commit SSE — no JSON error responses after this point ──
    const setId = randomUUID();
    const ac = new AbortController();
    const run: RunControlRecord = { runId, userId, setId, status: 'running', perVoice: Object.fromEntries(povs.map(p => [p, 'pending' as VoiceState])), startedAt: Date.now() };
    await upsertOpedRun(run); // shared store (was opedRuns.set): persist BEFORE the SSE commits so the cap + status-GET see it cross-replica. Throws → httpKit 500 before writeHead (no partial SSE).

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
    let seq = 0;
    let clientGone = false;
    const writeFrame = (event: Record<string, unknown>): void => {
      if (clientGone) return;
      try { res.write(`data: ${JSON.stringify({ runId, seq: seq++, event })}\n\n`); } catch { clientGone = true; /* telemetry — silent by design (socket closed) */ }
    };
    // Heartbeat so the ACA ingress idle-timeout can't sever a ~2-min multi-voice run.
    const heartbeat = setInterval(() => { if (!clientGone) { try { res.write(': ping\n\n'); } catch { clientGone = true; /* telemetry — silent by design (socket closed) */ } } }, OPED_HEARTBEAT_MS);
    // Cancel on client disconnect — res.on('close'), NOT req.on('close') (Node ≥15 trap,
    // t/2522). driveOpEdRun does NOT break the generator on abort: the core cancels
    // in-flight voices and still yields 'complete' with the PARTIAL set (TL gap 1).
    res.on('close', () => { clientGone = true; ac.abort(); });

    writeFrame({ type: 'run_started', runId, setId }); // t/703: setId lets the client check the set after an error-frame stop
    // Generate with the entitlement-resolved (free-tier-pinned) model, not the raw request.
    const request: GenerateOpEdRequest = { set_id: setId, topic, params: { ...params, model }, povs: povs as PovKey[], sourceMaterial, ...documentSourceFields(documentText, sourceName), signal: ac.signal };
    await driveOpEdRun(res, run, request, writeFrame, heartbeat, () => clientGone, funding.adapter);
  };

  post('/api/oped-sets', async (req, res, body) => {
    const userId = getStorageUserId();
    const release = reserveOpedRunSlot(userId, isAnonymousUser());
    if (!release) {
      json(res, { error: 'concurrency_limit', message: 'An op-ed is already generating for you, or the service is busy with anonymous runs. Wait for it to finish, then try again.', limit: MAX_CONCURRENT_OPED_RUNS }, 429); return;
    }
    try {
      await createOpEdRun(req, res, body);
    } finally {
      release();
    }
  });

  // t/2610: observational run status — a dropped SSE stream re-fetches here instead of
  // orphaning the run. Own namespace (not /api/oped-sets/:id) to avoid the :id wildcard.
  // Completion truth is the durable set, so a reconnect that finds no run should fall back
  // to GET /api/oped-sets/:setId (client contract).
  get('/api/oped-runs/:runId', async (req, res) => {
    const runId = param(req, 'runId', '/api/oped-runs/:runId');
    if (rejectUnsafeId(res, runId)) return;
    // Shared store (was opedRuns.get). getOpedRun scopes to the caller's user dir, so another user's
    // run resolves to null → 404; the explicit userId check is defence-in-depth. A cross-replica
    // reconnect that finds no run falls back to GET /api/oped-sets/:setId (client contract, t/2610#3).
    // t/616 (Security p/93#69): an anonymous caller never reads the run store. Anonymous run records are never written
    // (opedRunStore.upsertOpedRun returns early), so there is nothing of theirs to read, and an anonymous caller with no
    // anon_session_id has the storage id '_local', which would otherwise read the local owner's run directory.
    if (isAnonymousUser()) { error(res, 'Run not found', 404); return; }
    const run = await getOpedRun(runId);
    if (!run || run.userId !== getStorageUserId()) { error(res, 'Run not found', 404); return; }
    json(res, { runId: run.runId, setId: run.setId, status: run.status, perVoice: run.perVoice });
  });

  // Row summaries only (topic/camps/voice_count/dates) — never full docs.
  // .inprogress blobs are invisible (store contract). Anonymous → [].
  get('/api/oped-sets', async (_req, res) => {
    try { json(res, await listOpedSets()); }
    catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: 'Failed to list oped-sets', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500, err); // t/2172: a refusal keeps its own status
    }
  });

  // t/2573: read-only quota pre-check (mirrors GET /api/debates/quota-status).
  // MUST be registered before /api/oped-sets/:id — the :id wildcard would otherwise
  // match "quota-status" (both GET, 3 segments; literal wins by first-match).
  // Delegates to getOpedSetsQuotaStatus() so the pre-check never diverges from the
  // cap the finalizeOpedSet path enforces (Shared Utility Rule).
  get('/api/oped-sets/quota-status', async (_req, res) => {
    // t/500 (t/666): a keyed anonymous visitor also gets { limit, used, remaining } for the live-set limit.
    try { json(res, await opedQuotaStatus()); }
    catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: 'Failed to check oped quota', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500, err); // t/2172: a refusal keeps its own status
    }
  });

  // Load a finalized OpEdSet. Partial sets pass through UNTOUCHED — a member's
  // status ('failed'|'cancelled') is data the reader renders, not an error here.
  get('/api/oped-sets/:id', async (req, res) => {
    const id = param(req, 'id', ROUTE_ID);
    if (rejectUnsafeId(res, id)) return;
    try {
      const set = await loadOpedSet(id);
      if (set === null) { error(res, 'Op-ed set not found', 404); return; }
      json(res, set);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'warn', message: 'Failed to load oped-set', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), 404, err);
    }
  });

  del('/api/oped-sets/:id', async (req, res) => {
    const id = param(req, 'id', ROUTE_ID);
    if (rejectUnsafeId(res, id)) return;
    try {
      await deleteOpedSet(id);
      json(res, { ok: true });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: 'Failed to delete oped-set', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500, err); // t/2172: a refusal keeps its own status
    }
  });

  // ── Op-ed public share (t/2727; design t/2723#3, SO-approved e/106#2) ──
  // Pattern A: publish-on-share to a user-agnostic public copy; the public read is
  // GET /api/public/oped/:shareId (routes/opedShare.ts). Owner-only: publishOpedShare
  // reads via the caller's getStorageUserId scope, so a non-owner/absent set is an
  // indistinguishable 404. 5-segment path → no collision with the :id wildcard.
  const SHARE_ROUTE = '/api/oped-sets/:setId/share';
  post('/api/oped-sets/:setId/share', async (req, res) => {
    const setId = param(req, 'setId', SHARE_ROUTE);
    if (rejectUnsafeId(res, setId)) return;
    // t/467: anonymous creation is open, but publishing writes a PUBLIC copy. That is not in the
    // PI's approved scope, so publish stays signed-in only.
    if (isAnonymousUser()) { error(res, 'Sign in to publish op-eds', 403); return; }
    // Modest per-user rate guard — this writes to a public container.
    if (!checkRate(`oped-share-write:${getStorageUserId()}`, 20, 60_000).allowed) {
      json(res, { error: 'rate_limited' }, 429); return;
    }
    try {
      const result = await publishOpedShare(setId);
      if (!result) { error(res, 'Op-ed set not found', 404); return; }
      json(res, { shareId: result.shareId, url: `/share/oped/${result.shareId}` });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: 'Failed to publish oped share', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), 500, err);
    }
  });

  del('/api/oped-sets/:setId/share', async (req, res) => {
    const setId = param(req, 'setId', SHARE_ROUTE);
    if (rejectUnsafeId(res, setId)) return;
    try {
      const existed = await unpublishOpedShare(setId);
      json(res, { ok: existed });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: 'Failed to unpublish oped share', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), 500, err);
    }
  });

  // t/2594 (parent t/2592, TL-approved t/2576#14): rename an existing set — the
  // ONLY mutation on the web build. UPDATE-ONLY: it must never CREATE a set
  // (creation stays Electron-only, TL ruling). Design (p/256#6) fixed the editable
  // field to the set-level `topic`; member headlines/bodies are generated content
  // and are NEVER touched here, so we whitelist `topic` and overlay it onto the
  // STORED set rather than trusting the client's (possibly full-OpEdSet) body.
  put('/api/oped-sets/:id', async (req, res, body) => {
    const id = param(req, 'id', ROUTE_ID);
    if (rejectUnsafeId(res, id)) return;
    const topic = (body as { topic?: unknown } | null)?.topic;
    if (typeof topic !== 'string' || topic.trim() === '' || topic.length > MAX_TOPIC_LEN) {
      error(res, `topic is required and must be a non-empty string (≤${MAX_TOPIC_LEN} chars)`, 400);
      return;
    }
    try {
      // load-then-404 — the load-bearing guard: a PUT to an absent id is NOT a
      // create, it's a 404. Keeps op-ed creation Electron-only.
      const stored = await loadOpedSet(id) as OpEdSet | null;
      if (stored === null) { error(res, 'Op-ed set not found', 404); return; }
      // Existing set → finalizeOpedSet does NOT quota-check (verified: it gates
      // NEW sets only). Only `topic` changes; every member passes through intact.
      await finalizeOpedSet({ ...stored, topic });
      // t/4927: a rename refreshes an existing public share's projection in place (same
      // shareId) so the public copy's topic isn't left stale. Best-effort — the rename
      // above has already persisted, so a refresh failure here must not undo it.
      await refreshOpedShareIfShared(id).catch((err) => {
        log.server.warn({ err, setId: id }, 'Op-ed share refresh after rename failed (best-effort)');
        getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'warn', message: 'Op-ed share refresh after rename failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      });
      json(res, { ok: true });
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'oped', level: 'error', message: 'Failed to rename oped-set', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      error(res, String(err), (err as { statusCode?: number }).statusCode ?? 500, err);
    }
  });
}
