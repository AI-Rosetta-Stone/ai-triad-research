// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2239: the embeddings half of aiBackends.ts, moved here unchanged when that file reached the 1500-line max-lines cap.
// aiBackends.ts re-exports every export below, so import from there, as before.

import path from 'path';
import { execFile } from 'child_process';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { EMBED_SCRIPT, resolveDataPath, isEmbeddingWorkerOffloadEnabled } from '../config.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import fs from 'fs';
import { readDataFile } from '../storage/readDataFile.js';
import { readVectorFile, isRepoBackedSource, VECTOR_RETRY_MS } from './vectorSource.js';
import { EMBEDDINGS_LOAD_RETRY_MS } from '../topicEmbeddingsReadiness.js';
import { resolveEmbeddings, type EmbeddingFallback } from '../../../../lib/embeddings/embeddingResolver.js';
import type { EmbeddingsFile } from '../../../../lib/electron-shared/embeddingIO.js';
// t/1641/t/1643: in-process ONNX all-MiniLM-L6-v2 384-dim encoder (shared lib, t/1651).
// Aliased on import — this file also exports `computeEmbeddings`. Provides the hosted
// fallback when the Python ML venv is absent (DevOps venv slim, t/1642).
import {
  computeEmbedding as onnxComputeEmbedding,
  computeEmbeddings as onnxComputeEmbeddings,
  tryWarmup as onnxTryWarmup,
} from '../../../../lib/embeddings/onnxEmbedding.js';
// t/3183 (t/2977 Item B): off-main-thread ONNX compute via the shared worker (t/3181). Consumed
// only when EMBEDDING_WORKER_OFFLOAD is on; flag-off never touches this path (byte-identical).
import { computeEmbeddingsOffThread, isWorkerPoolShedError, poolStats } from '../../../../lib/embeddings/offThreadEmbedding.js';
import { ONNX_MISS_BATCH, computeInSubBatches, embedViaWorker } from './onnxSubBatches.js';

export const PYTHON = process.platform === 'win32' ? 'python' : 'python3';

// ── Embeddings ──

let embeddingsCache: EmbeddingsFile | null = null;
// t/2941: which copy the cache holds, and when the repository was last tried (a fallback or a failed load is retried, VECTOR_RETRY_MS).
let embeddingsSource: 'repo' | 'share' = 'repo';
let lastAttemptAt = 0;
let refreshInFlight = false;
let loadFailedAt = 0; // 0: the last load did not fail
// Hydrate-once dedup: coalesce concurrent callers onto one fs.readFile (t/3085).
let embeddingsLoadInFlight: Promise<EmbeddingsFile | null> | null = null;
// t/3086: Python availability probe result. Declared here so _setPythonAvailableForTest (below)
// satisfies no-use-before-define. Populated lazily by isPythonEmbeddingAvailable().
let _pythonAvailable: boolean | null = null;

function getEmbeddingsPath(): string {
  return path.join(resolveDataPath('taxonomy/Origin'), 'embeddings.json');
}
const EMBEDDINGS_REL_PATH = path.join('taxonomy', 'Origin', 'embeddings.json');

/**
 * Load the precomputed embeddings.json once, asynchronously, with promise coalescing so
 * concurrent callers all await the same read rather than each issuing a separate disk I/O.
 * t/3085: replaces sync fs.readFileSync; ENOENT promoted to warn because in prod ACA
 * (github-api mode) the file never reaches /tmp — every absence fires this path.
 */
async function loadEmbeddingsFileAsync(): Promise<EmbeddingsFile | null> {
  if (embeddingsCache) return embeddingsCache;
  if (embeddingsLoadInFlight) return embeddingsLoadInFlight;
  // t/2941 (Quality on #8358): hosted, a failed load is not repeated on every request: each try reads the file from the repository.
  if (loadFailedAt !== 0 && isRepoBackedSource() && Date.now() - loadFailedAt < EMBEDDINGS_LOAD_RETRY_MS) return null;
  embeddingsLoadInFlight = (async () => {
    lastAttemptAt = Date.now();
    try {
      const { buf, source, cause } = await readVectorFile('embeddings.json');
      const raw = buf.toString('utf-8');
      const parsed = JSON.parse(raw) as EmbeddingsFile;
      embeddingsCache = parsed;
      embeddingsSource = source;
      loadFailedAt = 0;
      const nodeCount = Object.keys(parsed.nodes ?? {}).length;
      if (source === 'share') log.server.warn({ component: 'embeddings', rows: nodeCount, cause }, 'embeddings.json: the repository read failed; serving the share copy (t/2941)');
      getGlobalRecorder()?.record({
        type: 'system.info', component: 'ai-backends', level: 'info',
        message: `embeddings.json loaded: ${nodeCount} nodes`,
        data: { embeddings_node_count: nodeCount, embeddings_model: parsed.model },
      });
      return embeddingsCache;
    } catch (err) {
      loadFailedAt = Date.now();
      const code = (err as NodeJS.ErrnoException).code;
      // t/3085: ENOENT promoted to warn — in prod ACA (github-api mode) the file never
      // reaches /tmp, so every request hits this path. It is not a normal miss; it is the
      // root-cause symptom that triggers ~3,600 ONNX re-embeds per debate.
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'ai-backends', level: 'warn',
        message: code === 'ENOENT'
          ? 'embeddings.json not found — re-embedding all taxonomy texts (quota impact in prod)'
          : 'embeddings.json unreadable — falling back to full re-embed (API quota)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return null;
    } finally {
      embeddingsLoadInFlight = null;
    }
  })();
  return embeddingsLoadInFlight;
}

