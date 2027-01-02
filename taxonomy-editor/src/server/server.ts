// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Azure Application Insights — re-add @azure/monitor-opentelemetry when
// upstream OpenTelemetry vulnerabilities are patched (see p/2#12).

/**
 * Web server for the Taxonomy Editor.
 * Serves the React SPA and provides REST + WebSocket APIs that mirror
 * the Electron IPC bridge (window.electronAPI).
 */

import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { spawn, execFile, ChildProcess } from 'child_process';
import { getGlobalRecorder, setGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { warmup as warmupEmbeddings } from '../../../lib/embeddings/onnxEmbedding.js';
import { prewarmEmbeddingsCache, getEmbeddingsCacheStatus } from './ai/aiBackends.js';
import { startEventLoopMonitor } from './eventLoopMonitor.js';
import { trackRequest, endRequest, slowRequestHeap } from './inflightRequests.js';
import { startEmbedQueueDepthMonitor } from './embedQueueDepthMonitor.js';
import { startGroundingSweep } from './groundingSweepScheduler.js';
import { enforceReadOnlyGuard, getReadOnlyPrincipalEntries } from './readOnlyGuard.js';
import { logUnreachableAllowlistEntriesAtBoot } from './identityAllowlistCheck.js';
import { resolveAnalyticsBootPlan } from './analyticsBootConfig.js';

const require = createRequire(import.meta.url);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { WebSocketServer, WebSocket } from 'ws';
import {
  PORT, getDataRoot, getStateRoot, assertStateRootIsolation, getApiKey, hasApiKey, storeApiKey, deleteApiKey, deleteAllApiKeys, rotateApiKeyMaterial,
  getStoredApiKeys, addApiKey, removeApiKey, resolveDataPath,
  getPaidGeminiFallbackKey, setPaidGeminiFallbackKey, deletePaidGeminiFallbackKey,
  BROKER_SCRIPT, SCRIPTS_DIR, getProjectRoot, type AIBackend,
  STORAGE_MODE, CACHE_DIR, isEmbeddingWorkerOffloadEnabled, getEmbeddingWorkerPoolSize, getMaxReplicas,
} from './config.js';
import { effectivePerReplicaRpm } from './ai/rpmLimiter.js';
import { configureEmbeddingWorkerPool, computeEmbeddingsOffThread } from '../../../lib/embeddings/offThreadEmbedding.js';
import { GitHubAPIBackend } from './storage/githubAPIBackend.js';
import { pollLeaseConfigFromEnv } from './pollLeaseConfig.js';
import { sharedOverlayStateFromEnv, startSharedOverlayDrainFromEnv } from './sharedOverlayWiring.js';
import { writeLifecycleDump, lifecycleDumpPruneSince, LIFECYCLE_DUMP_MAX_COUNT, LIFECYCLE_DUMP_MAX_AGE_MS } from './lifecycleDumps.js';
import { SessionBranchManager, setSessionBranchNameStore } from './storage/sessionBranchManager.js';
import { requestSessionBranch } from './requestSessionBranch.js';
import { initAzureBlobBackends } from './storage/blobBackendInit.js';
import { bootSourcesReader } from './sourcesBoot.js';
import { flushOverlaysWithDeadline, shutdownGates, FORCE_EXIT_TIMEOUT_MS } from './shutdownOverlayFlush.js';
import { logRequestMetrics, REQUEST_METRICS_LOG_DELAY_MS } from './requestMetricsLog.js';
import { runWithUser, getCurrentUserId, getSessionBranchName, setSessionBranchName, deriveStorageUserId, isAnonymousUser, type UserContext } from './security/userContext.js';
import { sanitizeClientBuild } from './security/anonGetAllowlist.js';
import { isAuthDisabledAllowed, isPathWithinDir, isTerminalAccessAllowed, isAnonAllowedRoute, invalidRouteParam, missingApiKeyError, resolveTestPersonaOverride } from './security/accessControl.js';
import { sanitizeUserText } from './security/contentSanitizer.js';
import { anonRouteDecision } from './anonAiRoutes.js';
import { anonRequestIdentity, refuseUnkeyedHostedAnonymous } from './anonRequestIdentity.js';
import { loadAnonSessionSecret } from './security/anonSessionSecret.js';
import { loadSessionBranchKey } from './security/sessionBranchKey.js';
import { startAnonOpedSweep } from './storage/opedStore.js';
import { startDraftSweeper } from './community/draftStore.js';
import { anonCookieClearHeaders } from './anonCookieClear.js';
import { readBody, isClientAborted, logClientAborted } from './requestBody.js';
import { logSensitiveRoute } from './sensitiveRouteLog.js';
import { enforceAuthGate, enforceAnonRouteGuard, type AuthGateCtx, type AuthGateDeps } from './authGates.js';
import { currentAllowlist, type AuthorizedUsersFile } from './authorizedUsers.js';
import { getRollbackStatus } from './rollbackStatus.js';
import { getErrorSummaryCached, type ErrorEntry } from './errorAggregation.js';
import { isCaseStatus } from './support/types.js';
import * as organizations from './organizations.js';
import { json, error, param, query, createRouter, withEndpointTimeout, normalizedRequestPath, type Handler } from './httpKit.js';
import { computeIsPublicPath } from './publicPaths.js';
import { resolveAllowedOrigins, corsOriginFor, resolveBindHost, isNonLoopbackDevBind, enforceCrossOriginMutationGuard, isWebSocketOriginAllowed } from './networkSecurity.js';
import { parseCookies } from './httpCookies.js';
import { webSocketAuthVerdict } from './wsAuth.js';
import { registerAllRoutes } from './routes/all.js';
import { invalidateConflictsCache, warmConflictsCache } from './routes/conflicts.js';
import { handleAnonAuthEndpoints } from './anonAuthEndpoints.js';
import { setDataRootReady, setDataRootFailed } from './routes/dataRootReadiness.js'; // t/3309: data-root → /readyz readiness cache
import { buildLoginPage, FORBIDDEN_PAGE, SW_HEAL_SCRIPT_CSP_HASH, loginPageHeaders } from './loginPage.js';
import type { ServerCtx } from './routes/context.js';
import { listFlags, setFlag, deleteFlag, type FlagDef } from './featureFlags.js';
import { drainServerLogLines } from './serverLogBuffer.js';
import { initAnonymousSessionStore } from './storage/anonymousSessionStore.js';
import { ensureFreePoolBudgetBooted } from './storage/freePoolBudget.js';
import { checkProviderBinding } from './ai/providerBinding.js';
import * as community from './community/community.js';
import { frCallerContext } from './frCallerContext.js';
import * as fileIO from './storage/fileIO.js';
import { setDefaultTopicCampPrefixes } from './storage/defaultTopicCamps.js';
import { FEEDBACK_CATEGORIES, isFeedbackCategory, paginateFeedback } from './storage/feedbackStore.js';
import { stampNodeAuthorship, diffNodes, changedFields } from './storage/editMeta.js';
import { computeNodeConflicts, type TaxNode, type NodeConflict } from './community/nodeConflicts.js';
import { getConfig, getConfigState, writeConfig, forceReload as reloadRuntimeConfig, diffFromDefaults } from './runtimeConfig.js';
import { setRuntimeCredentials, clearRuntimeCredentials, getCredentials } from './security/githubAppAuth.js';
import { validateStagingBootGuard, validateStagingBranchPrefix } from './security/stagingBootGuard.js';
import * as proxyTiers from './ai/proxyTiers.js';
import { enforceWriteLimit } from './writeRateLimit.js';
import * as analytics from './community/analytics.js';
import { FlightRecorder } from '../../../lib/flight-recorder/flightRecorder.js';
import { INQUIRY_BOOT_ID } from './inquiryJobs.js';
import { log, runWithRequestContext, generateRequestId, getRequestId, getRequestContext, getRequestTopicId } from './logger.js';
import { createTopicContextResolver } from './topicContextResolver.js';
import { createTopicManifestReadFile } from './topicManifestRead.js';
import { createTopicRegistry } from './topicRegistry.js';
import { createTopicBackendRegistry } from './storage/topicBackendRegistry.js'; // t/2170 slice 2 A
import { createTopicBlobBackends } from './storage/topicBlobBackends.js'; // t/2172 PR3
import { topicBlobEnvironment } from './topicBlobEnvironment.js';
import { configureCommunityTopicStores } from './community/communityTopicStore.js'; // t/2176
import { runBootDataRootCheck, assertBootConfig } from './bootDataRootCheck.js'; // t/2163 D2c part 1
import { createBootEmbeddingsReadiness, runBootEmbeddingsProbe, topicCanaryIds, createCanaryIdsMemo } from './topicEmbeddingsReadiness.js'; // t/2163 D2c part 2
import { configureVectorSource } from './ai/vectorSource.js'; import { validateTopicDataRoot } from './storage/dataRootValidator.js'; import { setDefaultTopicLayout, requireDefaultTopicLayout } from './storage/defaultTopicLayout.js'; import { readDefaultContextWithin } from './bootDefaultContext.js'; // t/2300 slice 1 (ServerStorage); t/2875 the default topic layout slot
import { buildTopicReadinessContext } from './topicReadinessContext.js'; // t/2421
import { createHostedLeadImageTrigger } from './leadImageTriggerHosted.js';
import { createTopicReadiness, topicIsReadyForRequest } from './topicReadiness.js'; // t/2163 D2
import { createTopicReadinessReporter } from './topicReadinessReporter.js'; // t/2437
import { getDataRootReadyState } from './routes/dataRootReadiness.js';
import { parseTopicPrefix, topicIdForRequest } from './topicPrefix.js'; // t/2160 F2
import { refuseUnknownTopic, refuseUnavailableTopic } from './topicRefusalDocument.js'; import { repairUrlIdPath } from './urlIdPath.js'; // t/2715, t/2835
import { classifyRoute, topicRouteGate, topicGatedForCaller, NOT_AVAILABLE_BODY } from './routeTopicClasses.js'; // t/2170 B0
import { createCallerMayReadTopic } from './topicCallerGate.js'; // t/2590
import { loadRoleRecordsAtBoot } from './roleRecords.js'; // t/2174 R1: role records name their topic; loaded once, compared with the env lists, read by nothing yet
import { logTopicWarning } from './topicWarn.js';
import { BUILTIN_AI_MANIFEST } from '../../../lib/topic/builtinAi.js'; import { setLoginHeroAiTopicId } from './loginHero.js'; // t/2761
import { BASE_BRANCH_REF } from './storage/baseBranchRef.js';
import { requestClientFields } from './requestFingerprint.js';
import {
  registerReviewHandler,
  getReviewQueue,
  getReviewStats,
  getReviewDetail,
  executeReviewAction,
} from './community/admin/reviewRegistry.js';
import type { ReviewAction } from './community/admin/types.js';
import { calibrationReviewHandler } from './community/admin/calibrationHandler.js';
import { communityReviewHandler } from './community/admin/communityReviewHandler.js';
import { serveStatic } from './staticServe.js';
import { normalizePrincipalNameHeader, getIdentityMapKey, getRequestStableId } from './principalName.js';
import { broadcastTaxonomyUpdate } from './taxonomyBroadcast.js';
import { createEventHub } from './eventHub.js'; // t/2164 K5
import { watchSocketLiveness } from './socketLiveness.js';
import { wireSiteState, primeOperatorLists } from './storage/siteStateWiring.js';
import { createSessionActivity, SESSION_SWEEP_MS, IDLE_CLOSE_REASON } from './sessionActivity.js';

// Register review domain handlers at startup so the unified admin endpoints
// (queue/stats/action/detail) can delegate to them (t/646, t/647, t/650).
registerReviewHandler(calibrationReviewHandler);
registerReviewHandler(communityReviewHandler);

// ── Server-side flight recorder ──
const serverRecorder = new FlightRecorder({ capacity: 2000, dumpOnError: false });
// t/803: stamp the per-request correlation id (from the logger ALS) onto every
// flight-recorder event recorded during request handling, so server events
// correlate to the originating HTTP request. An explicit request_id passed to
// record() still wins; outside a request the field is omitted.
const _baseServerRecord = serverRecorder.record.bind(serverRecorder);
// t/3067: stamp _sessionBranch on every event so session-scoped dump filtering
// can isolate this user's events from the global ring buffer at write time.
// Object.assign avoids the object-literal excess-property check (RecordInput
// doesn't declare _sessionBranch; Shared Lib owns that type).
serverRecorder.record = (input) => _baseServerRecord(
  Object.assign({}, input, { request_id: getRequestId(), _sessionBranch: getSessionBranchName() ?? null }),
);
serverRecorder.intern('component', 'server');
serverRecorder.intern('component', 'git');
serverRecorder.intern('component', 'data-pull');
serverRecorder.intern('component', 'copy-status');
serverRecorder.intern('component', 'auth');
serverRecorder.intern('component', 'github-api');
serverRecorder.intern('component', 'cache');
serverRecorder.intern('component', 'session');
serverRecorder.intern('component', 'storage');

/* eslint-disable @typescript-eslint/no-use-before-define -- callback runs after module init; SERVER_VERSION, SERVER_START_TIME, githubBackend all safe at call-time */
serverRecorder.setContextProvider(() => {
  const ctx: Record<string, unknown> = {
    server: {
      version: SERVER_VERSION,
      started_at: SERVER_START_TIME,
      uptime_s: Math.round(process.uptime()),
      node_version: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    memory: {
      rss_mb: Math.round(process.memoryUsage().rss / 1048576),
      heap_used_mb: Math.round(process.memoryUsage().heapUsed / 1048576),
      heap_total_mb: Math.round(process.memoryUsage().heapTotal / 1048576),
    },
    data: {
      data_root: getDataRoot(),
    },
    environment: {
      deploy_tag: process.env.DEPLOY_TAG ?? null,
      auth_disabled: process.env.AUTH_DISABLED ?? null,
      storage_mode: STORAGE_MODE,
    },
    azure: {
      replica_name: process.env.CONTAINER_APP_REPLICA_NAME ?? null,
      container_start_time: process.env.WEBSITES_CONTAINER_START_TIME ?? null,
      dns_suffix: process.env.CONTAINER_APP_ENV_DNS_SUFFIX ?? null,
      revision: process.env.CONTAINER_APP_REVISION ?? null,
    },
  };

  // t/899: the caller behind the dump (identity classes only, no names or ids): auth.{idp,has_stable_id,is_admin,...}, quota.tier.
  Object.assign(ctx, frCallerContext());

  // Add GitHub API state when in API mode (githubBackend populated after startup)
  if (githubBackend) {
    ctx.storage = {
      mode: STORAGE_MODE,
      cache_generation: githubBackend.getCacheGeneration(),
      cache_file_count: githubBackend.getCachedFileCount(),
      cache_hit_rate: githubBackend.getCacheHitRate(),
      main_sha: githubBackend.getMainSha(),
      last_poll_age_s: githubBackend.getLastPollAge(),
    };
    ctx.github = {
      rate_limit_remaining: githubBackend.getRateLimitRemaining(),
      rate_limit_resets_at: githubBackend.getRateLimitResetsAt(),
      circuit_state: githubBackend.getCircuitState(),
      active_branches: githubBackend.getActiveBranchCount(),
    };
  }

  return ctx;
});
/* eslint-enable @typescript-eslint/no-use-before-define */

setGlobalRecorder(serverRecorder);
// The flight-recorder named-pipe listener is Windows-only desktop/dev IPC — its
// path (\\.\pipe\…) is invalid on Linux, where it emits a noisy EACCES and is
// useless to the headless server (which exposes flight-recorder dumps over HTTP).
// Only start it on Windows, and never let a failure abort server startup. (t/722)
if (process.platform === 'win32') {
  try {
    serverRecorder.startPipeListener(process.pid);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'server',
      level: 'warn',
      message: 'Flight-recorder pipe listener failed to start (non-fatal)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

export { serverRecorder };

// t/3724: one boot event between the last good poll and a first 404 is enough to distinguish
// a routine process restart from a crash from a scale-to-zero cycle — the discriminating signal
// the incident that filed this ticket couldn't get from the inquiry events alone. boot_id is
// shared with inquiryJobs.ts's INQUIRY_BOOT_ID by design (see that file's t/3724 coordination note).
getGlobalRecorder()?.record({
  type: 'server.started', component: 'server', level: 'info',
  message: 'Server process started',
  data: {
    pid: process.pid,
    boot_id: INQUIRY_BOOT_ID,
    build_date: process.env.BUILD_DATE ?? null,
    build_commit: process.env.BUILD_COMMIT ?? null,
    node_version: process.version,
  },
});

// Merge the bounded server-log buffer into a server dump's ndjson as `log.line`
// entries, so a dump is self-contained for offline triage without a Log
// Analytics query (operator request). Log lines are already pino-redacted and
// re-scrubbed in serverLogBuffer; they live in their own capped buffer so they
// never evict curated flight-recorder events.
function appendServerLogs(ndjson: string): string {
  const logs = drainServerLogLines();
  if (logs.length === 0) return ndjson;
  const tail = logs.map(l => JSON.stringify({ type: 'log.line', component: 'server-log', ...l })).join('\n');
  return (ndjson.endsWith('\n') ? ndjson : ndjson + '\n') + tail + '\n';
}

// L1 (t/720): AUTH_DISABLED makes every request an anonymous user with full
// access — fine for local/dev single-operator use, catastrophic in production.
// Hard-block it under NODE_ENV=production (force auth back on) and warn loudly
// whenever it is set so a misconfigured deploy can't silently run wide open.
if (process.env.AUTH_DISABLED === '1') {
  if (!isAuthDisabledAllowed()) {
    delete process.env.AUTH_DISABLED;
    serverRecorder.record({
      type: 'system.error', component: 'server', level: 'error',
      message: 'AUTH_DISABLED=1 is not permitted when NODE_ENV=production — ignoring it and enforcing authentication.',
    });
    log.security.error('AUTH_DISABLED=1 ignored in production; authentication is enforced. Remove AUTH_DISABLED or unset NODE_ENV=production.');
  } else {
    log.security.warn('AUTH_DISABLED=1 — authentication is bypassed (all requests anonymous with full access). Never use this in production.');
  }
}

// ── Storage backend selection ──

let githubBackend: GitHubAPIBackend | null = null;
let stopSharedOverlayDrain: (() => void) | null = null; // t/552 DRAINING timer, stopped in shutdown()
let sessionManager: SessionBranchManager | null = null;

if (STORAGE_MODE === 'github-api') {
  // t/77 Phase 0: Validate staging boot guard (fail-closed: prevent staging from accessing prod data)
  validateStagingBootGuard();
  validateStagingBranchPrefix();

  // t/509 (t/504): pass the poll lease. Inert at one replica (the backend arms it only when maxReplicas > 1).
  const pollLease = pollLeaseConfigFromEnv(process.env, getMaxReplicas());
  // t/613: the shutdown/crash dump cap and its prune floor, so the live retention rule is visible in the boot log.
  { const since = lifecycleDumpPruneSince(); log.server.info({ maxCount: LIFECYCLE_DUMP_MAX_COUNT, maxAgeDays: LIFECYCLE_DUMP_MAX_AGE_MS / 86_400_000, pruneSince: since === null ? 'none' : new Date(since).toISOString() }, 'lifecycle dump retention at boot (t/613)'); }
  log.server.info({ pollLease: pollLease ? { maxReplicas: pollLease.maxReplicas, armed: pollLease.maxReplicas > 1, container: pollLease.container ?? '(backend default)' } : null }, 'GitHub poll lease config at boot (t/509)');
  // t/553 (t/503 PR 4): shared overlay state + commit lock, only when the account URL and container are both set.
  const sharedOverlayState = sharedOverlayStateFromEnv(process.env);
  githubBackend = new GitHubAPIBackend({
    cacheDir: CACHE_DIR,
    recorder: serverRecorder,
    ...(pollLease ? { pollLease } : {}),
    ...(sharedOverlayState ? { sharedOverlayState } : {}),
  });
  // t/757 (t/865): the backend's own resolved gate (configured AND OVERLAY_SHARED_STATE_ENABLED AND COMMIT_READY), so the
  // log can't say active while the backend is inert. enabledEnv is the raw flag, for comparison.
  log.server.info({ sharedOverlayState: { ...githubBackend.getSharedOverlayState(), enabledEnv: process.env.OVERLAY_SHARED_STATE_ENABLED === '1' } }, 'shared overlay state at boot, from the backend gate (t/553, t/688#3, t/757)');
  stopSharedOverlayDrain = startSharedOverlayDrainFromEnv(process.env);
  sessionManager = new SessionBranchManager(githubBackend, serverRecorder);
  // t/911 (ServerStorage p/52#97): with shared overlay state active, the session branch NAME is decided once in a request and
  // kept in the private store, so every replica and every background commit reads the same one (never recomputed from the
  // principal). Without it, names are remembered in this process only. Must be wired before the session-branch-key exists.
  if (sharedOverlayState && githubBackend.getSharedOverlayState().active) {
    const nameStore = sharedOverlayState.store;
    setSessionBranchNameStore({
      read: (u) => nameStore.readSessionBranch(u),
      writeIfAbsent: (u, n) => nameStore.writeSessionBranchIfAbsent(u, n),
      overwrite: (u, n) => nameStore.writeSessionBranch(u, n),
    });
  }
  fileIO.setBackend(githubBackend);
  serverRecorder.record({
    type: 'storage.mode', component: 'storage', level: 'info',
    message: `Storage mode: github-api (cache: ${CACHE_DIR})`,
    data: { mode: 'github-api', cacheDir: CACHE_DIR },
  });

  // User content (chats, debates, community) lives in Azure Blob Storage.
  // Taxonomy/conflicts/calibration stay on the GitHub backend.
  // t/4756: initialize blob backends with fail-closed validation (extracted to blobBackendInit.ts)
  await initAzureBlobBackends(serverRecorder);
  bootSourcesReader(); // t/2038 (D-146): canonical.txt from the private sources repo when SOURCES_* is configured
} else {
  // FilesystemBackend is the default in fileIO.ts — no action needed
  serverRecorder.record({
    type: 'storage.mode', component: 'storage', level: 'info',
    message: `Storage mode: filesystem (data root: ${getDataRoot()})`,
    data: { mode: 'filesystem', dataRoot: getDataRoot() },
  });
}

log.storage.info({ mode: STORAGE_MODE }, 'Storage mode selected');

/**
 * Ensure a session branch exists before any write operation.
 * In API mode, writes cannot target main directly (branch protection).
 * This lazily creates `api-session/{userId}` from main HEAD on first edit
 * and updates the ALS context so GitHubAPIBackend.getEffectiveRef() sees the branch.
 */
async function ensureSessionBranch(): Promise<void> {
  if (!githubBackend || !sessionManager) return; // filesystem mode — no-op
  const userId = getCurrentUserId();
  const branchName = await sessionManager.ensureBranch(userId);
  setSessionBranchName(branchName);
}

// ── Express-like micro-router (zero dependencies) ──

// Handler type + the json/error/param/query helpers live in ./httpKit.ts (t/1295)
// so extracted route clusters (routes/*.ts) share the same contract.
const routes: { method: string; path: string; handler: Handler }[] = [];

function get(p: string, h: Handler) { routes.push({ method: 'GET', path: p, handler: h }); }
function post(p: string, h: Handler) { routes.push({ method: 'POST', path: p, handler: h }); }
function put(p: string, h: Handler) { routes.push({ method: 'PUT', path: p, handler: h }); }
function patch(p: string, h: Handler) { routes.push({ method: 'PATCH', path: p, handler: h }); }
function del(p: string, h: Handler) { routes.push({ method: 'DELETE', path: p, handler: h }); }

// t/1295: registrar + read-mostly context for extracted route clusters
// (routes/*.ts). getGithubBackend is a live getter (not a snapshot) so clusters
// registered at module-load don't capture a stale null before async init assigns it.
const router = createRouter(routes);

// Server identity — resolved once at startup. Threaded to routes/meta.ts (/health)
// via ServerCtx; also used by the startup log + flight-recorder context provider.
const SERVER_VERSION = (() => {
  const candidates = [
    path.resolve(__dirname, '../package.json'),
    path.resolve(__dirname, '../../package.json'),
    '/app/package.json',
  ];
  for (const p of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(p, 'utf-8'));
      if (pkg.version) return pkg.version as string;
    } catch { /* telemetry — silent by design;  try next */ }
  }
  return '0.0.0';
})();

const SERVER_START_TIME = new Date().toISOString();

// t/1969 S1b/S2: the one topic-context source, created before serverCtx so broadcastTaxonomyUpdate can be bound to it.
// t/2159 F1: the site's topic registry. The SITE_TOPICS setting is read HERE, once, and nowhere else; absent, the list is derived from today's
// settings as one topic (production, staging, the desktop app and local runs need no setting).
const topicRegistry = createTopicRegistry({
  settingText: process.env.SITE_TOPICS,
  requiredText: process.env.SITE_TOPICS_REQUIRED,
  derived: () => ({
    dataRoot: getDataRoot(), stateRoot: getStateRoot(),
    repo: process.env.GITHUB_REPO, branch: process.env.GITHUB_BRANCH, installationId: process.env.GITHUB_APP_INSTALLATION_ID,
  }),
  builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
  warn: (message) => log.server.warn({ component: 'topic' }, message),
});
setDefaultTopicCampPrefixes(BUILTIN_AI_MANIFEST.camps.map((c) => c.prefix)); setLoginHeroAiTopicId(BUILTIN_AI_MANIFEST.topic.id); /* t/2761 */ // t/1969 S5 (i): the default topic's camps for fileIO's synthetic reads, handed over here at the edge

// t/2170 slice 2 A (t/2173): one storage backend per NON-default topic, built lazily from the site list (a repo topic: its own GitHub backend and credentials; a topic with no repo: a filesystem
// backend at its dataRoot). The default topic does not use it: fileIO's process-wide backend stays its backend, byte for byte.
const topicBackends = createTopicBackendRegistry({ topics: topicRegistry, cacheRoot: path.join(CACHE_DIR, 'topics'), recorder: serverRecorder });
// t/2172 PR3: one blob store per NON-default topic and blob kind (Azure containers by class, or disk under the topic's state root when no account is configured); the environment picks the container names.
const topicBlobBackends = createTopicBlobBackends({ topics: topicRegistry, env: topicBlobEnvironment(process.env), accountUrl: process.env.AZURE_STORAGE_ACCOUNT_URL });
configureCommunityTopicStores({ defaultTopicId: topicRegistry.defaultId, blobs: topicBlobBackends }); // t/2176 PR 1 (Community): the per-topic community stores read the default id and the per-topic blob stores from here

const bootEmbeddings = createBootEmbeddingsReadiness({ absentIsReady: topicRegistry.forTopic(topicRegistry.defaultId).derived === 'optional' }); // t/2163 D2c part 2 + t/2357: stays 'unset' for a derived list; only an entry marked optional makes an absent file ready
let markEmbeddingsPrewarmSettled: () => void = () => undefined; // the probe waits for the process-wide prewarm so the two parses of a large file never overlap
const embeddingsPrewarmSettled = new Promise<void>((resolve) => { markEmbeddingsPrewarmSettled = resolve; });

const topicResolver = createTopicContextResolver({
  registry: topicRegistry,
  builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
  getDataRoot,
  // t/2700: the default topic reads through the process-wide backend as before; any other topic reads its manifest through ITS OWN backend (a topic with no repo: the filesystem at its dataRoot; a repo topic: its repo), the same one its validator and readers use.
  readFile: createTopicManifestReadFile({ defaultTopicId: topicRegistry.defaultId, processBackend: () => fileIO.getBackend(), topicBackend: (id) => topicBackends.get(id) }),
  fallback: BUILTIN_AI_MANIFEST, onDefaultContext: setDefaultTopicLayout, // supplied HERE, at the edge, so topicContextResolver.ts imports nothing of the AI pack; t/2875 the default topic's layout follows its manifest
  mainRef: BASE_BRANCH_REF,
  warn: logTopicWarning,
  requestTopicId: getRequestTopicId,
});

// t/2748: the canary ids of the default topic, from its own taxonomy, for /readyz of a derived list (no constant of the AI topic in code); the boot probe of an explicit list uses the same ids.
const embeddingsCanaryIds = createCanaryIdsMemo(() => topicCanaryIds(topicResolver, (p) => fileIO.getBackend().readFile(p, { optional: true }), (m) => log.server.warn({ component: 'topic' }, m)));

// t/2429: the site-state stores (the admin allowlist is the first) are wired ONCE here, before the first request; a configured blob store whose phase list does not name a wired store refuses to start.
const siteState = wireSiteState(process.env);

// t/2163 D2: per-topic readiness. The default topic is today's data-root singleton; a non-default topic is built lazily and never fatal.
// t/2421: a non-default topic is validated by ServerStorage's `validateTopicDataRoot` (t/2300) with a context built from THAT topic's own loaded manifest (its camp files and
// situations file always, the derived files only when its site entry says `derived: required`), never the AI pack's file names. The manifest comes from the resolver's loader
// rooted at the topic's own dataRoot; a manifest that cannot be loaded fails readiness with the resolver's refusal, so the topic answers 503 (never the built-in manifest).
const topicReadiness = createTopicReadiness({
  topics: topicRegistry.list.topics,
  defaultId: topicRegistry.defaultId,
  readDefault: () => getDataRootReadyState(),
  validate: async (topic) => validateTopicDataRoot(topic, buildTopicReadinessContext(await topicResolver.forTopic(topic.id), topic.derived)),
});
// t/2437: the per-topic readiness reporter (topic_state every 60 s, topic_unready and topic_recovered edges) for DeployAzure's topic-availability alert (t/2419). It reports non-default topics only and never feeds /readyz or the warm-gate; with one topic it writes nothing.
configureVectorSource({ allowShareFallback: topicRegistry.derived, taxonomyDir: async () => (await topicResolver.current()).taxonomyDir }); /* t/2941: the default topic's vectors come from its taxonomy's store */ if (topicRegistry.list.topics.length > 1) createTopicReadinessReporter({ registry: topicReadiness, log: { warn: (f, m) => log.server.warn(f, m), info: (f, m) => log.server.info(f, m) } }).start();


const serverCtx: ServerCtx = {
  siteState, // the admin status view reports each store's phase and counters (t/2432)
  getGithubBackend: () => githubBackend,
  getSessionManager: () => sessionManager,
  broadcastTaxonomyUpdate: (backend, pending, user) => broadcastTaxonomyUpdate(backend, pending, user, { topic: topicResolver, broadcastEvent }),
  serverRecorder,
  ensureSessionBranch,
  appendServerLogs,
  invalidateConflictsCache,
  serverVersion: SERVER_VERSION,
  serverStartTime: SERVER_START_TIME,
  topicReadiness,
  bootEmbeddings,
  nonDefaultRequestTopicId,
  embeddingsCanaryIds,
  topicBackends,
  topicBlobBackends,
  topicAllowsAnonymousReading: (id) => topicRegistry.forTopic(id).anonymousReading,
  topicTools: (id) => topicRegistry.forTopic(id).tools,
  broadcastEvent,
  emitToUser,
  topic: topicResolver,
  leadImage: createHostedLeadImageTrigger(), // t/2279
  defaultTopicId: topicRegistry.defaultId, builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
};

// Client IP for rate limiting (M7): the rightmost X-Forwarded-For entry when the
// peer is our proxy, else the socket address (t/4410). Lives in httpKit.ts (t/1347).

// ── Route registration (t/2749: consolidated into routes/registerAll.ts) ──
// Order is preserved verbatim — see registerAll.ts for the per-cluster comments.
registerAllRoutes(router, serverCtx);

// ── Static file serving ──

const STATIC_DIR = path.resolve(__dirname, '../renderer');

// ── Request router ──

function matchRoute(method: string, pathname: string): { handler: Handler; routePath: string } | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    const routeParts = route.path.split('/');
    const urlParts = pathname.split('/');
    if (routeParts.length !== urlParts.length) continue;
    let match = true;
    for (let i = 0; i < routeParts.length; i++) {
      if (routeParts[i].startsWith(':')) continue;
      if (routeParts[i] !== urlParts[i]) { match = false; break; }
    }
    if (match) return { handler: route.handler, routePath: route.path };
  }
  return null;
}

