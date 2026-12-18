// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2437 (Platform Architect t/2419#7, DeployAzure p/475#53): the per-topic readiness REPORTER. The public /readyz stays one answer and the per-topic view is admin-only,
// so the one topic-availability alert (D-161) can only read logs. This module writes them: one `topic_state` line per NON-DEFAULT topic at start and every 60 s, and the
// edges `topic_unready` and `topic_recovered`. The field names and the closed sets below are PINNED by a test; DeployAzure writes the alert rule against them.
//
// Rules: no pack content, no path, no failure text (a `reason` is a closed code); the default topic is not reported (its state drives /readyz and the warm-gate); this
// module NEVER feeds /readyz or the warm-gate; no `replica` field (the log table carries it). Validation of a topic is the registry's single-flight `ensure`, which keeps
// its own capped, growing backoff, so a failing topic is retried at 5 s doubling to 5 min and a state line still goes out every 60 s from the last known state.

import type { TopicReadinessRegistry, TopicReadyState } from './topicReadiness.js';

export const REPORTER_COMPONENT = 'topic-readiness';
export const REPORT_INTERVAL_MS = 60_000;
const SETTLE_WAIT_MS = 50;
/** A topic still `validating` after start gets this grace: `unreadySeconds` is 0 and the state stays `validating`, not `failed`. */
export const BOOT_VALIDATION_GRACE_SECONDS = 180;
/** The closed sets the alert rule may rely on. A new value is a new test, never a silent addition. */
export const REPORT_EVENTS = ['topic_state', 'topic_unready', 'topic_recovered'] as const;
export const REPORT_STATES = ['ready', 'failed', 'validating'] as const;
export type ReportEvent = (typeof REPORT_EVENTS)[number];

export interface ReportLine {
  component: typeof REPORTER_COMPONENT;
  event: ReportEvent;
  topic: string;
  state: TopicReadyState;
  /** Only when state is `failed`: a code from the closed list (reasonScrub.ts). */
  reason?: string;
  attempts: number;
  /** Only when the topic is not ready: seconds in the CURRENT outage (0 during the boot grace); resets on recovery. */
  unreadySeconds?: number;
}

export interface ReporterLog { warn(fields: ReportLine, msg: string): void; info(fields: ReportLine, msg: string): void }

export interface TopicReadinessReporter {
  /** One pass: start any validation that is due, then emit the state lines (and edges). Never throws, never overlaps a validation of the same topic. */
  tick(): Promise<void>;
  /** Emit the boot lines and run `tick` every `intervalMs`; returns a stop function. */
  start(): () => void;
}

interface Track { lastState: TopicReadyState; notReadySinceMs: number | null; wasReady: boolean }

export function createTopicReadinessReporter(opts: {
  registry: Pick<TopicReadinessRegistry, 'snapshot' | 'ensure'>;
  log: ReporterLog;
  now?: () => number;
  intervalMs?: number;
  graceSeconds?: number;
}): TopicReadinessReporter {
  const now = opts.now ?? Date.now;
  const graceMs = (opts.graceSeconds ?? BOOT_VALIDATION_GRACE_SECONDS) * 1000;
  const startedAt = now();
  const tracks = new Map<string, Track>();

  const emit = (event: ReportEvent, line: Omit<ReportLine, 'component' | 'event'>): void => {
    const full: ReportLine = { component: REPORTER_COMPONENT, event, ...line };
    if (line.state === 'ready') opts.log.info(full, 'Topic readiness'); else opts.log.warn(full, 'Topic readiness');
  };

  const nonDefault = () => opts.registry.snapshot().filter((r) => !r.isDefault);

  /** Start what is due; `ensure` is single-flight and honours the backoff, so this never overlaps a running validation. A validation can run for minutes (the
   *  validator waits up to 180 s), so the tick waits for it only briefly: a fast one reports `ready` at once, a slow one reports `validating`. */
  async function startDue(): Promise<void> {
    const started = Promise.allSettled(nonDefault().filter((r) => r.readiness.state !== 'ready').map((r) => opts.registry.ensure(r.topicId)));
    await Promise.race([started, new Promise<void>((resolve) => { const h = setTimeout(resolve, SETTLE_WAIT_MS); h.unref?.(); })]);
  }

  function fieldsOf(row: ReturnType<typeof nonDefault>[number], t: Track, at: number): Omit<ReportLine, 'component' | 'event'> {
    const rd = row.readiness;
    const notReady = rd.state !== 'ready';
    const inGrace = rd.state === 'validating' && at - startedAt < graceMs && !t.wasReady;
    const unready = inGrace ? 0 : Math.max(0, Math.floor((at - (t.notReadySinceMs ?? at)) / 1000));
    return {
      topic: row.topicId, state: rd.state, attempts: rd.attempts,
      ...(rd.state === 'failed' && rd.reason !== undefined ? { reason: rd.reason } : {}),
      ...(notReady ? { unreadySeconds: unready } : {}),
    };
  }

  function reportOne(row: ReturnType<typeof nonDefault>[number], at: number): void {
    const state = row.readiness.state;
    const prev = tracks.get(row.topicId);
    const t: Track = prev ?? { lastState: state, notReadySinceMs: state === 'ready' ? null : startedAt, wasReady: false };
    if (state !== 'ready' && t.notReadySinceMs === null) t.notReadySinceMs = at;
    const base = fieldsOf(row, t, at);
    // Edges: entering `failed` from anything else is `topic_unready`; leaving `failed` for `ready` is `topic_recovered`. A first boot validation that succeeds is neither.
    if (prev && prev.lastState !== 'failed' && state === 'failed') emit('topic_unready', base);
    if (prev && prev.lastState === 'failed' && state === 'ready') emit('topic_recovered', base);
    emit('topic_state', base);
    if (state === 'ready') { t.notReadySinceMs = null; t.wasReady = true; }
    t.lastState = state;
    tracks.set(row.topicId, t);
  }

  async function tick(): Promise<void> {
    await startDue();
    const at = now();
    for (const row of nonDefault()) reportOne(row, at);
  }

  return {
    tick,
    start() {
      const run = (): void => { void tick().catch(() => { /* telemetry — silent by design: a reporter failure must never reach a request or /readyz; the next tick reports the state */ }); };
      run();
      const timer = setInterval(run, opts.intervalMs ?? REPORT_INTERVAL_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}