/** Pre-warm the embeddings cache at server startup (t/3085). Fire-and-forget; errors are FR-recorded. */
export async function prewarmEmbeddingsCache(): Promise<void> {
  await loadEmbeddingsFileAsync();
}

/**
 * t/2941: after a fallback to the share try the repository again, at most once per VECTOR_RETRY_MS (after a failed load: EMBEDDINGS_LOAD_RETRY_MS) and one read at a time. The old vectors keep being served
 * until a repository read succeeds; a share answer never replaces them. Triggered by the readiness and status reads, so a quiet revision recovers too.
 */
function refreshIfStale(): void {
  if ((embeddingsCache && embeddingsSource === 'repo') || lastAttemptAt === 0 || refreshInFlight || embeddingsLoadInFlight || Date.now() - lastAttemptAt < (embeddingsCache ? VECTOR_RETRY_MS : EMBEDDINGS_LOAD_RETRY_MS)) return;
  if (!embeddingsCache) { loadFailedAt = 0; void loadEmbeddingsFileAsync(); return; }
  refreshInFlight = true;
  lastAttemptAt = Date.now();
  void readVectorFile('embeddings.json').then(({ buf, source }) => {
    if (source !== 'repo') return;
    const parsed = JSON.parse(buf.toString('utf-8')) as EmbeddingsFile;
    embeddingsCache = parsed;
    embeddingsSource = 'repo';
    log.server.info({ component: 'embeddings', rows: Object.keys(parsed.nodes ?? {}).length }, 'embeddings.json: the repository copy now replaces the share copy (t/2941)');
  }).catch((err: unknown) => {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'ai-backends', level: 'warn', message: 'embeddings.json: retrying the repository read failed; the share copy stays', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  }).finally(() => { refreshInFlight = false; });
}

/** t/2941: which copy the served vectors come from. */
export function getEmbeddingsSource(): 'repo' | 'share' { return embeddingsSource; }

/** t/3086: probe result after prewarmEmbeddingsCache() resolves. */
export function getEmbeddingsCacheStatus(): { present: boolean; nodeCount: number | null } {
  refreshIfStale();
  if (!embeddingsCache) return { present: false, nodeCount: null };
  return { present: true, nodeCount: Object.keys(embeddingsCache.nodes ?? {}).length };
}

const EMBEDDING_DIM = 384; // all-MiniLM-L6-v2

/**
 * t/3165: RESOLUTION probe (presence != resolution). The t/3165 class is a cache that is
 * present (nodeCount>0) but doesn't actually resolve a keyed lookup at runtime (stale/wrong
 * corpus, or empty/corrupt vectors). Asserts a canary id resolves to a real EMBEDDING_DIM
 * vector — the SAME `nodes[id].vector` lookup the compute path uses (embeddingResolver.ts),
 * so /readyz gates on the real resolve path, not mere file presence. `/readyz` and DevOps2's
 * deploy gate (t/3091) share this single predicate.
 *
 * t/2748: the canary ids are an ARGUMENT, taken from the topic's own taxonomy (the first few node ids of its first camp file, topicEmbeddingsReadiness.ts, the rule of
 * t/2163#13): no constant of the AI topic stays in code. Ready when at least one of them resolves; no ids at all is not resolving. `canaryId` is the one that resolved, else the first.
 */
export function getEmbeddingsResolution(canaryIds: readonly string[]): {
  present: boolean; nodeCount: number | null; resolves: boolean; canaryId: string;
} {
  refreshIfStale();
  const cache = embeddingsCache;
  const present = !!(cache && cache.nodes && Object.keys(cache.nodes).length > 0);
  const nodeCount = cache ? Object.keys(cache.nodes ?? {}).length : null;
  const nodes = cache?.nodes ?? {};
  const resolvedId = canaryIds.find((id) => {
    const vec = Object.hasOwn(nodes, id) ? nodes[id]?.vector : undefined;
    return Array.isArray(vec) && vec.length === EMBEDDING_DIM && vec.some((v) => v !== 0);
  });
  // t/3192: non-prod-only test knob — force resolves:false so /readyz returns 503 warming, letting
  // DevOps exercise the deploy warm-gate's FIRE arm (resolves:false → block the traffic-shift)
  // against a REAL staging/throwaway revision without an actually-broken cache. Gated to
  // NODE_ENV!=='production' so it can NEVER force a false-negative /readyz in prod.
  const forceResolvesFalse = process.env.NODE_ENV !== 'production' && process.env.READYZ_FORCE_RESOLVES_FALSE === '1';
  const resolves = !forceResolvesFalse && present && resolvedId !== undefined;
  return { present, nodeCount, resolves, canaryId: resolvedId ?? canaryIds[0] ?? '' };
}

/** Reset the embeddings cache — test isolation only. */
export function _resetEmbeddingsCacheForTest(): void {
  embeddingsSource = 'repo';
  lastAttemptAt = 0;
  refreshInFlight = false;
  loadFailedAt = 0;
  embeddingsCache = null;
  embeddingsLoadInFlight = null;
}