// t/274: routes that read their own capped stream. readBody would buffer the whole upload first, so these skip it.
// t/184: the anonymous community draft create reads its own 512 KB-capped stream, after a per-IP rate limit (routes/communityDraft.ts).
const STREAMED_BODY_ROUTES = new Set<string>(['/api/documents/extract', '/api/community/submit/draft']);

// ── HTTP server ──

// t/2532 (M12): CORS/WS allowlist is ALWAYS a concrete array — dev defaults to the
// Vite origins (never `*`), prod uses ALLOWED_ORIGINS ([] + warn if unset).
const ALLOWED_ORIGINS = resolveAllowedOrigins(process.env);
if (process.env.NODE_ENV === 'production' && !process.env.ALLOWED_ORIGINS) {
  log.security.warn('ALLOWED_ORIGINS not set in production — CORS will reject cross-origin requests');
}

function getCorsOrigin(req: http.IncomingMessage): string {
  return corsOriginFor((req.headers.origin || '') as string, ALLOWED_ORIGINS);
}

// parseCookies now lives in ./httpCookies.ts (t/2019) — shared with loginPage.ts and
// prototype-pollution-safe.

// ── Auth: file-based user allowlist ──
// Reads authorized-users.json from the data volume (or repo root as fallback).
// Azure Easy Auth sets X-MS-CLIENT-PRINCIPAL-NAME and X-MS-CLIENT-PRINCIPAL-IDP
// after successful login. We match against emails, GitHub username, or display name.

