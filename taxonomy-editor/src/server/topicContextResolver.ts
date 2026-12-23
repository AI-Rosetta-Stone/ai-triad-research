// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1969 S1b (design t/1969#6, confirmed t/1969#9): the ONE place the server obtains the topic context. It is an OBJECT created at boot
 * and carried on ServerCtx (`ctx.topic`), with its state on the object (ADR-0004 rule 6: no module-level topic state, no hidden
 * property on a shared object), and it is the only server code that reads `topic.json`.
 *
 * Lifetime of what it returns:
 *  - the data root is read on EVERY call (`getDataRoot()`), never captured at boot, because POST /api/data/set-root rewrites it under a
 *    running process (local only; refused on hosted);
 *  - there is one lib/topic loader per root, so a root change never serves the old root's camps; the loader of a root that is no longer
 *    active stays (one entry per root used in this process) so switching back is instant;
 *  - within one root a loaded context is served for the loader's ttl (60 s by default) under t/2054's rule: a manifest that goes bad on
 *    the main ref keeps serving the last good one, and a cold start with an absent, unreachable or invalid manifest serves the FALLBACK
 *    (ERROR when invalid; `stats()[ref].degraded` says so);
 *  - a CALLER holds the context for ONE unit of work. A handler calls `current()` once per request and passes the context down as a
 *    required argument; it never calls it twice for one request, since a refresh at the ttl between two calls could hand one request two
 *    different contexts. Work that outlives its request (a debate run, a stream) keeps the context it started with.
 *
 * The fallback manifest is an ARGUMENT: server.ts supplies the built-in at the edge, so this file imports nothing of the AI pack.
 *
 * t/2159 (F1): the resolver is built over the site's topic registry. `forTopic(id)` resolves the context of one listed topic (an id that is
 * not in the list is the registry's refusal, never the default), and `current()` is `forTopic(default)`. The DEFAULT topic's data root is
 * still the live `getDataRoot()` (set-root, until C1a moves it into the registry's entry); any other topic reads its entry's `dataRoot`. The
 * built-in manifest is the fallback ONLY for the built-in topic id: any other topic is loaded with no fallback, so an absent or invalid
 * manifest fails that topic closed instead of answering with the AI camps (D1, t/2168).
 *
 * KNOWN GAP, closed by S6 (one resolution gives the root and the context together): fileIO re-reads `getDataRoot()` on every call, so a job
 * that spans a set-root reads the new root's files with the old root's context. `ctx.packRoot` names the root a context was resolved for.
 */

import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import type { TopicContext } from '../../../lib/topic/context.js';
import { createTopicLoader, TOPIC_MANIFEST_UNAVAILABLE, type TopicLoader, type TopicLoaderStats, type TopicWarnLevel } from '../../../lib/topic/loader.js';
import type { TopicReader } from '../../../lib/topic/reader.js';
import type { TopicManifest } from '../../../lib/topic/schema.js';
import type { TopicRegistry } from './topicRegistry.js';

/** t/2168 (D1): the code of the refusal a request gets for a topic whose manifest cannot be used. It carries `httpStatus: 503`, so statusForError maps it. */
export const TOPIC_UNAVAILABLE_CODE = 'topic_unavailable';
const UNAVAILABLE_LOG_WINDOW_MS = 60_000;

export interface TopicContextResolverOptions {
  /** The active data root, read on every call. */
  getDataRoot: () => string;
  /** Reads a file of the data store by FULL path and ref: the storage backend's readFile. Null = absent; a throw = unreachable. The THIRD argument is the id of the topic being read (t/2700): the default topic's backend is the process-wide one, any other topic's is its own. */
  readFile: (fullPath: string, opts: { ref?: string }, topicId: string) => Promise<string | null>;
  /** The site's topic registry (t/2159): which topics exist and where each lives. */
  registry: TopicRegistry;
  /** The manifest served for "never loaded" for the BUILT-IN topic only (the app edge passes the built-in). */
  fallback: TopicManifest;
  /** The id of the built-in topic, the only one the fallback may stand in for. */
  builtinTopicId: string;
  /** The ref a handler's read is pinned to: the shared base data, never a user's session overlay (BASE_BRANCH_REF). */
  mainRef: string;
  warn: (level: TopicWarnLevel, message: string) => void;
  /** The request's topic id, supplied by the app edge (server.ts passes getRequestTopicId, which THROWS outside a request that resolved a topic): so this file never reads the request store itself (requestTopicReadGuard). */
  requestTopicId: () => string;
  /** t/2875 (PA ruling t/2875#4): handed the DEFAULT topic's context on every successful `forTopic(defaultId)`, after the manifest-id check, so the default topic's readers follow its manifest (storage/defaultTopicLayout.ts). Never called for another topic or for a refused answer. */
  onDefaultContext?: (ctx: TopicContext) => void;
  /** Loader options, for tests. */
  now?: () => number;
  ttlMs?: number;
}

export interface TopicContextResolver {
  /** The site's topic registry, for callers that need a topic's settings. */
  readonly registry: TopicRegistry;
  /** The context of the default topic, for the active data root. Call once per unit of work and pass the result down. */
  current(): Promise<TopicContext>;
  /** The context of one listed topic (t/2159). An id not in the list rejects with the registry's `unknown_topic` error. */
  forTopic(id: string): Promise<TopicContext>;
  /** The context of the REQUEST's topic (t/2170 step B): `forTopic(requestTopicId())`. Rejects with `request_topic_unresolved` when no topic is in scope, never the default; the default is `current()`. */
  forRequest(): Promise<TopicContext>;
  /** Loader stats per topic id, then per data root, then per ref, for the readiness detail (S7). */
  stats(): Record<string, Record<string, Record<string, TopicLoaderStats>>>;
}

/** A TopicReader over the storage backend for one data root: the pack path is joined under the root. The loader only ever asks for the constant topic.json, so there is no caller-chosen path to check. */
function readerForRoot(topicId: string, root: string, readFile: TopicContextResolverOptions['readFile']): TopicReader {
  const base = root.replace(/[\\/]+$/, '');
  return {
    readText(packPath, opts) {
      return readFile(`${base}/${packPath}`, opts?.ref === undefined ? {} : { ref: opts.ref }, topicId);
    },
  };
}

export function createTopicContextResolver(opts: TopicContextResolverOptions): TopicContextResolver {
  // Keyed by topic id AND root (Security p/93#447): a loader's behaviour depends on the id (the built-in fallback or none), so two ids that
  // ever resolved to one root string (only through the live set-root) must never share a loader.
  const loaders = new Map<string, { topicId: string; root: string; loader: TopicLoader }>();
  const loaderFor = (topicId: string, root: string): TopicLoader => {
    const key = `${topicId}\u0000${root}`;
    let loader = loaders.get(key)?.loader;
    if (!loader) {
      loader = createTopicLoader(readerForRoot(topicId, root, opts.readFile), {
        packRoot: root,
        ...(topicId === opts.builtinTopicId ? { fallback: opts.fallback } : {}),
        mainRef: opts.mainRef,
        warn: opts.warn,
        ...(opts.now ? { now: opts.now } : {}),
        ...(opts.ttlMs !== undefined ? { ttlMs: opts.ttlMs } : {}),
      });
      loaders.set(key, { topicId, root, loader });
    }
    return loader;
  };
  // D1 (t/2168): a topic with no fallback (every topic but the built-in one) whose manifest is absent, unreachable or invalid fails CLOSED: its
  // requests get a fixed 503 and other topics keep serving. The reason goes to ONE ERROR line per topic per window; it never reaches the response.
  const lastUnavailableLogAt = new Map<string, number>();
  const now = opts.now ?? Date.now;
  const unavailable = (id: string, cause: unknown): ActionableError => {
    const at = now();
    if (at - (lastUnavailableLogAt.get(id) ?? -Infinity) >= UNAVAILABLE_LOG_WINDOW_MS) {
      lastUnavailableLogAt.set(id, at);
      opts.warn('error', `topic "${id}" is unavailable and fails closed (503): ${cause instanceof Error ? cause.message.slice(0, 300) : 'unknown'}`);
    }
    return new ActionableError({
      goal: 'Serve the topic',
      problem: 'This topic is not available right now',
      location: 'topicContextResolver.forTopic',
      nextSteps: ['Try again later; the other topics of the site are not affected.'],
      code: TOPIC_UNAVAILABLE_CODE,
      httpStatus: 503,
    });
  };
  const forTopic = async (id: string): Promise<TopicContext> => {
    const topic = opts.registry.forTopic(id); // throws unknown_topic (404): never the default
    const root = id === opts.registry.defaultId ? opts.getDataRoot() : topic.dataRoot;
    const loader = loaderFor(id, root);
    try {
      const ctx = await loader.load();
      // t/2825: a listed topic is served only when its manifest names the listed id. The list entry carries the reading rules (readers, anonymousReading, tools),
      // so a pack at the wrong root would be published under another topic's address and rules. Checked on EVERY answer, so a last-good context or a built-in
      // fallback that names another id is refused too; the 503 and the one ERROR line per window are the unusable-manifest ones (D1), naming both ids in the log only.
      if (String(ctx.id) !== id) {
        throw new ActionableError({
          goal: 'Serve the topic', problem: `the manifest at the root of topic "${id}" names topic "${String(ctx.id)}"`, location: 'topicContextResolver.forTopic',
          nextSteps: ['Make the dataRoot of the list entry the pack of that topic, or the topic.id of the pack the listed id'], code: TOPIC_MANIFEST_UNAVAILABLE,
        });
      }
      if (id === opts.registry.defaultId) opts.onDefaultContext?.(ctx);
      return ctx;
    } catch (err) {
      const e = err as { code?: unknown; name?: unknown; message?: unknown; stack?: unknown } | null;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'topic', level: 'warn', message: `the manifest of topic "${id}" could not be loaded`, error: { name: String(e?.name ?? 'Error'), message: String(e?.message ?? err), stack: typeof e?.stack === 'string' ? e.stack : undefined } });
      if (e?.code === TOPIC_MANIFEST_UNAVAILABLE) throw unavailable(id, err);
      throw err;
    }
  };
  return {
    registry: opts.registry,
    forTopic,
    forRequest: async () => forTopic(opts.requestTopicId()),
    current: () => forTopic(opts.registry.defaultId),
    stats: () => {
      const out: Record<string, Record<string, Record<string, TopicLoaderStats>>> = {};
      for (const { topicId, root, loader } of loaders.values()) (out[topicId] ??= {})[root] = loader.stats();
      return out;
    },
  };
}