/** Pre-set Python availability without spawning the probe — test isolation only. */
export function _setPythonAvailableForTest(v: boolean): void {
  _pythonAvailable = v;
}

/** Clear the cached Python-availability probe result so the next call re-runs it — test isolation only. */
export function _resetPythonAvailableForTest(): void {
  _pythonAvailable = null;
}

// Exported (t/4287) so routes/ai.ts can size its endpoint timeout per chunk count — see below.
export const EMBEDDINGS_REQUEST_TIMEOUT_MS = 45_000;

// Chunk-and-yield ceiling for a single computeEmbeddings call (t/2914 item 2). One large
// in-process ONNX batch blocks the event loop for the whole compute — a real prod 2389-text
// batch froze it ~46.8s → 500, past ACA's liveness deadline, and the t/2905 concurrency cap
// can't catch a *single* request. Splitting the batch and yielding (setImmediate) between
// chunks keeps the loop responsive to health checks + other work during a big compute.
// TUNE from the first post-deploy large-compute trace (t/2904 loop-delay/heap observability).
// t/3180 (t/2977 Item A, interim relief): 256→128 — the t/3165 incident's novel-text batches
// (~200/792) still blocked the loop enough to trip ACA liveness 503s at chunk=256; halving the
// chunk yields the loop 2× as often between ONNX passes → fewer liveness 503s. Interim only
// (reduces, doesn't eliminate — the durable fix is worker-offload, t/2977 Item B / t/3183).
// t/4287: chunks run SEQUENTIALLY (resolveEmbeddingsChunked) — a smaller chunk size does NOT
// cut a batch's total compute time, only yields more often. routes/ai.ts scales its endpoint
// timeout by chunk count instead of lowering this constant.
export const EMBEDDING_COMPUTE_CHUNK = 128;


// t/3183 C6 (t/2977#6) — PROVISIONAL demand baseline for the novel-text class's 3rd recurrence.
// The worker (Item B) raises the compute CEILING (a big batch no longer blocks the loop) but does
// NOT bound DEMAND. When a single request's NOVEL (cacheHits=0) count exceeds this, we emit ONE
// WARN naming the requester — never a hard reject — so an unbounded-demand caller is visible BEFORE
// it saturates the worker queue (offload on) or the loop (offload off).
//
// TIERING vs LARGE_RECOMPUTE_WARN_ITEMS=64 (routes/ai.ts, #1720) — intentionally NOT redundant
// (TL p/522#134):
//   • 64  = "notable volume" — a large recompute happened (INFO/WARN, expected under cold cache).
//   • 256 = "demand baseline exceeded — the DEMAND itself may be the bug" (the class's failure mode).
//
// 256 is CALIBRATED (t/3199, TL sign-off t/3199#3) on two independent axes — it must sit ABOVE the
// legit residual-novel-per-turn max or it fires every normal debate (noise = dead gate):
//  • Organic demand: a normal turn's residual-novel count is ~200 (trace-derived from t/3165 — the
//    792/1347 batches were largely STATIC corpus, now cached, so they over-state a normal turn).
//    256 > ~200 → normal turns never false-fire.
//  • Physical ceiling: the offload worker computes ~10 texts/s (measured at the re-canary) and the
//    route timeout is ~50s → a single all-novel request hits a ~500-text wall. 256 ≈ HALF that wall,
//    so the WARN fires with ~2× margin BEFORE requests start timing out.
// Validated at the storm-replay canary (GREEN — staging rev 0000166, image b2b79c95; t/3209). t/3085
// residual (kept visible): that storm was SYNTHETIC (uniform 128-novel/request), so the ORGANIC leg
// stays trace-derived, not directly measured — the prod-turn re-confirm (t/3210) closes it after the
// flag flips ON. WARN-only; never a hard cap.
const NOVEL_TEXT_DEMAND_BASELINE = 256;

// Resolve a (possibly large) batch in chunks, yielding the event loop between chunks. Safe
// because resolveEmbeddings is order-preserving and per-text pure (local cache-hit or chain
// compute), so concatenating per-chunk results is identical to resolving the whole batch at
// once. Exported for unit test. `chunkSize` and `chunkTimeoutMs` are injectable so tests can
// force chunking small and verify per-chunk timeout behaviour (t/2985).
export async function resolveEmbeddingsChunked(
  texts: string[],
  ids: string[] | undefined,
  local: EmbeddingsFile | null,
  chain: EmbeddingFallback[],
  chunkSize: number = EMBEDDING_COMPUTE_CHUNK,
  chunkTimeoutMs: number = EMBEDDINGS_REQUEST_TIMEOUT_MS,
): Promise<number[][]> {
  // t/2985: timeout is per-chunk, not aggregate — large healthy batches complete while a
  // stuck chunk still gets bounded. The outer withTimeout (aggregate) was removed.
  // t/3074 TL-GV: stamp .timeout at the rejection throw site (not via message-matching —
  // that was fragile-prose per t/2952; a wording drift in withTimeout would silently revert
  // timeouts to 500). Promise.race owns the rejection object so the marker is structural.
  const resolveChunk = async (t: string[], i: string[] | undefined): Promise<number[][]> => {
    const timeoutErr = Object.assign(
      new Error(`embeddings-chunk timed out after ${chunkTimeoutMs / 1000}s`),
      { timeout: true },
    );
    const timeoutRace = new Promise<never>((_, reject) =>
      setTimeout(() => reject(timeoutErr), chunkTimeoutMs),
    );
    return Promise.race([resolveEmbeddings(t, i, local, chain), timeoutRace]);
  };
  if (texts.length <= chunkSize) return resolveChunk(texts, ids);
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += chunkSize) {
    const vecs = await resolveChunk(texts.slice(i, i + chunkSize), ids?.slice(i, i + chunkSize));
    for (const v of vecs) out.push(v);
    // Yield the loop between chunks so a big compute can't monopolize it past the liveness deadline.
    if (i + chunkSize < texts.length) await new Promise<void>((r) => setImmediate(r));
  }
  return out;
}

