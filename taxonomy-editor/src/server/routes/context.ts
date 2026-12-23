// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1295 (route extraction seam): the server-local state threaded into extracted
// route clusters (routes/*.ts). Read-mostly (TL t/1295#2) — expose live state
// via getters, not snapshots, so a cluster registered at module-load time never
// captures a stale value (e.g. githubBackend is assigned during async init).
// Grown per cluster as it's extracted; the debates slice uses nothing from it.

import type { GitHubAPIBackend } from '../storage/githubAPIBackend.js';
import type { SessionBranchManager } from '../storage/sessionBranchManager.js';
import type { FlightRecorder } from '../../../../lib/flight-recorder/flightRecorder.js';
import type { TopicContextResolver } from '../topicContextResolver.js';
import type { LeadImageTrigger } from '../leadImageTrigger.js';

export interface ServerCtx {
  /** Live GitHub API backend (null until initialised / in non-GitHub modes). */
  readonly getGithubBackend: () => GitHubAPIBackend | null;
  /** Live per-user session-branch manager (null in filesystem mode). (t/1295 sync) */
  readonly getSessionManager: () => SessionBranchManager | null;
  /** Best-effort broadcast of a committed taxonomy change to other web clients. */
  readonly broadcastTaxonomyUpdate: (
    backend: GitHubAPIBackend,
    pending: { writes: { path: string; content: string }[]; deletes: string[] } | null,
    user: string,
  ) => Promise<void>;
  /** Server-side flight recorder instance (admin dump endpoints). (t/1295 admin) */
  readonly serverRecorder: FlightRecorder;
  /** Ensure the caller's session branch exists before a write (no-op on blob). */
  readonly ensureSessionBranch: () => Promise<void>;
  /** Append the server ring-buffer log lines to a dump's NDJSON (admin dump). */
  readonly appendServerLogs: (ndjson: string) => string;
  /** Invalidate the server-local conflicts cache after a harvest write (t/1347). */
  readonly invalidateConflictsCache: () => void;
  /** Server semver (package.json), resolved once at startup — for /health. (t/1687 meta) */
  readonly serverVersion: string;
  /** Server process start time (ISO), stamped once at startup — for /health. (t/1687 meta) */
  readonly serverStartTime: string;
  /** The site-state module's counters (t/2432), for the admin-only store view. Absent until the module is wired on this site. */
  readonly siteState?: import('../stateStoresView.js').StateCountersSource;
  /** Whether a topic may be read by an anonymous caller (the site list's `anonymousReading`, default false): a route that serves a non-default topic's data checks it (Security p/93#532). */
  readonly topicAllowsAnonymousReading: (topicId: string) => boolean;
  /** The tools the request's topic offers: 'all' or a list of tool ids (t/2593). The page's own copy; it never carries `readers` or a root. */
  readonly topicTools: (topicId: string) => import('../../../../lib/topic/siteTopics.js').SiteTopicTools;
  /** The per-topic storage backends (t/2173 registry; t/2170 slice 2 A): a topic's own backend, a filesystem one for a topic with no repo. The default topic still reads through fileIO's process-wide backend. */
  readonly topicBackends: Pick<import('../storage/topicBackendRegistry.js').TopicBackendRegistry, 'get'>;
  /** The per-topic BLOB stores (t/2172 PR3, ServerStorage): `get(topicId, kind)` is one topic's contained backend for one blob kind; it throws for an unknown topic or kind and for the DEFAULT topic (which keeps its own paths). */
  readonly topicBlobBackends: Pick<import('../storage/topicBlobBackends.js').TopicBlobBackends, 'get'>;
  /** Per-topic readiness (t/2163 D2), for the admin-only per-topic view. */
  readonly topicReadiness: Pick<import('../topicReadiness.js').TopicReadinessRegistry, 'snapshot'>;
  /** The boot probe of an explicit topic list's default topic's own embeddings file (t/2163 D2c part 2); `unset` for a derived list. Absent on contexts that do not run /readyz. */
  readonly bootEmbeddings?: import('../topicEmbeddingsReadiness.js').BootEmbeddingsReadiness;
  /** t/2383: the id of the request's topic when it is NOT the default topic (the validated, listed id of the prefix step), else undefined; synchronous, loads nothing. Absent on contexts that run no sign-in redirect. */
  readonly nonDefaultRequestTopicId?: () => string | undefined;
  /** t/2748: the embeddings canary ids of the default topic (the first node ids of its first camp file), kept once found; absent on contexts that do not run /readyz. */
  readonly embeddingsCanaryIds?: () => Promise<readonly string[]>;
  /** Broadcast a typed event to connected WebSocket clients (e.g. focus-node). (t/1687 session) */
  readonly broadcastEvent: (type: string, data: unknown) => void;
  /** Emit a typed event only to the WebSocket clients of a specific authenticated user. Silent no-op for unknown/empty userId. (t/2443) */
  readonly emitToUser: (userId: string, type: string, data: unknown) => void;
  /** The one source of the topic context (t/1969 S1b). A handler calls `await ctx.topic.current()` ONCE per request and passes the context down; nothing reads topic.json elsewhere. */
  readonly topic: TopicContextResolver;
  /** The hosted trigger of the lead image pick (t/2279): `after(debateId)` once a client save of a debate has succeeded. Fire and forget. */
  readonly leadImage: LeadImageTrigger;
  /** The site's default topic id (the registry's), for a handler that must say whether the request's topic is the default (t/2303). */
  readonly defaultTopicId: string;
  /** The AI topic's id (the built-in pack), told by server.ts: the only module that may import that pack (t/1969#9). */
  readonly builtinTopicId: string;
}