// t/625: the allowlist loader and its types live in authorizedUsers.ts (testable without starting the server).

let authorizedUsersCache: AuthorizedUsersFile | null | undefined;
let authorizedUsersCacheTime = 0;
const AUTH_CACHE_TTL = 30_000; // Re-read file every 30s

function getAuthorizedUsers(): AuthorizedUsersFile | null {
  const now = Date.now();
  if (authorizedUsersCache === undefined || now - authorizedUsersCacheTime > AUTH_CACHE_TTL) {
    authorizedUsersCache = currentAllowlist(); // t/625: hosted required-auth with no file → an empty list (deny all). t/2431: the blob copy from phase 3
    authorizedUsersCacheTime = now;
  }
  return authorizedUsersCache;
}

function isUserAuthorized(principalName: string, idp: string): boolean {
  const auth = getAuthorizedUsers();
  if (!auth) return true; // No file = allow all

  // Opt-in: accept any signed-in user, bypass the allowlist. Sign-in is still
  // required because getAuthorizedUsers() returns non-null, so the gate at the
  // top of the request handler still redirects unauthenticated requests.
  if (process.env.AUTH_ALLOW_ALL_SIGNED_IN === '1') return true;

  const name = principalName.toLowerCase();
  for (const user of auth.users) {
    // Match GitHub username
    if (idp === 'github' && user.github && user.github.toLowerCase() === name) return true;
    // Match email (Google, Microsoft, or any provider)
    if (user.emails?.some(e => e.toLowerCase() === name)) return true;
    // Match display name as last resort
    if (user.name.toLowerCase() === name) return true;
  }
  return false;
}