// t/1641/t/1643: `_explicitApiKey` is retained for call-site arity (server.ts passes
// the free-tier key) but is no longer consumed — embeddings are computed by the local
// Python encoder or the in-process ONNX fallback, both 384-dim/all-MiniLM-L6-v2, no API.
/**
 * t/3373: emit the clean, greppable worker-pool-shed WARN token IFF `err` is a queue-shed (i.e. its
 * ActionableError carries WORKER_POOL_SHED_CODE). Does NOT throw or swallow — the offload wrapper
 * re-throws so the resolve/fallback/503 path is byte-identical. Must be called at the offload
 * boundary (before resolveEmbeddings, which discards the shed code into a generic error). Exported
 * so the shed-vs-generic discrimination is unit-testable without the full computeEmbeddings surface.
 * component:'api' is the proven Log-Analytics sink (t/3110/t/3308 lesson); DevOps matches the token.
 */
export function logWorkerPoolShedIfApplicable(err: unknown, ctx: { requester: string; inputCount: number }): void {
  if (!isWorkerPoolShedError(err)) return;
  log.api.warn(
    { component: 'api', subsystem: 'ai-backends', requester: ctx.requester, inputCount: ctx.inputCount, ...poolStats() },
    'embeddings worker-pool shed',
  );
}

/** t/2735: the corpus a compute resolves ids against: another topic's (null = it has none), else the process-wide one. */
async function corpusFor(opts?: { corpus?: EmbeddingsFile | null }): Promise<EmbeddingsFile | null> {
  return opts?.corpus === undefined ? loadEmbeddingsFileAsync() : opts.corpus;
}

