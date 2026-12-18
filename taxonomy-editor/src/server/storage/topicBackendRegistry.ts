// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2173 PR6 (t/2169 phase 6): one GitHub backend and one session-branch manager PER TOPIC.
 *
 * The registry is lazy: a topic's backend is built on its first `get(id)`, from that topic's own entry:
 *  - credentials come from `getCredentialsFor(entry)` (Security's fail-closed ladder). A null answer is a fixed error
 *    (`topic_credentials_missing`, HTTP 503), never a fallback to the process-wide token, and is remembered for NEGATIVE_TTL_MS so a
 *    misconfigured topic does not mint on every request;
 *  - the disk cache is `<cacheRoot>/<topicKey>`, the poll-lease blob is `<topicKey>poll-state`, so two topics never share a manifest or a lease;
 *  - the base branch is the entry's `branch` when it names one.
 * Nothing here reads a request, and `server.ts` is not wired to it yet: a one-topic site keeps its single process-wide backend until the
 * two-repository tests (PR7) pass.
 */

import path from 'path';
import { ActionableError } from '../../../../lib/debate/errors.js';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';
import { topicKey } from '../../../../lib/topic/topicId.js';
import type { FlightRecorder } from '../../../../lib/flight-recorder/index.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { getCredentialsFor, TOPIC_CREDENTIALS_MISSING_CODE, type SyncCredentials, type TopicCredentialSource } from '../security/githubAppAuth.js';
import type { TopicRegistry } from '../topicRegistry.js';
import { GitHubAPIBackend } from './githubAPIBackend.js';
import type { GitHubAPIBackendConfig } from './githubBackendSupport.js';
import { SessionBranchManager } from './sessionBranchManager.js';
import { FilesystemBackend } from './filesystemBackend.js';

export const TOPIC_BACKEND_UNAVAILABLE_CODE = 'topic_backend_unavailable';

/** How long a "no credentials" answer is remembered. Inside the 30-60 s Security asked for (t/2173#2). */
export const NEGATIVE_TTL_MS = 45_000;

/**
 * A topic WITH a `repo` gets a GitHub backend and a session-branch manager (credentials from `getCredentialsFor`, fail closed). A topic with NO `repo` is a
 * filesystem topic (a dataRoot-only deployment, the CI fixture packs): it gets a `FilesystemBackend` rooted at its own `dataRoot` (and `stateRoot`) and no
 * session manager, and never touches credentials. A topic that names a repo never falls back to the filesystem: a null credential stays the fixed 503 (TaxonomyServer p/52#383).
 */
export type TopicBackends =
  | { readonly kind: 'github'; readonly topicId: string; readonly backend: GitHubAPIBackend; readonly sessionManager: SessionBranchManager }
  | { readonly kind: 'filesystem'; readonly topicId: string; readonly backend: FilesystemBackend; readonly sessionManager: null };

export type TopicBackendHealth = 'unbuilt' | 'ready' | 'unavailable';

export interface TopicBackendRegistryOptions {
  topics: Pick<TopicRegistry, 'forTopic' | 'ids'>;
  /** The root under which each topic gets its own cache folder. */
  cacheRoot: string;
  recorder?: FlightRecorder;
  /** Settings every topic's backend shares (poll interval, lease account, shared overlay). The per-topic fields are set by the registry. */
  baseConfig?: Omit<GitHubAPIBackendConfig, 'cacheDir' | 'credentials' | 'baseBranch' | 'dataRoot' | 'sharedOverlayState'>;
  /** Test seams. */
  credentialsFor?: (topic: TopicCredentialSource) => Promise<SyncCredentials | null>;
  makeBackend?: (config: GitHubAPIBackendConfig) => GitHubAPIBackend;
  now?: () => number;
}

export interface TopicBackendRegistry {
  /** The topic's backend and manager; throws `unknown_topic` (from the topic list) or `topic_credentials_missing`. */
  get(topicId: string): Promise<TopicBackends>;
  /** One answer per topic in the list, for a health signal. Never builds a backend and never mints. */
  health(): Record<string, TopicBackendHealth>;
}

function missingCredentials(topicId: string): ActionableError {
  return new ActionableError({
    goal: `Open the repository of topic '${topicId}'`,
    problem: `topic '${topicId}' has no usable repository credentials; the process-wide credentials are never used for it`,
    location: 'storage/topicBackendRegistry.ts',
    nextSteps: ['Check the topic entry has a valid repo and installationId, and that the installation can be minted a token (see the ERROR logged by getCredentialsFor).'],
    code: TOPIC_CREDENTIALS_MISSING_CODE,
  });
}

function unavailable(topicId: string): ActionableError {
  return new ActionableError({
    goal: `Open the repository of topic '${topicId}'`,
    problem: `the storage of topic '${topicId}' could not be started`,
    location: 'storage/topicBackendRegistry.ts',
    nextSteps: ['See the topic-backends error in the server log for the cause.'],
    code: TOPIC_BACKEND_UNAVAILABLE_CODE,
  });
}

export function createTopicBackendRegistry(opts: TopicBackendRegistryOptions): TopicBackendRegistry {
  const credentialsFor = opts.credentialsFor ?? getCredentialsFor;
  const makeBackend = opts.makeBackend ?? ((c: GitHubAPIBackendConfig) => new GitHubAPIBackend(c));
  const now = opts.now ?? Date.now;
  const built = new Map<string, Promise<TopicBackends>>();
  const denied = new Map<string, { until: number; error: Error }>(); // topic id -> the failure that stands until that time (any build failure, not only missing credentials)

  function buildFilesystem(topic: SiteTopic): TopicBackends {
    return { kind: 'filesystem', topicId: topic.id, backend: new FilesystemBackend({ root: topic.dataRoot, extraRoots: [topic.stateRoot] }), sessionManager: null };
  }

  async function build(topic: SiteTopic): Promise<TopicBackends> {
    if (!topic.repo) return buildFilesystem(topic); // no repository named: a filesystem topic, no credentials involved
    // Probe once so a topic without credentials is refused before anything is built or polled.
    const probe = await credentialsFor(topic);
    if (!probe) {
      throw missingCredentials(topic.id);
    }
    const key = topicKey(topic.id);
    // The shared overlay store is keyed by user and path with no topic (overlay-state/{userId}/{pathKey}), so a topic backend never gets it
    // (Security, t/2173#18): the type refuses it, and this strips it from a caller that passes one anyway.
    const { sharedOverlayState: _stripped, ...base } = (opts.baseConfig ?? {}) as GitHubAPIBackendConfig;
    void _stripped;
    const config: GitHubAPIBackendConfig = {
      ...base,
      ...(opts.recorder ? { recorder: opts.recorder } : {}),
      cacheDir: path.join(opts.cacheRoot, ...key.split('/').filter(Boolean)),
      credentials: () => credentialsFor(topic),
      dataRoot: topic.dataRoot,
      ...(topic.branch ? { baseBranch: topic.branch } : {}),
      ...(base.pollLease ? { pollLease: { ...base.pollLease, blobName: `${key}poll-state` } } : {}),
    };
    const backend = makeBackend(config);
    // Load the topic's repository tree (and start its poll) before anything reads: an uninitialised backend has no tree. A load that failed is not served: stop the backend
    // (no orphan timers) and refuse with the fixed error, which is remembered for the negative window like any other build failure.
    await backend.initialize();
    if (backend.getDataLoadStatus().status === 'failed') {
      backend.shutdown();
      throw unavailable(topic.id);
    }
    return { kind: 'github', topicId: topic.id, backend, sessionManager: new SessionBranchManager(backend, opts.recorder) };
  }

  return {
    async get(topicId: string): Promise<TopicBackends> {
      const topic = opts.topics.forTopic(topicId); // throws unknown_topic for an id not in the list
      const standing = denied.get(topic.id);
      if (standing) {
        if (now() < standing.until) throw standing.error;
        denied.delete(topic.id);
      }
      let entry = built.get(topic.id);
      if (!entry) {
        entry = build(topic);
        built.set(topic.id, entry);
      }
      try {
        return await entry;
      } catch (err) {
        built.delete(topic.id); // a failed build is retried after the negative window, never cached as a success
        // The caller (and so the client) gets a fixed error: a constructor's own message can carry a path or a setting. The original goes to the recorder below.
        const outward = (err as { code?: string }).code === TOPIC_CREDENTIALS_MISSING_CODE ? (err as Error) : unavailable(topic.id);
        denied.set(topic.id, { until: now() + NEGATIVE_TTL_MS, error: outward });
        getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-backends', level: 'error', message: `topic backend for '${topic.id}' unavailable`, error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack } });
        log.storage.warn({ topic: topic.id, code: (err as { code?: string }).code }, 'topic backend unavailable');
        throw outward;
      }
    },
    health(): Record<string, TopicBackendHealth> {
      const out: Record<string, TopicBackendHealth> = {};
      for (const id of opts.topics.ids()) {
        const standing = denied.get(id);
        out[id] = standing && now() < standing.until ? 'unavailable' : built.has(id) ? 'ready' : 'unbuilt';
      }
      return out;
    },
  };
}