/** t/616: the allowlist lookups the extracted auth gates (authGates.ts) need; they stay here, used below too. */
const AUTH_GATE_DEPS: AuthGateDeps = { getAuthorizedUsers, isUserAuthorized };


// S9: Only trust Easy Auth headers when running on Azure with auth enabled.
// Without this gate, clients can spoof X-MS-CLIENT-PRINCIPAL-NAME if the
// container is exposed directly (not behind Azure's front-end proxy).
const AZURE_AUTH_ENABLED = process.env.WEBSITE_AUTH_ENABLED === 'True'
  || process.env.WEBSITE_AUTH_ENABLED === 'true';

const server = http.createServer((req, res) => { void handleRequest(req, res); });
// t/2670: when each session last made a real request (see sessionActivity.ts): the sweep closes an idle session's /ws/events sockets, and its next upgrade is refused.
const sessionActivity = createSessionActivity();
setInterval(() => { sessionActivity.sweep(); }, SESSION_SWEEP_MS).unref();

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  // Correlation ID: use incoming header or generate a new one
  const requestId = (req.headers['x-request-id'] as string) || generateRequestId();
  res.setHeader('X-Request-Id', requestId);

  const requestStart = Date.now();
  // t/2160 F2: the ONE place a /t/<id>/ prefix is read. req.url becomes the stripped path, so everything downstream sees one path.
  const prefix = parseTopicPrefix(req.url ?? '/', topicRegistry);
  if (prefix.kind !== 'refused') req.url = prefix.url;
  req.url = repairUrlIdPath(req.url ?? '/'); // t/2835: a URL id the edge split into several path segments (or sent as ?id=) is put back into one segment before routing and auth
  const urlPath = req.url?.split('?')[0] || '';

  return runWithRequestContext(
    {
      requestId, method: req.method, path: urlPath, clientBuild: sanitizeClientBuild(req.headers['x-client-build']) ?? undefined,
      ...(prefix.kind === 'refused' ? {} : { topicId: topicIdForRequest(prefix, topicRegistry.defaultId) }),
    },
    () => handleRequestInner(req, res, requestId, requestStart, prefix.kind === 'refused' ? prefix.shown : undefined),
  );
}

/** t/2590 (D-211 b): may a SIGNED-IN caller read this topic (an admin, or named in the topic's `readers`; a topic open to anonymous readers and the default topic are open)? The three gates use it; the composition lives in topicCallerGate.ts so the probeability test runs the same one. */
const callerMayReadTopic = createCallerMayReadTopic({ registry: topicRegistry, isAdminStableId: community.isAdminStableId, singleOperator: () => process.env.AUTH_DISABLED === '1' });

/** t/2383: the id of the request's topic when it is NOT the default topic (the validated, listed id from the prefix step), else undefined. */
function nonDefaultRequestTopicId(): string | undefined {
  const id = getRequestTopicId();
  return id === topicRegistry.defaultId ? undefined : id;
}

async function handleRequestInner(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  requestId: string,
  requestStart: number,
  refusedTopic?: string,
) {
  logRequestCompletionOnFinish(req, res, requestId, requestStart);
  applyResponseSecurityHeaders(req, res);

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  // t/2160 F2: a malformed or unknown topic id is a 404 with a fixed body, never the default topic. The id goes to the log only, escaped and cut.
  if (refusedTopic !== undefined) {
    log.server.warn({ component: 'topic-prefix', topic: refusedTopic }, 'Refused a request for an unknown or malformed topic id');
    refuseUnknownTopic(req, res, STATIC_DIR);
    return;
  }

  // Prod incident 2026-10-21: Easy Auth omits -name for GitHub; fill it from the claims
  // before any reader (here, routes/session.ts) keys "signed in" on it.
  normalizePrincipalNameHeader(req, AZURE_AUTH_ENABLED);
  const identity = resolvePrincipalIdentity(req, res);
  if (!identity) return;
  const { principalName, idp } = identity;

  // t/2170 B0 (Platform Architect t/2170#31): a GATED topic (its entry does not say `anonymousReading`) is invisible to a caller with no principal, decided HERE, where the
  // unknown-topic refusal is decided: BEFORE the anonymous-session mint and the auth gate, so a gated id cannot be told from an absent one by what the mint or the gate answers. The
  // answer is the same writer as the unknown-topic refusal above (same status, headers, body).
  if (topicGatedForCaller({ topicId: getRequestTopicId(), defaultTopicId: topicRegistry.defaultId, hasPrincipal: (principalName !== '' || process.env.AUTH_DISABLED === '1') && callerMayReadTopic(getRequestTopicId(), getRequestStableId(req)) /* t/2590: a signed-in caller who may not read counts as anonymous; single-operator local mode: no principal needed, nothing is hidden (Security t/2170#32 point 4) */, allowsAnonymousReading: topicRegistry.has(getRequestTopicId()) && topicRegistry.forTopic(getRequestTopicId()).anonymousReading })) {
    refuseUnknownTopic(req, res, STATIC_DIR);
    return;
  }

  // Auth gate — only enforced when authorized-users.json exists
  // t/2019 (js/user-controlled-bypass): derive the gate path from the SAME normalized
  // pathname the router matches on (normalizedRequestPath) — not raw
  // req.url.split('?') — so an encoded-traversal path can't read as a public prefix
  // here (e.g. /api/public/%2e%2e/admin) while resolving elsewhere at the router.
  const urlPath = normalizedRequestPath(req);
  // ACCEPTED RISK — CodeQL js/user-controlled-bypass on the urlPath-guarded auth
  // branches below AND on the top-level gate `if (!isPublicPath && !authDisabled)`
  // (alerts #4068/#5345/#4847/#4851/#5483, dismissed won't-fix; t/2019,
  // t/2001#5, TL-approved p/87#164/#168/#172): path-based auth inherently branches on a
  // user-controlled request path, so the query fires by design and cannot be removed
  // without removing path-based auth. The exploitable parser-differential IS closed —
  // this gate and the router both decide on ONE canonical normalized path
  // (normalizedRequestPath), and the allowlist (computeIsPublicPath) evaluated on that
  // normalized path is the control. See t/2019#5/#10 for the full rationale.
  // /api/models is public: lets the pre-auth renderer populate the model
  // catalog from ai-models.json. Contains no secrets — just labels + ids.
  // /api/sync/webhook/github is public: GitHub POSTs unauthenticated; the
  // handler does its own HMAC verification against GITHUB_WEBHOOK_SECRET.
  // t/1910: the auth-exempt allowlist (15 exact + 7 prefix terms) moved verbatim to
  // publicPaths.ts so it's testable in isolation; the exact-vs-prefix match-kind split
  // is load-bearing and Server-Auth-reviewed (p/135#8) — do not add paths here.
  const isPublicPath = computeIsPublicPath(urlPath);
  // t/2532 (M12): drive-by defense — reject cross-origin mutating requests before auth (same-origin/no-Origin/public paths pass; networkSecurity.ts).
  if (enforceCrossOriginMutationGuard(req, res, isPublicPath, ALLOWED_ORIGINS)) return;
  // AUTH_DISABLED='1' (default) = anonymous access, no login page.
  // AUTH_OPTIONAL='1' = show login page with anonymous option; sign-in
  //   unlocks platform-tier keys, anonymous users get lower limits + BYOK.
  // Neither = required auth (must sign in + be in authorized-users.json).
  const authDisabled = process.env.AUTH_DISABLED === '1';
  const authOptional = process.env.AUTH_OPTIONAL === '1';

  const returnTopicId = nonDefaultRequestTopicId(); // t/2383: the topic a sign-in or an anonymous visit started under, rebuilt into the return target; undefined for the default topic
  if (handleAnonAuthEndpoints(req, res, urlPath, authOptional, returnTopicId)) return;

  clearAnonCookiesOnSignin(req, res, principalName);

  const authGateCtx: AuthGateCtx = { urlPath, isPublicPath, authDisabled, authOptional, principalName, idp, ...(returnTopicId ? { topicId: returnTopicId } : {}) };
  if (enforceAuthGate(req, res, authGateCtx, AUTH_GATE_DEPS)) return;
  if (enforceAnonRouteGuard(req, res, authGateCtx)) return;

  // Run the remainder of request handling inside a user context so that
  // getCurrentUserId() inside getApiKey()/storeApiKey() sees the caller.
  // Unauthenticated paths (local dev, kill-switch, public endpoints) fall
  // back to '_local' — which keyStore ignores in local-file mode.
  // t/500 (TL p/16#417): a hosted anonymous /api/ request with no verified session never reaches a per-visitor store.
  if (refuseUnkeyedHostedAnonymous(req, res, { urlPath, isPublicPath, principalName, authOptional })) return;
  const userCtx = await resolveRequestUserContext(req, res, principalName, idp);
  if (!userCtx) return;
  sessionActivity.recordRequest(userCtx.storageUserId, normalizedRequestPath(req)); // t/2670: a real request keeps the session (and its socket) live; polls and sockets do not count
  await runWithUser(userCtx, async () => {

    // t/2019: same canonical parse as the auth gate above (normalizedRequestPath) —
    // gate and router decide on the identical normalized path by construction, not two
    // parses that happen to agree. Named reqPath to not shadow the gate's urlPath.
    const reqPath = normalizedRequestPath(req);
    const route = matchRoute(req.method!, reqPath);

    if (enforceWriteRateLimit(req, res, route, reqPath)) return;
    if (enforceReadOnlyGuard(req, res, !!route, reqPath, principalName, idp)) return;

    // t/2163 D2 (TL, t/2163: after the auth gate and the rate limiter, before the router and static serving): a request for a non-default topic
    // that is not ready gets a fixed 503, never the default topic's data; the failure text stays in the log and the admin view.
    if (!(await topicIsReadyForRequest(topicReadiness, getRequestTopicId(), topicRegistry.defaultId))) {
      refuseUnavailableTopic(req, res, STATIC_DIR);
      return;
    }

    // t/2170 B0: the ONE gate for a non-default topic's request, after the readiness gate: a gated topic is invisible to an anonymous caller (the unknown-topic 404), and a route that
    // still reads the process-wide data (`default-only`, or one with no class: fail closed) is not available under another topic's address. The default topic passes untouched.
    const topicVerdict = topicRouteGate({
      topicId: getRequestTopicId(), defaultTopicId: topicRegistry.defaultId, routeClass: route ? classifyRoute(req.method!, route.routePath) : null,
      anonymous: (isAnonymousUser() && process.env.AUTH_DISABLED !== '1') || !callerMayReadTopic(getRequestTopicId(), getRequestStableId(req)), allowsAnonymousReading: topicRegistry.has(getRequestTopicId()) && topicRegistry.forTopic(getRequestTopicId()).anonymousReading,
    });
    if (topicVerdict !== 'pass') {
      // `unknown-topic` is EXACTLY what the prefix step answers for an unknown id (same status, headers and body), so a gated topic cannot be told from an absent one. `not-available` is a 403
      // with a code and no-store (Platform Architect p/475#61): a 404 would read as 'no such thing' in the web client and show an empty taxonomy without saying why.
      if (topicVerdict === 'unknown-topic') { refuseUnknownTopic(req, res, STATIC_DIR); return; }
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(NOT_AVAILABLE_BODY));
      return;
    }

    if (route) {
      await dispatchMatchedRoute(req, res, route, reqPath);
      return;
    }

    // Static file serving (SPA) — t/3084: HEAD must also hit serveStatic, not the catch-all 404
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (serveStatic(req, res, STATIC_DIR)) return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });
}