export async function computeEmbeddings(
  texts: string[], ids?: string[], _explicitApiKey?: string,
  opts?: { requester?: string; corpus?: EmbeddingsFile | null },
): Promise<{ vectors: number[][]; cacheHits: number; cacheMisses: number }> {
  const startMs = Date.now();
  // t/3183: label the caller so a worker-queue shed WARN (offload on) and the demand-baseline WARN
  // both name WHO. Defaults to 'unknown' — callers pass the route/usage (see routes/ai.ts).
  const requester = opts?.requester ?? 'unknown';
  // t/2735: `opts.corpus` is the corpus of ANOTHER topic (null = it has none: every id is a miss); absent = the process-wide corpus, exactly as before.
  const local = await corpusFor(opts);
  // t/3086: pre-pass hit count (cheap dict lookup, same data resolveEmbeddings uses).
  const cacheHits = (ids && local)
    ? ids.filter(id => id != null && Object.hasOwn(local.nodes, id) && local.nodes[id] != null).length // t/2782: an own key only, an inherited name such as `constructor` is a miss
    : 0;
  const cacheMisses = texts.length - cacheHits;

  // t/3183 C6: the worker raises the compute ceiling but does not bound demand (class's 3rd
  // recurrence). One WARN per over-baseline request makes an unbounded-demand caller visible
  // BEFORE it saturates the worker queue / starves the loop — offload on or off.
  if (cacheMisses > NOVEL_TEXT_DEMAND_BASELINE) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ai-backends', level: 'warn',
      message: `Novel-text demand ${cacheMisses} exceeds by-design baseline ${NOVEL_TEXT_DEMAND_BASELINE} (calibrated: organic-normal ~200 + ~500-text throughput/timeout wall, t/3199) — the worker raises the compute ceiling but does not bound demand; check for an unbounded-demand caller`,
      data: { requester, cacheMisses, cacheHits, baseline: NOVEL_TEXT_DEMAND_BASELINE, inputCount: texts.length },
    });
  }

  const chain: EmbeddingFallback[] = [];

  // Local Python encoder stays primary when present (TL ruling t/1641#10).
  if (await isPythonEmbeddingAvailable()) {
    chain.push({
      name: 'python-batch',
      compute: (t, missingIds) => {
        const finalIds = missingIds
          ? missingIds.map((id, j) => id ?? `_idx_${j}`)
          : t.map((_, j) => `_idx_${j}`);
        return computeBatchViaLocalPython(t, finalIds);
      },
    });
  }

  // t/1641/t/1643: in-process ONNX all-MiniLM-L6-v2 (shared lib t/1651) — hosted
  // fallback when the Python ML venv is absent (DevOps venv slim, t/1642). Same
  // 384-dim vector space as the stored corpus; no API key, no network.
  if (isEmbeddingWorkerOffloadEnabled()) {
    // t/3183 (t/2977 Item B): flag ON → run the ONNX pass in the shared worker thread so a large
    // miss-text batch can't block the event loop past ACA's liveness deadline (t/3165). Widen the
    // worker's Float32Array views → number[][] for the resolver. A shed/crash rejects (load-shed
    // 503) and is NOT caught here — an in-thread recompute would reintroduce the exact starvation the
    // offload removes.
    // t/3209 (C1 — the SO single-session invariant): do NOT call onnxTryWarmup() under the flag. It
    // warms/inits a MAIN-THREAD ONNX session, but the WORKER owns the only session (t/3181); warming
    // here too was a 2× ~250MB model double-load that could OOM under storm load (the C1 defect the
    // canary surfaced alongside the emit bug). The worker inits ONNX itself; if it's genuinely
    // unavailable the worker fails LOUD → resolveEmbeddings "all fallbacks failed" (caught below),
    // which the canary sees — no silent in-thread fallback.
    chain.push({
      name: 'onnx-batch-worker',
      compute: (t) => embedViaWorker(t, requester) // t/520: misses in bounded sub-batches (onnxSubBatches.ts)
        .catch((err: unknown) => {
          // t/3373: emit the clean shed token HERE, then re-throw UNCHANGED (byte-identical resolve
          // path). It must be here — resolveEmbeddings swallows each fallback's error and re-throws a
          // generic 'All embedding fallbacks failed', so the shed's ActionableError.code is gone by
          // computeEmbeddings' catch. See logWorkerPoolShedIfApplicable.
          logWorkerPoolShedIfApplicable(err, { requester, inputCount: t.length });
          throw err;
        }),
    });
  } else if (await onnxTryWarmup()) {
    // Flag OFF → today's exact in-thread call (warms + uses the main-thread session) → byte-identical.
    chain.push({ name: 'onnx-batch', compute: (t) => computeInSubBatches(t, ONNX_MISS_BATCH, requester, (b) => onnxComputeEmbeddings(b)) });
  }

  // t/3165 observability: emit the RESOLVED chain + the offload-flag value to Pino/stdout. The
  // completion record at :821 lands in the FR ring ONLY (invisible to Log Analytics) — which is
  // precisely why the "offload looked engaged at flip but silently wasn't" regression took inference
  // to diagnose. A prod compute now self-reports on stdout: offloadFlag=false + chain=['onnx-batch']
  // (in-process, main-thread — the t/3165 starvation shape) vs offloadFlag=true +
  // chain=['onnx-batch-worker'] (engaged). Unconditional + pre-compute → can't be masked by a
  // swallowed downstream error.
  // t/3246: emit under the established component:'api' (proven to reach Log Analytics) with the
  // subsystem identity in a `subsystem` field — the earlier novel component:'ai-backends' kept
  // offloadFlag/chainMembers invisible in LA (same drop as the synth serialize_ms lines).
  log.api.info({
    component: 'api', subsystem: 'ai-backends', requester,
    offloadFlag: isEmbeddingWorkerOffloadEnabled(),
    chainMembers: chain.map(c => c.name),
    inputCount: texts.length, cacheHits, cacheMisses,
  }, 'computeEmbeddings chain resolved');

  try {
    // t/2985: timeout is now per-chunk inside resolveEmbeddingsChunked — no aggregate ceiling.
    const result = await resolveEmbeddingsChunked(texts, ids, local, chain);
    const elapsedMs = Date.now() - startMs;
    getGlobalRecorder()?.record({
      type: 'ai.response', component: 'ai-backends', level: 'info',
      message: `computeEmbeddings completed: ${texts.length} inputs in ${elapsedMs}ms`,
      data: { inputCount: texts.length, dimensions: result[0]?.length ?? 0, elapsedMs, chainMembers: chain.map(c => c.name), cacheHits, cacheMisses },
    });
    return { vectors: result, cacheHits, cacheMisses };
  } catch (err) {
    const elapsedMs = Date.now() - startMs;
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ai-backends', level: 'error',
      message: `Embedding computation failed after ${elapsedMs}ms (${texts.length} inputs)`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      data: { inputCount: texts.length, elapsedMs, chainMembers: chain.map(c => c.name) },
    });
    // t/3209: also surface the underlying error to Pino/stdout (→ Log Analytics). The FR record above
    // lives in the ring buffer only, so a container-side compute failure was previously invisible in
    // logs — the offload NO-GO was diagnosable ONLY by inference (zero worker/fallback lines reached
    // stdout). The real cause (e.g. the worker's ERR_MODULE_NOT_FOUND surfaced through resolveEmbeddings)
    // is now greppable instead of masked by the generic ActionableError below.
    log.api.error({ component: 'api', subsystem: 'ai-backends', inputCount: texts.length, elapsedMs, chainMembers: chain.map(c => c.name), err: String(err) }, 'computeEmbeddings failed');
    // t/2985: distinguish a per-chunk timeout from an empty-chain init failure so triage
    // isn't misdirected to a packaging cause when the encoder worked but timed out.
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('timed out')) {
      throw new ActionableError({
        goal: 'Compute embeddings',
        problem: `Embedding chunk timed out after ${elapsedMs}ms (${texts.length} inputs) — a ${EMBEDDING_COMPUTE_CHUNK}-text chunk exceeded the ${EMBEDDINGS_REQUEST_TIMEOUT_MS / 1000}s per-chunk budget`,
        location: 'aiBackends.computeEmbeddings',
        nextSteps: [
          `Increase EMBEDDINGS_REQUEST_TIMEOUT_MS (currently ${EMBEDDINGS_REQUEST_TIMEOUT_MS}ms) if ONNX compute on this host is slower than expected`,
          'Or reduce the batch size sent to /api/embeddings/compute',
        ],
      });
    }
    // e/134 (Shared Lib handoff, e/134#2 + t/3538): resolveEmbeddings now throws a well-formed
    // ActionableError naming the tried fallback chain. Preserve that precise diagnosis instead of
    // relabeling EVERY failure as an ONNX-init failure — the old blanket wrap misdirected triage
    // (a fallback-exhaustion or worker-module error reported as "ONNX fallback failed to initialize").
    // Only synthesize the generic ONNX message when the underlying error is NOT already actionable.
    if (err instanceof ActionableError) throw err;
    throw new ActionableError({
      goal: 'Compute embeddings',
      problem: `No local embedding encoder available after ${elapsedMs}ms — the Python sentence-transformers venv is absent and the in-process ONNX all-MiniLM-L6-v2 fallback failed to initialize`,
      location: 'aiBackends.computeEmbeddings',
      nextSteps: [
        'Verify the baked ONNX model directory is present (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
        'Or install Python with sentence-transformers: pip install sentence-transformers',
      ],
    });
  }
}

