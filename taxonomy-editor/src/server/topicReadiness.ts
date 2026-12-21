// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 Phase 6 D2: per-topic readiness. One entry per topic on the site's list, held in a Map (never a plain object), so one topic's
// failure never degrades another. The DEFAULT topic's entry is today's process-wide singleton (routes/dataRootReadiness.ts), read through
// an injected getter, so /readyz and the t/3114 warm-gate fixture see exactly what they saw before. A non-default topic's start-up
// failure is NOT fatal: it is retried with a capped, jittered backoff, and the first request for a topic that is not ready builds it once
// (single-flight: concurrent requests share one validation). The validation itself is injected (`validate(topic)`): ServerStorage owns
// the topic-bound data-root validator and index build (t/2300); until it is wired a non-default topic stays not ready (fail closed).
//
// Pure state and scheduling: no I/O of its own, no logging of the failure text anywhere a client can read it.

import type { SiteTopic } from '../../../lib/topic/siteTopics.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { log } from './logger.js';
import { classifyReason, scrubReason, type ReasonCode } from './reasonScrub.js';

export type TopicReadyState = 'validating' | 'ready' | 'failed';

export interface TopicReadiness {
  state: TopicReadyState;
  /** Present when state is 'failed': a code from the closed list (reasonScrub.ts), never raw error text. */
  reason?: ReasonCode;
  /** Failed validations since the last success. */
  attempts: number;
  /** Epoch ms before which a failed topic is not retried. */
  nextTryAt: number;
  /** Epoch ms when the running validation started; absent when none is running. */
  buildStartedAt?: number;
}

export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_CAP_MS = 5 * 60_000;

/** 5 s doubling to 5 min, jittered to between half and the full delay. `attempts` is the count of failures so far (at least 1). */
export function backoffDelayMs(attempts: number, random: () => number = Math.random): number {
  const n = Math.max(1, Math.floor(attempts));
  const raw = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** Math.min(n - 1, 20));
  return Math.round(raw * (0.5 + 0.5 * random()));
}