// Request-pipeline helpers (t/1910: handleRequestInner complexity decomposition).
// Each block below was MOVED VERBATIM out of handleRequestInner — same order, same
// early-returns, same match-kinds. Helpers that can end the response return `true`
// (caller must `return`); `false` means "fall through". Server-Auth reviewed the
// auth-gate extraction (p/135#8-9): exact `===` matches stay exact, `.startsWith`
// prefixes stay prefixes — never promote one to the other.

/** t/1715: register the request in the in-flight table (the heap WARN names the oldest) and, when a request ran past SLOW_REQUEST_MS, log its heap delta as it ends. */
function trackInflight(req: http.IncomingMessage, res: http.ServerResponse, requestId: string): void {
  const urlPath = req.url?.split('?')[0] || '';
  if (urlPath.startsWith('/assets/') || urlPath === '/health' || urlPath === '/healthz') return;
  const method = req.method ?? '';
  trackRequest(requestId, method, urlPath, process.memoryUsage().heapUsed);
  const done = (): void => {
    const entry = endRequest(requestId);
    const slow = entry ? slowRequestHeap(Date.now() - entry.startedAt, entry.heapAtStartMb, process.memoryUsage().heapUsed) : null;
    if (entry && slow) log.server.warn({ component: 'heap', requestId, method, path: urlPath, duration_ms: Date.now() - entry.startedAt, heap_start_mb: slow.heapAtStartMb, heap_end_mb: slow.heapAtEndMb, heap_delta_mb: slow.deltaMb }, 'slow request heap delta');
  };
  res.once('finish', done);
  res.once('close', done);
}

/** Request-completion logging: registers the res.on('finish') handler (t/1022 anomaly warn). */
function logRequestCompletionOnFinish(req: http.IncomingMessage, res: http.ServerResponse, requestId: string, requestStart: number): void {
  trackInflight(req, res, requestId);
  const clientBuild = getRequestContext()?.clientBuild; // read here, inside the request's async context: the 'finish' callback may not run in it
  // Log request completion when response finishes
  res.on('finish', () => {
    const duration = Date.now() - requestStart;
    const urlPath = req.url?.split('?')[0] || '';
    // Skip noisy static asset and health check logging
    const isQuiet = urlPath.startsWith('/assets/') || urlPath === '/health' || urlPath === '/healthz';
    if (!isQuiet) {
      log.server.info({
        requestId,
        method: req.method,
        path: urlPath,
        status: res.statusCode,
        duration_ms: duration,
        heap_used_mb: Math.round(process.memoryUsage().heapUsed / 1048576), // t/1715: a heap series per request, so the next growth can be placed on a route
        ...requestClientFields(req.headers, clientBuild), // t/1984: client build, referrer host, salted UA hash and class (never the raw UA, referrer or IP)
      }, 'Request completed');
      // t/1022: a 404 on /api/*/assets/*.js means index.html was served for an API
      // path (service-worker navigateFallback or SPA catch-all) — this should never
      // happen under normal operation, so surface it as a warning instead of burying
      // it as a routine info-level 404.
      if (res.statusCode === 404 && /^\/api\/.*\/assets\//.test(urlPath)) {
        log.server.warn({
          requestId,
          path: urlPath,
        }, 'Anomalous 404: SPA index.html likely served for an API path (service-worker interception or SPA fallback misconfiguration)');
      }
      serverRecorder.record({
        type: 'lifecycle',
        component: serverRecorder.intern('component', 'server') as string | number,
        level: duration > 5000 ? 'warn' : 'info',
        message: `${req.method} ${urlPath} ${res.statusCode} ${duration}ms`,
        duration_ms: duration,
        data: { method: req.method, path: urlPath, status: res.statusCode, requestId },
      });
    }
  });
}

/** S10/L8/L9/L11: security + CORS headers applied to every response. */
function applyResponseSecurityHeaders(req: http.IncomingMessage, res: http.ServerResponse): void {
  // S10: Security headers on all responses
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // L8: deny powerful features the app never uses.
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production' || process.env.ALLOWED_ORIGINS) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // L9: style-src keeps 'unsafe-inline' — accepted risk. React applies inline
    // style attributes (style={{…}}) which CSP blocks without it; removing it
    // breaks the UI. script-src has NO unsafe-inline, so the XSS surface is small.
    // t/856: scope WebSocket origins instead of a bare `wss:` (which allowed any
    // host). Same-origin ws/wss is covered by 'self'; additionally allow each
    // configured ALLOWED_ORIGINS host over wss.
    const wssOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean)
      .map(o => o.replace(/^https?:/i, 'wss:'));
    const connectSrc = ["connect-src 'self'", ...wssOrigins].join(' ');
    // script-src adds the sha256 of the login page's static SW-heal script (t/1128)
    // so it runs without re-opening 'unsafe-inline'. The hash is derived from the
    // script constant, so it stays in sync automatically.
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' ${SW_HEAL_SCRIPT_CSP_HASH}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; ${connectSrc}; font-src 'self'; worker-src 'self'`);
  }

  // CORS headers — locked to ALLOWED_ORIGINS in production, permissive in dev.
  // (L11: X-Admin-Key dropped — the static admin-key auth path was removed;
  //  admin access is OAuth + ADMIN_USERS only, so there's no key to brute-force.)
  res.setHeader('Access-Control-Allow-Origin', getCorsOrigin(req));
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Filename');
  // t/1132: let the renderer read the token-budget milestone headers cross-origin
  // (same-origin reads them anyway; this covers proxied/cross-origin topologies).
  res.setHeader('Access-Control-Expose-Headers', 'X-Token-Budget-Warning, X-Token-Budget-Resets');
  if (ALLOWED_ORIGINS) res.setHeader('Vary', 'Origin');
}

/** Resolve the caller principal from Easy Auth headers + dev/staging X-Test-Persona
 *  override (t/1125). Returns null when it already sent a 401 — the caller must return. */
function resolvePrincipalIdentity(req: http.IncomingMessage, res: http.ServerResponse): { principalName: string; idp: string } | null {
  // S9: Only read Easy Auth headers when Azure auth is confirmed via env var.
  let principalName = AZURE_AUTH_ENABLED
    ? (req.headers['x-ms-client-principal-name'] as string) || ''
    : '';
  let idp = AZURE_AUTH_ENABLED
    ? (req.headers['x-ms-client-principal-idp'] as string) || ''
    : '';

  // t/1125: dev/staging-only X-Test-Persona override (production-inert — requires
  // ENABLE_TEST_PERSONA_HEADER=1 + a matching X-Test-Persona-Secret). Lets the
  // persona regression matrix exercise authenticated/admin rows from the CLI.
  const personaOverride = resolveTestPersonaOverride(req.headers, community.getAdminUsers());
  if (personaOverride && 'error' in personaOverride) {
    res.writeHead(401, { 'Content-Type': 'application/json', 'X-Auth-Reason': personaOverride.error });
    res.end(JSON.stringify({ error: 'Invalid test persona', reason: personaOverride.error }));
    return null;
  }
  if (personaOverride) {
    principalName = personaOverride.principalName;
    idp = personaOverride.idp;
    log.server.info(
      { persona: personaOverride.persona, principalName: principalName || null, idp: idp || null },
      'Test-persona override applied (dev/staging Easy Auth short-circuit)',
    );
  }
  return { principalName, idp };
}

/** The two anonymous-session establishment endpoints (t/1483). Returns true when handled
 *  (cookies set + responded). Must run before the auth gate — the caller has no session yet. */
// t/666 (SO p/252#59): handleAnonAuthEndpoints moved to anonAuthEndpoints.ts, which also catches a signing failure.

/** Clear anonymous cookies when a user signs in via EasyAuth. */
function clearAnonCookiesOnSignin(req: http.IncomingMessage, res: http.ServerResponse, principalName: string): void {
  // Clear anonymous cookies when user signs in via EasyAuth
  if (principalName && parseCookies(req).get('auth_anonymous') === '1') {
    res.setHeader('Set-Cookie', anonCookieClearHeaders()); // t/959: carries Secure on a hosted server
  }
}


/** Resolve the per-request user context (session branch, storage id, anon session).
 *  Returns null when it already sent a 403 (cross-provider binding mismatch) — caller returns. */
async function resolveRequestUserContext(req: http.IncomingMessage, res: http.ServerResponse, principalName: string, idp: string): Promise<UserContext | null> {
  // Resolve session branch for the ALS context (if any).
  // Reads start with the active branch (or undefined → 'main').
  // Writes call ensureSessionBranch() which updates the ALS mid-request.
  const sessionBranch = await requestSessionBranch(getRequestTopicId(), topicRegistry.defaultId, async () => // t/3092: the manager is the default topic's
    (githubBackend && sessionManager) ? sessionManager.resolveBranch(principalName || '_local') : undefined);
  const isAnon = !principalName;
  const effectivePrincipal = principalName || '_local';
  const effectiveIdp = idp || '_local';
  // t/467 (PI option a): an anonymous visitor's storage key comes from their own anon_session_id cookie,
  // not the shared '_local' store that the signed-in local user also uses.
  // t/664, t/666 (Security p/93#106, #110): the storage id comes from the RAW signed cookie (anonymousStorageUserId verifies
  // it); the context keeps only the VERIFIED uuid. anonRequestIdentity.ts holds the rule and its HTTP-level test.
  const anon = isAnon ? anonRequestIdentity(req) : undefined;
  const anonymousSessionId = anon?.anonymousSessionId;
  const storageUserId = anon ? anon.storageUserId : deriveStorageUserId(effectivePrincipal, effectiveIdp);

  // Cross-provider collision guard: verify the idp matches the one that first
  // claimed this storageUserId. Prevents a different provider from accessing
  // another user's data by presenting the same normalized email.
  if (!isAnon) {
    // t/4540: an admin-held IDENTITY_MAP entry for THIS request's own (idp, stable id) overrides a binding mismatch — read from the WeakMap (principalName.ts), never a header, so there's no forgery surface.
    const binding = checkProviderBinding(storageUserId, effectiveIdp, getIdentityMapKey(req));
    if (!binding.ok) {
      json(res, {
        error: 'provider_mismatch',
        message: `This account is bound to a different identity provider (${binding.boundTo}). Sign in with your original provider.`,
      }, 403);
      return null;
    }
  }

  // t/803: surface the sanitized storage id (e.g. "jpsnover") in the request log
  // context — never the raw email/principal (PII).
  const reqCtx = getRequestContext();
  if (reqCtx) reqCtx.userId = storageUserId;
  return { principalName: effectivePrincipal, idp: effectiveIdp, branchName: sessionBranch, storageUserId, isAnonymous: isAnon, anonymousSessionId, stableId: isAnon ? undefined : getRequestStableId(req) };
}