function computeBatchViaLocalPython(texts: string[], ids: string[]): Promise<number[][]> {
  const input = texts.map((text, i) => ({ id: ids[i], text }));
  return new Promise((resolve, reject) => {
    const child = execFile(PYTHON, [EMBED_SCRIPT, 'batch-encode'], { timeout: 120_000, maxBuffer: 50 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { reject(new Error(`Python batch-encode failed: ${err.message}\n${stderr}`)); return; }
      try {
        const map = JSON.parse(stdout) as Record<string, number[]>;
        const vectors = ids.map(id => map[id]);
        if (vectors.some(v => !v || !Array.isArray(v))) { reject(new Error('Incomplete vectors from batch-encode')); return; }
        resolve(vectors as number[][]);
      } catch (e) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'ai-backends',
          level: 'warn',
          message: 'Failed to parse batch-encode output',
          error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack },
        });
        reject(new Error(`Parse failed: ${e}`));
      }
    });
    child.stdin?.write(JSON.stringify(input));
    child.stdin?.end();
  });
}

// ── Python embedding availability probe ──

function isPythonEmbeddingAvailable(): Promise<boolean> {
  if (_pythonAvailable !== null) return Promise.resolve(_pythonAvailable);
  return new Promise(resolve => {
    execFile(PYTHON, ['-c', 'import sentence_transformers'], { timeout: 10_000, windowsHide: true }, (err) => {
      _pythonAvailable = !err;
      // t/3176 (Fallback-Path Logging): unavailable Python → the compute path silently degrades to
      // the ONNX/API fallback for the process lifetime. WARN (not info) so it surfaces in prod logs.
      if (!_pythonAvailable) log.server.warn('[embeddings] Python sentence-transformers unavailable — using API only');
      resolve(_pythonAvailable);
    });
  });
}

function computeQueryViaLocalPython(text: string): Promise<number[]> {
  return new Promise((resolve, reject) => {
    execFile(PYTHON, [EMBED_SCRIPT, 'encode', text], { timeout: 60_000, maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) { reject(new Error(`Python embed failed: ${err.message}\n${stderr}`)); return; }
      try {
        const v = JSON.parse(stdout) as number[];
        if (!Array.isArray(v) || v.length === 0) { reject(new Error('Empty vector')); return; }
        resolve(v);
      } catch (e) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'ai-backends', level: 'warn',
          message: 'Failed to parse Python embedding output',
          error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack },
        });
        reject(new Error(`Parse failed: ${e}`));
      }
    });
  });
}

// ── Query embedding LRU cache ──

const QUERY_CACHE_MAX = 256;
const _queryCache = new Map<string, number[]>();

function getCachedQueryEmbedding(text: string): number[] | undefined {
  const vec = _queryCache.get(text);
  if (vec) {
    _queryCache.delete(text);
    _queryCache.set(text, vec);
  }
  return vec;
}

function setCachedQueryEmbedding(text: string, vec: number[]): void {
  if (_queryCache.size >= QUERY_CACHE_MAX) {
    const oldest = _queryCache.keys().next().value!;
    _queryCache.delete(oldest);
  }
  _queryCache.set(text, vec);
}

async function tryPythonEmbedding(text: string): Promise<number[] | undefined> {
  if (!(await isPythonEmbeddingAvailable())) return undefined;
  try {
    const vec = await computeQueryViaLocalPython(text);
    setCachedQueryEmbedding(text, vec);
    return vec;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'ai-backends', level: 'warn',
      message: 'Local Python embedding failed; falling back to in-process ONNX',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    _pythonAvailable = false;
    return undefined;
  }
}