export interface TopicReadinessOptions {
  topics: readonly SiteTopic[];
  defaultId: string;
  /** The default topic's readiness: today's singleton. */
  readDefault: () => { state: TopicReadyState; reason?: string };
  /** Validate one non-default topic's data. Throws (an ActionableError) when it is not usable. Absent: a non-default topic is never ready. */
  validate?: (topic: SiteTopic) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export interface TopicReadinessRegistry {
  /** The topic's readiness, or undefined for an id not on the list (never the default's). */
  get(topicId: string): Readonly<TopicReadiness> | undefined;
  /** Make sure a non-default topic is being built: starts one validation when it is not ready and not in backoff; concurrent calls share it. */
  ensure(topicId: string): Promise<void>;
  /** Every topic's readiness, default first, for the admin view. */
  snapshot(): { topicId: string; isDefault: boolean; readiness: Readonly<TopicReadiness> }[];
}

const NO_VALIDATOR_REASON = 'no topic-bound validator is wired yet, so this topic cannot be built (t/2300)';

function failure(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createTopicReadiness(opts: TopicReadinessOptions): TopicReadinessRegistry {
  const now = opts.now ?? Date.now;
  const topics = new Map<string, SiteTopic>(opts.topics.map(t => [t.id, t]));
  if (!topics.has(opts.defaultId)) {
    throw new ActionableError({
      goal: 'Create the per-topic readiness registry',
      problem: 'the default topic id is not on the site topic list',
      location: 'topicReadiness.createTopicReadiness',
      nextSteps: ['Pass the topics and the default id from the topic registry (F1); they are checked together there.'],
      code: 'topic_readiness_default_missing',
    });
  }
  const entries = new Map<string, TopicReadiness>();
  const inflight = new Map<string, Promise<void>>();
  for (const id of topics.keys()) {
    if (id !== opts.defaultId) entries.set(id, { state: 'validating', attempts: 0, nextTryAt: 0 });
  }

  function get(topicId: string): Readonly<TopicReadiness> | undefined {
    if (topicId === opts.defaultId) {
      const d = opts.readDefault();
      return { state: d.state, ...(d.reason === undefined ? {} : { reason: classifyReason(d.reason) }), attempts: 0, nextTryAt: 0 };
    }
    return entries.get(topicId);
  }

  async function build(topic: SiteTopic, entry: TopicReadiness): Promise<void> {
    try {
      if (!opts.validate) throw new Error(NO_VALIDATOR_REASON);
      await opts.validate(topic);
      entry.state = 'ready';
      delete entry.reason;
      entry.attempts = 0;
      entry.nextTryAt = 0;
    } catch (err) {
      entry.attempts += 1;
      entry.state = 'failed';
      entry.reason = classifyReason(err);
      entry.nextTryAt = now() + backoffDelayMs(entry.attempts, opts.random);
      // The admin view gets the code and a fixed sentence. The raw text goes to this log line only, scrubbed where it is built (Security, p/93#463).
      log.server.warn({ component: 'topic-readiness', topic: topic.id, attempts: entry.attempts, reason: entry.reason, detail: scrubReason(failure(err)) }, 'A topic is not ready; it answers 503 and is retried with backoff');
    }
  }

  function ensure(topicId: string): Promise<void> {
    const topic = topics.get(topicId);
    const entry = entries.get(topicId);
    if (!topic || !entry || topicId === opts.defaultId) return Promise.resolve();
    if (entry.state === 'ready') return Promise.resolve();
    const running = inflight.get(topicId);
    if (running) return running;
    if (entry.state === 'failed' && now() < entry.nextTryAt) return Promise.resolve();
    entry.buildStartedAt = now();
    const p = build(topic, entry).finally(() => { inflight.delete(topicId); delete entry.buildStartedAt; });
    inflight.set(topicId, p);
    return p;
  }

  function snapshot(): { topicId: string; isDefault: boolean; readiness: Readonly<TopicReadiness> }[] {
    const ids = [opts.defaultId, ...[...topics.keys()].filter(id => id !== opts.defaultId)];
    return ids.map(topicId => ({ topicId, isDefault: topicId === opts.defaultId, readiness: get(topicId) as Readonly<TopicReadiness> }));
  }

  return { get, ensure, snapshot };
}

/** The fixed 503 body for a topic that is not ready. The failure text never reaches the client. */
export const TOPIC_UNAVAILABLE_BODY = { error: 'Topic unavailable' } as const;
export const TOPIC_RETRY_AFTER_SECONDS = 30;

export const TOPIC_BUILD_WAIT_MS = 10_000;

/**
 * The request gate: true when the request may go on to the router, false when it must get the fixed 503. The default topic is never gated, so one
 * broken topic cannot touch it. A non-default topic that is not ready gets one single-flight build attempt, waited for at most `waitMs`.
 */
export async function topicIsReadyForRequest(
  registry: Pick<TopicReadinessRegistry, 'get' | 'ensure'>,
  topicId: string,
  defaultId: string,
  waitMs: number = TOPIC_BUILD_WAIT_MS,
  now: () => number = Date.now,
): Promise<boolean> {
  if (topicId === defaultId) return true;
  const entry = registry.get(topicId);
  // A validation that has already run longer than the wait is not waited for again: only the first request pays the wait, the rest get the 503 at once.
  if (entry?.state === 'validating' && entry.buildStartedAt !== undefined && now() - entry.buildStartedAt >= waitMs) return false;
  if (entry?.state !== 'ready') {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); });
    try {
      await Promise.race([registry.ensure(topicId), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return registry.get(topicId)?.state === 'ready';
}

/** Write the fixed 503 for a topic that is not ready: the status, the headers and the body, and nothing else (never the failure text). */
export function refuseTopicUnavailable(res: { writeHead(status: number, headers: Record<string, string>): unknown; end(body: string): unknown }): void {
  res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(TOPIC_RETRY_AFTER_SECONDS), Vary: 'Accept' }); // Vary: Accept (t/2715)
  res.end(JSON.stringify(TOPIC_UNAVAILABLE_BODY));
}