/** M7 / t/1026: the generic API write limiter (100/min). Routes with their own limiter are exempt, signed-in callers are counted per principal and anonymous callers per IP; see writeRateLimit.ts. Returns true when 429-limited. */
function enforceWriteRateLimit(req: http.IncomingMessage, res: http.ServerResponse, route: ReturnType<typeof matchRoute>, reqPath: string): boolean {
  return enforceWriteLimit(req, res, route, reqPath, json);
}

/** Dispatch a matched route: param validation, body read, handler, error mapping. */
async function dispatchMatchedRoute(req: http.IncomingMessage, res: http.ServerResponse, route: NonNullable<ReturnType<typeof matchRoute>>, reqPath: string): Promise<void> {
  (res as any).__routePath = route.routePath;
  logSensitiveRoute(res, req.method, route.routePath); // t/589: the caller class on admin, flight-recorder, analytics and calibration routes
  // t/810: validate user-provided path params at the routing layer (primary
  // gate) before the handler runs. Handlers keep assertSafe* as defense-in-depth.
  const badParam = invalidRouteParam(route.routePath, reqPath);
  if (badParam) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'server', level: 'warn',
      message: `Blocked invalid path parameter '${badParam}': ${req.method} ${route.routePath}`, // t/2835: the pattern, never the path: it can hold a source URL
    });
    json(res, { error: `Invalid path parameter: ${badParam}`, requestId: getRequestId() }, 400);
    return;
  }
  try {
    const body = STREAMED_BODY_ROUTES.has(route.routePath) ? null
      : ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method!) ? await readBody(req) : {};
    await route.handler(req, res, body);
  } catch (err) {
    // t/926: a body that stopped arriving because the client went away is a warn with the numbers, not an error; the socket is gone.
    if (isClientAborted(err)) { logClientAborted(err, req.method, route.routePath, res.headersSent); return; }
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: route.routePath,
      level: 'error',
      message: `Unhandled error in ${route.routePath}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    log.server.error({ err, method: req.method, path: reqPath, route: route.routePath }, 'Error handling request');
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    // M4: full detail is recorded/logged above; clients get a generic message
    // for server errors in production (the error string can carry file paths).
    const clientError = (status >= 500 && process.env.NODE_ENV === 'production') ? 'Internal server error' : String(err);
    const payload: Record<string, unknown> = { error: clientError };
    if ((err as { quotaInfo?: unknown }).quotaInfo) payload.quotaInfo = (err as { quotaInfo: unknown }).quotaInfo;
    json(res, payload, status);
  }
}

// ── WebSocket: Terminal ──

// M8: cap WebSocket frames at 1 MB (chat/debate messages are far smaller); the
// ws default is 100 MB, an easy memory-exhaustion vector.
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
// t/2164 K5, t/2177 S3-2: the events sockets are kept per topic (eventHub.ts); an event goes to the sockets of ITS topic and every message carries `topic`.
// The ctx functions below are bound to the REQUEST's topic here, in the dispatch, which is the one place allowed to read it (ADR-0004); a handler never names a topic.
const eventHub = createEventHub<WebSocket>();

/** An event that cannot say which topic it is for is dropped with one WARN (never sent to every topic by accident, never thrown into the request it came from). */
function sendEvent(send: (topicId: string) => void, type: string): void {
  try { send(getRequestTopicId()); } catch (err) {
    log.server.warn({ component: 'events', type, code: (err as { code?: unknown } | null)?.code }, 'Event dropped: no topic for the request that raised it');
  }
}

function broadcastEvent(type: string, data: unknown) {
  sendEvent((topicId) => eventHub.broadcast(topicId, type, data), type);
}

// t/2443: NOTE: revisit registration rule if anonymous generation ever enabled (anon = read-only now).
function getWebSocketUserId(req: http.IncomingMessage): string | null {
  if (process.env.AUTH_DISABLED === '1') return '_local';
  return (AZURE_AUTH_ENABLED ? (req.headers['x-ms-client-principal-name'] as string) || '' : '') || null;
}
function emitToUser(userId: string, type: string, data: unknown): void {
  sendEvent((topicId) => eventHub.emitToUser(topicId, userId, type, data), type);
}

// broadcastTaxonomyUpdate (Phase 5F, t/652) lives in ./taxonomyBroadcast.ts since t/1969 S2; it is bound to the topic resolver and broadcastEvent in serverCtx below.

function isWebSocketAuthorized(req: http.IncomingMessage): boolean {
  // S-WS-AUTH: principalName sourced via getWebSocketUserId (single header-read path
  // shared with the /ws/events registration handler — t/2443 condition 3). The decision itself is wsAuth.ts (t/1650).
  return webSocketAuthVerdict(req, {
    env: process.env,
    principalName: getWebSocketUserId(req),
    idp: AZURE_AUTH_ENABLED ? (req.headers['x-ms-client-principal-idp'] as string) || '' : '',
    hasAllowlist: !!getAuthorizedUsers(),
    isUserAuthorized,
  }) === 'allowed';
}

// L6 (t/720): the terminal WS spawns a server-side shell, so restrict it to
// admins. AUTH_DISABLED is single-operator local/dev mode (L1 forbids it in
// production), so the local operator keeps terminal access; every authenticated
// deployment requires an admin user. Runs outside the per-request ALS context,
// so the stableId is derived from the principal headers directly (t/4328: admin
// matches the idp-qualified stableId only, never a bare storage id).
function isTerminalWebSocketAllowed(req: http.IncomingMessage): boolean {
  const principalName = AZURE_AUTH_ENABLED
    ? (req.headers['x-ms-client-principal-name'] as string) || ''
    : '';
  return isTerminalAccessAllowed({
    authDisabled: process.env.AUTH_DISABLED === '1',
    principalName,
    isAdmin: !!principalName && community.isAdminStableId(getRequestStableId(req)),
  });
}

// t/2670: when each session last made a real request; an idle session's /ws/events socket is closed by the sweep and its next upgrade is refused (see sessionActivity.ts).
const IDLE_REFUSAL_BODY = JSON.stringify({ error: 'session_idle', message: 'This session has been idle. Use the page to reconnect.' });
/** The session of an upgrade, as the HTTP path names it (the storage user id): a signed-in principal's, or an anonymous visitor's verified cookie. Null in single-operator local mode, which never idles. */
function webSocketSessionKey(req: http.IncomingMessage): string | null {
  if (process.env.AUTH_DISABLED === '1') return null;
  const principal = getWebSocketUserId(req);
  if (principal) return deriveStorageUserId(principal, AZURE_AUTH_ENABLED ? (req.headers['x-ms-client-principal-idp'] as string) || '' : '');
  return anonRequestIdentity(req).storageUserId;
}

/** t/2590: a WebSocket caller is a principal for the topic gate only if signed in AND allowed to read that topic (an admin, or listed in its `readers`). */
function webSocketCallerMayRead(req: http.IncomingMessage, topicId: string): boolean {
  return getWebSocketUserId(req) !== null && callerMayReadTopic(topicId, getRequestStableId(req));
}

server.on('upgrade', (req, socket, head) => {
  normalizePrincipalNameHeader(req, AZURE_AUTH_ENABLED); // GitHub -name fallback (see principalName.ts)
  // S-WS-ORIGIN + t/2532: block cross-origin WS upgrades (WS bypasses CORS); same-origin accepted, allowlist enforced in dev too.
  {
    const origin = (req.headers.origin || '') as string;
    if (!isWebSocketOriginAllowed(origin, req.headers.host, ALLOWED_ORIGINS)) {
      log.security.warn({ origin }, 'Blocked WebSocket upgrade from disallowed origin');
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
  }

  // t/2160 F2: strip a /t/<id>/ prefix the same way handleRequest does, before anything reads req.url; an unknown or malformed id is a 404.
  const wsPrefix = parseTopicPrefix(req.url ?? '/', topicRegistry);
  if (wsPrefix.kind === 'refused') {
    log.server.warn({ component: 'topic-prefix', topic: wsPrefix.shown }, 'Refused a WebSocket upgrade for an unknown or malformed topic id');
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  req.url = wsPrefix.url;

  // t/2170 B0 (t/2170#31, #32 point 3), t/2530: the upgrade has its own order (prefix step, then isWebSocketAuthorized's 401, then the route), so the gated-topic check runs HERE, by the
  // same function as the HTTP path, BEFORE the 401: a gated prefix answers an unauthenticated upgrade exactly as an unknown prefix does (404), and holds no event stream open for it.
  {
    const wsTopicId = topicIdForRequest(wsPrefix, topicRegistry.defaultId);
    if (topicGatedForCaller({ topicId: wsTopicId, defaultTopicId: topicRegistry.defaultId, hasPrincipal: webSocketCallerMayRead(req, wsTopicId), allowsAnonymousReading: topicRegistry.has(wsTopicId) && topicRegistry.forTopic(wsTopicId).anonymousReading })) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
  }

  if (!isWebSocketAuthorized(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  const url = new URL(req.url!, 'http://localhost');

  if (url.pathname === '/ws/terminal') {
    // t/2170 B0: the terminal is a default-only surface (a process-wide shell); under another topic's prefix it is refused before the upgrade, like an unknown topic's upgrade.
    if (topicIdForRequest(wsPrefix, topicRegistry.defaultId) !== topicRegistry.defaultId) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!isTerminalWebSocketAllowed(req)) {
      log.security.warn('Blocked non-admin terminal WebSocket upgrade');
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      handleTerminalConnection(ws);
    });
  } else if (url.pathname === '/ws/events') {
    const sessionKey = webSocketSessionKey(req);
    if (sessionKey !== null && sessionActivity.isIdle(sessionKey)) {
      // t/2670: a session with no real request for the idle window is refused, so an old-client tab runs out of reconnects. No client id or address is logged.
      socket.write(['HTTP/1.1 409 Conflict', 'Content-Type: application/json', 'Cache-Control: no-store', 'Connection: close', `Content-Length: ${Buffer.byteLength(IDLE_REFUSAL_BODY)}`, '', IDLE_REFUSAL_BODY].join('\r\n'));
      socket.destroy();
      log.server.info({ component: 'socket-liveness', event: 'ws_refused', reason: IDLE_CLOSE_REASON }, 'websocket upgrade refused: session idle');
      return;
    }
    if (sessionKey !== null) sessionActivity.noteUpgrade(sessionKey);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const remove = eventHub.add(ws, topicIdForRequest(wsPrefix, topicRegistry.defaultId), getWebSocketUserId(req)); // the topic the upgrade resolved to (t/2160 F2): the prefix's, or the default
      ws.on('close', remove); ws.on('error', remove);
      const idleWatch = sessionKey === null ? null : sessionActivity.track(sessionKey, ws);
      if (idleWatch) ws.on('close', idleWatch.untrack);
      watchSocketLiveness(ws, { closeReason: () => (idleWatch?.wasIdleClosed() ? IDLE_CLOSE_REASON : undefined) }); // t/2659: a client that vanished without a FIN is terminated within two ping intervals, so it cannot hold the replica up
    });
  } else {
    socket.destroy();
  }
});

// ── Terminal WebSocket handler ──

let terminalProcess: ChildProcess | null = null;

function handleTerminalConnection(ws: WebSocket) {
  if (terminalProcess) {
    ws.send(JSON.stringify({ type: 'error', data: 'Terminal already active' }));
    return;
  }

  const importCmd = `Import-Module '${path.join(SCRIPTS_DIR, 'AITriad', 'AITriad.psd1')}' -Force`;

  // S-ENV: Only pass safe environment variables to the terminal process.
  // Prevents leaking API keys, webhook secrets, and other sensitive env vars.
  const SAFE_ENV_KEYS = ['PATH', 'HOME', 'USER', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'HOSTNAME', 'PWD', 'COLORTERM',
    'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'PATHEXT', 'APPDATA',
    'LOCALAPPDATA', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'NODE_ENV',
    'AI_TRIAD_DATA_ROOT'];
  const safeEnv: Record<string, string> = {};
  for (const key of SAFE_ENV_KEYS) {
    if (process.env[key]) safeEnv[key] = process.env[key]!;
  }
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
  terminalProcess = spawn(pythonCmd, [BROKER_SCRIPT], {
    cwd: getProjectRoot(),
    // AITRIAD_MODULE (t/2830): the broker imports this into the pwsh console on launch.
    // Resolved via the server's SCRIPTS_DIR (config.ts, .aitriad.json-anchored) so it works
    // in the container (/app/scripts) and dev alike — never a hardcoded path.
    env: { ...safeEnv, TERM: 'xterm-256color', PTY_COLS: '120', PTY_ROWS: '30', AITRIAD_MODULE: path.join(SCRIPTS_DIR, 'AITriad', 'AITriad.psd1') },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  terminalProcess.stdout?.on('data', (data: Buffer) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data: data.toString() }));
    }
  });

  terminalProcess.stderr?.on('data', (data: Buffer) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data: data.toString() }));
    }
  });

  terminalProcess.on('exit', () => {
    terminalProcess = null;
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'exit' }));
    }
  });

  // Import AITriad module after shell startup
  setTimeout(() => {
    if (terminalProcess?.stdin) terminalProcess.stdin.write(importCmd + '\r');
  }, 500);

  ws.on('message', (msg) => {
    try {
      const parsed = JSON.parse(msg.toString());
      if (parsed.type === 'write' && terminalProcess?.stdin) {
        terminalProcess.stdin.write(parsed.data);
      } else if (parsed.type === 'resize' && terminalProcess?.stdin) {
        terminalProcess.stdin.write(`\x1b]R;${parsed.cols};${parsed.rows}\x07`);
      } else if (parsed.type === 'kill') {
        if (terminalProcess) { terminalProcess.kill(); terminalProcess = null; }
      }
    } catch { /* telemetry — silent by design;  ignore malformed messages */ }
  });

  ws.on('close', () => {
    if (terminalProcess) { terminalProcess.kill(); terminalProcess = null; }
  });
}

// ── Graceful shutdown ──

let isShuttingDown = false;

/** t/665: stops the anonymous op-ed expiry sweep; set at boot, called in shutdown. */
let stopAnonOpedSweep: (() => void) | null = null;
/** t/447: stops the community draft expiry sweep; set at boot, called in shutdown. */
let stopDraftSweeper: (() => void) | null = null;

function shutdown(signal: string) {
  if (isShuttingDown) return; // Prevent double-shutdown
  isShuttingDown = true;
  log.server.info({ signal }, 'Shutting down gracefully');
  try { stopAnonOpedSweep?.(); } catch { /* telemetry — silent by design; best effort on shutdown */ }
  try { stopDraftSweeper?.(); } catch { /* telemetry — silent by design; best effort on shutdown */ }

  // Dump server flight recorder on shutdown
  try {
    serverRecorder.record({ type: 'lifecycle', component: 'server', level: 'info', message: `Shutdown: ${signal}` });
    const ndjson = appendServerLogs(serverRecorder.buildDump('manual').ndjson);
    // t/613: write, then prune old shutdown/crash dumps (newest 200, under 14 days). Never throws.
    writeLifecycleDump(path.join(getStateRoot(), 'flight-recorder'), 'shutdown', ndjson); // t/2643: class-A writable state
  } catch { /* telemetry — silent by design;  best effort */ }

  // 1a. Stop GitHubAPIBackend polling (also logs the immediate uncommitted-overlay snapshot, t/4258 Part 1)
  stopSharedOverlayDrain?.(); // t/553: no drain round starts after shutdown begins
  if (githubBackend) {
    githubBackend.shutdown();
  }
  logRequestMetrics(githubBackend, 'shutdown'); // t/4300: final GitHub-call tally for this process's lifetime

  // 1. Kill terminal PTY
  if (terminalProcess) {
    log.server.info('Terminating PTY process');
    terminalProcess.kill();
    terminalProcess = null;
  }

  // 2. Close all WebSocket connections
  eventHub.closeAll(1001, 'Server shutting down');

  // 3. Stop accepting new connections and wait for in-flight requests
  const closeDone = new Promise<void>((resolve) => {
    server.close(() => { log.server.info('All connections closed'); resolve(); });
  });

  // 2a. Flush debounced overlay commits concurrently with closing connections (t/4258/t/4276 C4).
  // closeDone is passed through so the flush can catch a write that lands after its first
  // snapshot but before its connection actually drains (SO e/315#2).
  const flushDone = flushOverlaysWithDeadline(githubBackend, closeDone).catch((err) => {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'server', level: 'warn', message: 'Overlay flush at shutdown threw',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  });

  void shutdownGates(githubBackend, closeDone, flushDone).then(() => { // t/928: also waits for the poll lease release
    log.server.info('Graceful shutdown complete, exiting');
    process.exit(0);
  });

  // 4. Force exit if graceful shutdown stalls
  setTimeout(() => {
    log.server.error(`Graceful shutdown timed out after ${FORCE_EXIT_TIMEOUT_MS / 1000}s, forcing exit`);
    process.exit(1);
  }, FORCE_EXIT_TIMEOUT_MS).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Auto-dump server recorder on uncaught errors
process.on('uncaughtException', (err) => {
  try {
    serverRecorder.record({ type: 'system.error', component: 'server', level: 'fatal', message: err.message, error: { name: err.name, message: err.message, stack: err.stack?.slice(0, 500) } });
    const { ndjson } = serverRecorder.buildDump('uncaught_error', { name: err.name, message: err.message, stack: err.stack?.slice(0, 500) });
    writeLifecycleDump(path.join(getStateRoot(), 'flight-recorder'), 'crash', ndjson); // t/613 + t/2643: pruned, never throws
  } catch { /* telemetry — silent by design;  best effort */ }
  log.server.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  serverRecorder.record({ type: 'system.error', component: 'server', level: 'error', message: err.message, error: { name: err.name, message: err.message, stack: err.stack?.slice(0, 500) } });
  log.server.error({ err }, 'Unhandled promise rejection');
});
// ── Anonymous session store (in-memory, ephemeral) ──
initAnonymousSessionStore({
  sessionTtlMs: parseInt(process.env.ANON_SESSION_TTL_MS || '0', 10) || undefined,
  maxSessions: parseInt(process.env.ANON_MAX_SESSIONS || '0', 10) || undefined,
});
ensureFreePoolBudgetBooted(log);
// ── Start ──
// t/664: load the per-environment anon-session-hmac secret before serving. Hosted with no secret fails closed: anonymous
// sessions can't be minted (503) and anonymous storage stays off, with a WARN from the loader (TL p/16#413).
await loadAnonSessionSecret();
// t/912 (Security p/93#192): load the session-branch key. Never throws; until the vault secret exists, hosted session
// branches keep their legacy names (with a WARN from the loader).
await loadSessionBranchKey();
// t/665: hourly sweep of anonymous op-eds past their retention (anon-oped/ only); stopped in shutdown().
stopAnonOpedSweep = startAnonOpedSweep();
// t/447 (t/184): hourly sweep of community drafts past their 24 h TTL (Community's store); stopped in shutdown().
stopDraftSweeper = startDraftSweeper();
assertStateRootIsolation(); // t/2643: refuse start if staging's state root wasn't isolated (env drift) — no-op prod/local
// t/3296 (t/3290 prevention) → t/3309 Path B (step-3): assert taxonomy/ + dictionary/ are present AND
// non-empty via the ACTIVE backend (validateDataRoot uses listDirectoryStrict — profile-agnostic: fs
// local, GitHub Contents hosted; a transient blip throws rather than false-empties). The outcome is
// cached for the /readyz readiness gate: ready → /readyz 200 (falls through to the embeddings check),
// failed → /readyz 503 'data-root-failed'. The boot NO LONGER exit(1)s — the /readyz deploy warm-gate
// (proven to block a misprovisioned promotion by the Arm-B GV, t/3309#21) is now the SOLE data-root
// deploy protection: a misprovisioned revision never promotes (warm-gate blocks + rolls back) while
// the old rev keeps serving, so the process stays up (liveness) with no crash-loop (t/2683 class).
// t/4760: NOT awaited, so a slow data mount (up to DATA_ROOT_MOUNT_WAIT_MS) can't hold off listen(); /readyz says 'warming' until it settles.
// t/2163 D2c part 1: with an EXPLICIT topic list the DEFAULT topic's own root is what is validated (bootDataRootCheck.ts); a derived one-topic list keeps validateDataRoot().
requireDefaultTopicLayout(); void Promise.resolve().then(() => assertBootConfig(topicRegistry, { storageMode: STORAGE_MODE, processRepo: process.env.GITHUB_REPO, processDataRoot: getDataRoot() })) /* t/2875 step 7: a wrong entry fails at once */.then(() => readDefaultContextWithin(() => topicResolver.current())).then(() => runBootDataRootCheck(topicRegistry, { validateLegacy: async (t) => fileIO.validateDataRoot(t && buildTopicReadinessContext(await topicResolver.forTopic(t.id), t.derived)), validateTopic: async (t) => validateTopicDataRoot(t, buildTopicReadinessContext(await topicResolver.forTopic(t.id), t.derived)), processRepo: process.env.GITHUB_REPO, processDataRoot: getDataRoot(), storageMode: STORAGE_MODE })).then(() => topicResolver.forTopic(topicRegistry.defaultId)) /* t/2825: whichever check ran, the default topic manifest must name the listed id, else not ready */.then(() => { setDataRootReady(); void runBootEmbeddingsProbe({ registry: topicRegistry, holder: bootEmbeddings, after: embeddingsPrewarmSettled, embeddingsPath: async () => { const c = await topicResolver.current(); return c.resolve(`${c.taxonomyDir}/embeddings.json`); }, canaryIds: async () => [...(await embeddingsCanaryIds())], read: (p) => fileIO.getBackend().readFile(p, { optional: true }), warn: (m) => log.server.warn({ component: 'topic' }, m) }); }, (err: unknown) => { // t/3309: cache readiness for /readyz
  // t/3309 step-3: record the definitive failure for the /readyz gate, then CONTINUE (no exit(1)).
  // The boot exit(1)/DATA_ROOT_VALIDATION_ENFORCE path is REMOVED — after the staging Arm-B GV proved
  // the /readyz warm-gate blocks a misprovisioned rev (t/3309#21), the readiness gate supersedes the
  // boot exit. Co-landed with DevOps retiring DATA_ROOT_VALIDATION_ENFORCE from main.bicep (joint-gv).
  // Failure stays OBSERVABLE via the WARN below → stdout→Log_s (condition 4).
  setDataRootFailed(err instanceof Error ? err.message : String(err));
  const errObj = err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : String(err);
  log.server.warn({ err: errObj }, 'Data root validation failed at boot — /readyz will report data-root-failed (503); process continues (liveness up), the deploy warm-gate blocks the promotion');
});
// t/4298/t/4299/t/4300: WARN-only boot check — github-api's disk cache must never overlap
// AI_TRIAD_DATA_ROOT (a data-root writer would otherwise silently become what this server
// serves, with no check against GitHub). Synchronous, never throws, no-op on filesystem mode.
fileIO.validateCacheDirDisjoint();
// t/4505 (t/4504 follow-up): WARN-only boot check — an allowlist entry no sign-in can produce under IDENTITY_MAP fails silently (t/4504 ran prod read-write for 2 days unnoticed).
logUnreachableAllowlistEntriesAtBoot(community.getAdminUsers(), getReadOnlyPrincipalEntries());
await primeOperatorLists(); loadRoleRecordsAtBoot({ stateRoot: getStateRoot(), topicIds: topicRegistry.ids(), defaultTopic: topicRegistry.defaultId, adminEntries: community.getAdminUsers(), readOnlyEntries: getReadOnlyPrincipalEntries() }); // t/2174 R1; t/2431: lists served from blob (phase 3+) are read before the first request
// t/2532 (M12): loopback (127.0.0.1) in dev / 0.0.0.0 in prod; HOST opts into LAN exposure (logged loudly below).
const BIND_HOST = resolveBindHost(process.env);
server.listen(PORT, BIND_HOST, () => {
  if (isNonLoopbackDevBind(process.env)) {
    log.security.warn({ host: BIND_HOST }, 'HOST override → binding a non-loopback interface in dev; the REST API is exposed beyond localhost');
  }
  community.validateAdminEntries(); // t/4328 C3: warn (counts only) on bare ADMIN_USERS entries that can never match
  serverRecorder.record({ type: 'lifecycle', component: 'server', level: 'info', message: 'Server started', data: { port: PORT, host: BIND_HOST, version: SERVER_VERSION, dataRoot: getDataRoot(), platform: process.platform, arch: process.arch, storageMode: STORAGE_MODE } });
  log.server.info({ port: PORT, host: BIND_HOST }, 'Taxonomy Editor running');
  log.server.info({ dataRoot: getDataRoot() }, 'Data root');
  // t/3166: periodic event-loop lag gauge (Pino) + threshold-crossing FR warn at >1s block,
  // so a starvation event (t/3165: 7–8s in-process ONNX froze the loop → ingress-fabricated
  // 500) is directly greppable instead of inferred. Unref'd interval — never holds the process.
  startEventLoopMonitor();
  // t/4300: logged once ~10min post-boot (past typical warm-up), and again at shutdown.
  // Unref'd — never holds the process open.
  setTimeout(() => logRequestMetrics(githubBackend, '10min-post-boot'), REQUEST_METRICS_LOG_DELAY_MS).unref();
  // t/3373: pre-shed early-warning for the embedding worker-offload pool (t/3211 arm-2's real
  // trigger). Samples poolStats() and emits ONE stdout WARN (component:'api' → Log Analytics) when
  // sustained queue depth approaches the dynamic cap — BEFORE a caller eats the 503 queue-shed.
  // Unref'd interval; inert at K=1 idle (queueDepth 0).
  startEmbedQueueDepthMonitor();
  // t/3172 (G8b): scheduled full-taxonomy grounding sweep — path-agnostic correctness backstop for
  // batch/PS/Python writes that bypass the inline G8a hook. Gated on GROUNDING_SWEEP_ENABLED
  // (default OFF): inert until the sequenced enable (t/3203 + TL lock-symmetry sign-off). Unref'd.
  startGroundingSweep();
  // t/3165 observability: one-line boot record of the offload flag's RUNTIME value, so a deploy's
  // effective EMBEDDING_WORKER_OFFLOAD is greppable in Log Analytics at startup — the "looked set
  // in ACA config but process.env evaluated false" regression (bicep value-form) is then visible
  // immediately, not inferred from a debate's compute path.
  log.server.info({ embeddingWorkerOffload: isEmbeddingWorkerOffloadEnabled() }, 'embedding offload flag at boot');
  // t/4177: WARN (not info) the effective per-replica Gemini RPM at boot — this is the number a
  // slow debate is actually paced to, so it must be greppable in Log Analytics without inferring
  // it from MAX_REPLICAS + the FREE_TIER_RPM_PER_KEY constant.
  log.server.warn(
    { maxReplicas: getMaxReplicas(), freeTierRpmPerKey: proxyTiers.FREE_TIER_RPM_PER_KEY, effectivePerReplicaRpm: effectivePerReplicaRpm(proxyTiers.FREE_TIER_RPM_PER_KEY) },
    'effective per-replica Gemini RPM at boot (t/4177)',
  );
  // t/3278 Arm-1: log the baked BUILD_SHA at boot so "what SHA is running?" is answerable from LA on
  // every deploy (the durable primitive vs the incidental t/3211 marker). 'unknown' if the build didn't
  // pass --build-arg BUILD_SHA → a visible gap, not a silent one (drift-check reads /health.buildSha).
  log.server.info({ buildSha: process.env.BUILD_SHA ?? 'unknown' }, 'build sha at boot');
  // t/3211: log the live cgroup-effective core count at boot so the embedding-worker-pool SKU sizing
  // (K = min(EMBEDDING_WORKER_POOL_SIZE, availableParallelism()-1)) is confirmed EMPIRICALLY from LA on
  // the next deploy, not asserted blind from the ACA vCPU config (cgroup quota can differ). DevOps reads
  // this before any 4-vCPU bump + POOL_SIZE flip (p/526#75).
  log.server.info({ availableParallelism: os.availableParallelism(), cpus: os.cpus().length }, 'host core count at boot');
  // t/3211: configure the embedding-worker POOL once at startup with the RAW EMBEDDING_WORKER_POOL_SIZE
  // (default 1 → single worker, today's exact behavior). Shared Lib's configureEmbeddingWorkerPool
  // SELF-CLAMPS to min(size, availableParallelism()-1) + WARNs, so a mis-set value can't oversubscribe
  // the main loop. Inert until POOL_SIZE>1 on a container with spare cores (needs the 4-vCPU SKU + flip).
  const poolSize = getEmbeddingWorkerPoolSize();
  configureEmbeddingWorkerPool(poolSize);
  log.server.info({ requestedPoolSize: poolSize }, 'embedding worker pool configured at boot');
  // t/520: one ONNX session per process. With the offload on, the worker owns the only session, so boot warms
  // the worker; warming the main thread too kept a second ~300 MiB session resident from boot (t/520#13).
  const bootWarmup: Promise<unknown> = isEmbeddingWorkerOffloadEnabled()
    ? computeEmbeddingsOffThread(['warmup'], { requester: 'boot-warmup' })
    : warmupEmbeddings();
  log.server.info({ target: isEmbeddingWorkerOffloadEnabled() ? 'worker' : 'main-thread' }, 'ONNX embedding warmup at boot (t/520)');
  void bootWarmup.catch((err: unknown) => {
    log.server.error({ err: String(err) }, 'ONNX embedding warmup failed at boot');
    getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'error', message: 'ONNX embedding warmup failed at boot', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
  });
  // t/3085: pre-warm the embeddings.json cache at startup so the first debate request
  // gets the precomputed vectors. Emits an FR signal "embeddings.json loaded: N nodes".
  // t/3086: after prewarm resolves, emit a Pino startup probe (both arms) so the cache
  // state is visible in server logs and in /health without reading the FR dump.
  const backendInit: Promise<void> = githubBackend ? githubBackend.initialize() : Promise.resolve(); void backendInit.catch(() => undefined /* logged by the handler below */).then(() => prewarmEmbeddingsCache()).then(() => { // t/2941 (Second Opinion on #8358): never read vectors before the backend has checked its disk cache
    const { present, nodeCount } = getEmbeddingsCacheStatus();
    if (present) {
      log.server.info({ embeddings_node_count: nodeCount }, 'startup probe: embeddings.json cache ready');
    } else {
      log.server.warn({}, 'startup probe: embeddings.json ABSENT — debates will re-embed ~3600 texts per session (check t/3085 DevOps half)');
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'server', level: 'warn',
        message: 'startup probe: embeddings.json cache absent',
      });
    }
  }).catch((err: unknown) => {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'server', level: 'warn', message: 'embeddings.json pre-warm failed at boot', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
  }).finally(markEmbeddingsPrewarmSettled);

  // t/924: surface the free-tier key pool + effective RPM so rate-limit
  // behavior is observable from startup logs (not inferred from 429 timing).
  const freeTierKeyPool = proxyTiers.parseFreeTierKeys(process.env.FREE_TIER_GEMINI_KEY).length;
  log.server.info({ component: 'server', freeTierKeyPool, effectiveRpm: proxyTiers.scaledFreeTierRpm(freeTierKeyPool) }, 'Free-tier key pool');

  // Initialize analytics storage — uses Azure Append Blobs in container
  // deployments, local NDJSON files in Electron/dev.
  // t/4954: no `|| 'analytics'` fallback in hosted mode — a missing AZURE_ANALYTICS_CONTAINER
  // leaves analytics uninitialized (records no-op) instead of writing into prod's container.
  const analyticsPlan = resolveAnalyticsBootPlan();
  if (analyticsPlan.kind !== 'disabled') {
    const analyticsContainer = analyticsPlan.kind === 'azure-blob' ? analyticsPlan.container : '';
    analytics.initAnalytics(
      getStateRoot(), // t/2643: analytics NDJSON is class-A writable state — isolate the fs-fallback root by construction (not by AZURE_STORAGE_ACCOUNT_URL being set). No-op on prod (stateRoot===dataRoot).
      analyticsPlan.kind === 'azure-blob' ? { accountUrl: analyticsPlan.accountUrl, container: analyticsPlan.container } : undefined,
      // t/2704: reportStartupProbe logs "initialized" then probes the store, so a broken/empty pipeline is observable at boot (would have surfaced t/2699) instead of as a silent empty dashboard.
    ).then(() => analytics.reportStartupProbe(analyticsPlan.kind, analyticsContainer))
      .catch((e) => { /* telemetry — silent by design */ log.analytics.warn({ err: e }, 'Analytics init failed'); });
  }

  if (githubBackend) {
    // Initialize GitHubAPIBackend (token + cache check) AFTER health check is
    // ready. Health passes immediately, then async init.
    log.storage.info('Initializing GitHubAPIBackend');
    backendInit.then(async () => {
      log.storage.info('GitHubAPIBackend initialized');
      // t/4499: same shape as the conflicts-cache warm below (~5.5s cold-start penalty, t/4333#11). Fire-and-forget.
      fileIO.prewarmNodeSourceIndex();
      // Warm the conflicts cache in the background so the first user request
      // doesn't pay the 5s cold-start penalty (1,242 individual file reads).
      try {
        const count = await warmConflictsCache();
        log.server.info({ count }, 'Conflicts cache warmed');
      } catch (e) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'server',
          level: 'warn',
          message: 'Conflicts cache warm failed (non-fatal)',
          error: { name: (e as Error).name ?? 'Error', message: String(e), stack: (e as Error).stack },
        });
        log.server.warn({ err: e }, 'Conflicts cache warm failed (non-fatal)');
      }
    }).catch((err) => {
      log.storage.error({ err }, 'GitHubAPIBackend initialization failed');
      // t/4258/t/4281 (Server Storage): serverRecorder.record() alone never
      // reaches console; alert-fallback-active needs "storage.fallback" in
      // ContainerAppConsoleLogs_CL. Trivial addition mirroring the storage/
      // sub-role's fix for the same gap — flagged there, not a design change.
      log.storage.warn({ err }, 'storage.fallback: GitHubAPIBackend initialization failed');
      serverRecorder.record({
        type: 'storage.fallback', component: 'storage', level: 'warn',
        message: `GitHubAPIBackend init failed: ${err instanceof Error ? err.message : String(err)}`,
        error: err instanceof Error
          ? { name: err.name, message: err.message, stack: err.stack?.slice(0, 500) }
          : { name: 'Error', message: String(err) },
      });
    });
  }
});