async function tryWorkerEmbedding(text: string): Promise<number[]> {
  // t/520: offload on → the worker's session, the process's only one (t/520#13); no in-process fallback.
  const [vec] = await embedViaWorker([text], 'query').catch((err: unknown) => {
    logWorkerPoolShedIfApplicable(err, { requester: 'query', inputCount: 1 });
    log.api.error({ component: 'api', subsystem: 'ai-backends', requester: 'query', err: String(err) }, 'query embedding via the worker failed'); throw err;
  });
  setCachedQueryEmbedding(text, vec);
  return vec;
}

async function tryOnnxEmbedding(text: string): Promise<number[] | undefined> {
  // In-process ONNX all-MiniLM-L6-v2 (shared lib t/1651) — hosted fallback when the
  // Python ML venv is absent (DevOps venv slim, t/1642). Same 384-dim space as the
  // stored corpus; no API key, no network. Offload off: the main thread owns the only session.
  if (!(await onnxTryWarmup())) return undefined;
  try {
    const vec = await onnxComputeEmbedding(text);
    setCachedQueryEmbedding(text, vec);
    return vec;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'ai-backends', level: 'error',
      message: 'In-process ONNX query embedding failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    return undefined; // fall through to the ActionableError below
  }
}

// t/1641/t/1643: `_explicitApiKey` is retained for call-site arity (server.ts passes
// the free-tier key) but is no longer consumed — the query embedding is computed by
// the local Python encoder or the in-process ONNX fallback, both 384-dim/all-MiniLM-L6-v2.
// This closes t/1643: the old Gemini fallback returned a 3072-dim RETRIEVAL_QUERY vector
// in a different vector space than the stored 384-dim MiniLM corpus, silently breaking
// cosine similarity whenever Python was absent.
export async function computeQueryEmbedding(text: string, _explicitApiKey?: string): Promise<number[]> {
  const cached = getCachedQueryEmbedding(text);
  if (cached) return cached;

  const viaPython = await tryPythonEmbedding(text);
  if (viaPython) return viaPython;
  if (isEmbeddingWorkerOffloadEnabled()) return tryWorkerEmbedding(text);
  const viaOnnx = await tryOnnxEmbedding(text);
  if (viaOnnx) return viaOnnx;

  throw new ActionableError({
    goal: 'Compute query embedding',
    problem: 'No local embedding encoder available — the Python sentence-transformers venv is absent and the in-process ONNX all-MiniLM-L6-v2 fallback failed to initialize',
    location: 'aiBackends.computeQueryEmbedding',
    nextSteps: [
      'Verify the baked ONNX model directory is present (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
      'Or install Python with sentence-transformers: pip install sentence-transformers',
    ],
  });
}

/** t/520: updateNodeEmbeddings' worker path (offload on): the worker's session, never a second main-thread one. */
async function embedNodeBatchViaWorker(texts: string[]): Promise<number[][]> {
  try {
    return await embedViaWorker(texts, 'update-node-embeddings');
  } catch (err) {
    logWorkerPoolShedIfApplicable(err, { requester: 'update-node-embeddings', inputCount: texts.length });
    log.api.error({ component: 'api', subsystem: 'ai-backends', requester: 'update-node-embeddings', err: String(err) }, 'node batch embedding via the worker failed');
    throw new ActionableError({
      goal: 'Update node embeddings',
      problem: 'The ONNX embedding worker failed while embedding a node batch',
      location: 'aiBackends.updateNodeEmbeddings',
      nextSteps: ['Read the log line "node batch embedding via the worker failed" for the cause', 'Retry; a shed worker recovers after its backoff'],
    });
  }
}

export async function updateNodeEmbeddings(nodes: { id: string; text: string; pov: string; exclusionText?: string }[]): Promise<void> {
  if (nodes.length === 0) return;
  const filePath = getEmbeddingsPath();
  // t/1641: encode a batch of {id,text} to an id→vector map. Local Python
  // sentence-transformers is primary when present; the in-process ONNX
  // all-MiniLM-L6-v2 fallback (shared lib t/1651) covers the hosted case where
  // the Python ML venv has been slimmed away (DevOps venv slim, t/1642). Same
  // 384-dim/all-MiniLM-L6-v2 space either way; no API key, no network.
  const encodeBatch = async (batch: { id: string; text: string }[]): Promise<Record<string, number[]>> => {
    const ids = batch.map(b => b.id);
    const texts = batch.map(b => b.text);
    let vecs: number[][] | null = null;
    if (await isPythonEmbeddingAvailable()) {
      try {
        vecs = await computeBatchViaLocalPython(texts, ids);
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'ai-backends', level: 'warn',
          message: 'Local Python batch embedding failed; falling back to in-process ONNX',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        _pythonAvailable = false;
      }
    }
    if (!vecs && isEmbeddingWorkerOffloadEnabled()) vecs = await embedNodeBatchViaWorker(texts); // t/520: one session
    if (!vecs) vecs = await encodeViaOnnx(texts);
    const map: Record<string, number[]> = {};
    ids.forEach((id, i) => { map[id] = vecs![i]; });
    return map;
  };

  const vectors = await encodeBatch(nodes.map(n => ({ id: n.id, text: n.text })));
  const exclNodes = nodes.filter(n => n.exclusionText);
  const exclVectors: Record<string, number[]> = exclNodes.length > 0
    ? await encodeBatch(exclNodes.map(n => ({ id: n.id, text: n.exclusionText! })))
    : {};
  const data = await loadEmbeddingsBaseline();
  for (const node of nodes) {
    if (vectors[node.id]) {
      data.nodes[node.id] = {
        pov: node.pov,
        vector: vectors[node.id],
        exclusion_vector: exclVectors[node.id] ?? null,
      };
    }
  }
  data.node_count = Object.keys(data.nodes).length;
  // e/134 #1 (CRITICAL): this is a production write path. A disk-full or read-only-mount
  // condition previously threw a raw exception with no FR record and no ActionableError.
  // Record + wrap so the failure is diagnosable and carries recovery guidance.
  try {
    // embeddings.json is genuine data-of-record (not class-A state), the write-side mirror of
    // readDataFile.ts's own documented large-file exception: 63 MB exceeds the GitHub Contents
    // API's 1 MB limit, so this bypasses the storage backend by design on both read
    // (largeFile:true) and write. getDataRoot() is correct here.
    // eslint-disable-next-line local/no-data-root-write -- see comment above
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ai-backends', level: 'error',
      message: `Failed to write embeddings.json (${data.node_count} nodes)`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      data: { path: filePath, nodeCount: data.node_count },
    });
    throw new ActionableError({
      goal: 'Persist updated node embeddings',
      problem: 'Writing embeddings.json failed — likely a full disk, read-only mount, or permission denial on the data root',
      location: 'aiBackends.updateNodeEmbeddings',
      nextSteps: [
        'Check the data-root disk for a full or read-only condition (ENOSPC / EROFS / EACCES)',
        `Verify the process can write to ${filePath} and its parent directory`,
        'Re-run the embedding update once the disk/mount condition is resolved',
      ],
      innerError: err, // t/2761: chain the raw fs error rather than embedding its message
    });
  }
  embeddingsCache = null;
  embeddingsLoadInFlight = null; // bust any in-flight read that would return the stale file
}

/** The embeddings.json updateNodeEmbeddings merges into: the stored file, or (WARN, data-losing) an EMPTY baseline when it cannot be read. */
async function loadEmbeddingsBaseline(): Promise<EmbeddingsFile> {
  try {
    const buf = await readDataFile(EMBEDDINGS_REL_PATH, { largeFile: true });
    return JSON.parse(buf.toString('utf-8')) as EmbeddingsFile;
  }
  catch (err) {
    // t/3176 (Fallback-Path Logging): a read failure here silently starts from an EMPTY baseline —
    // this write only re-adds the current nodes, so any embeddings the file held for OTHER nodes are
    // dropped until the next full re-embed. That data-losing degradation must not be silent. WARN.
    // e/134 #2: the FR record is mandatory in server scope (docs/error-handling.md) — the Pino WARN
    // alone doesn't reach a flight-recorder dump; record both.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ai-backends', level: 'warn',
      message: 'updateNodeEmbeddings: embeddings file unreadable — continuing with an EMPTY baseline (other nodes’ stored embeddings are discarded this write; they re-populate on the next full embed)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      data: { path: EMBEDDINGS_REL_PATH },
    });
    log.api.warn(
      { err: (err as Error).message, path: EMBEDDINGS_REL_PATH },
      'updateNodeEmbeddings: embeddings file unreadable — continuing with an EMPTY baseline (other nodes’ stored embeddings are discarded this write; they re-populate on the next full embed)',
    );
    return { model: 'all-MiniLM-L6-v2', dimension: 384, node_count: 0, nodes: {} };
  }
}

/** The in-process ONNX arm of updateNodeEmbeddings' encodeBatch: warm up (or throw the no-encoder ActionableError), then embed in bounded sub-batches. */
async function encodeViaOnnx(texts: string[]): Promise<number[][]> {
  if (!(await onnxTryWarmup())) {
    throw new ActionableError({
      goal: 'Update node embeddings',
      problem: 'No local embedding encoder available — the Python sentence-transformers venv is absent and the in-process ONNX all-MiniLM-L6-v2 fallback failed to initialize',
      location: 'aiBackends.updateNodeEmbeddings',
      nextSteps: [
        'Verify the baked ONNX model directory is present (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
        'Or install Python with sentence-transformers: pip install sentence-transformers',
      ],
    });
  }
  try {
    return await computeInSubBatches(texts, ONNX_MISS_BATCH, 'update-node-embeddings', (b) => onnxComputeEmbeddings(b));
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'ai-backends', level: 'error',
      message: 'In-process ONNX batch embedding failed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    throw new ActionableError({
      goal: 'Update node embeddings',
      problem: 'The in-process ONNX all-MiniLM-L6-v2 encoder failed while embedding a node batch',
      location: 'aiBackends.updateNodeEmbeddings',
      nextSteps: [
        'Verify the baked ONNX model directory is intact (AI_TRIAD_ONNX_MODEL_DIR points to model.onnx + tokenizer.json + tokenizer_config.json)',
        'Or install Python with sentence-transformers: pip install sentence-transformers',
      ],
    });
  }
}
