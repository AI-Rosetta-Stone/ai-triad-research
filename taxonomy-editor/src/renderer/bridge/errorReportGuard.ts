// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2368: the client-side guard on the error reporter (web-bridge `reportError` -> POST /api/admin/errors). One prod browser sent 265 reports in 3 seconds
// until the server's 429 stopped it. The guard decides, before a report is sent, whether it is worth sending:
//  - an identical error (name + message + the stack's top lines) is sent once per DEDUPE_WINDOW_MS, then counted and dropped;
//  - at most MAX_PER_MINUTE reports in any rolling minute, in total;
//  - after a 429 (or a "too many" refusal) nothing is sent until the server's Retry-After, else BACKOFF_MS;
//  - a failure of the reporter itself (its own request failing, or an error that names the reporter's endpoint) is never reported, so it cannot feed itself.
// Dropped reports are recorded by the flight recorder (one WARN per distinct dropped error), never sent.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const DEDUPE_WINDOW_MS = 5 * 60_000;
export const MAX_PER_MINUTE = 10;
export const BACKOFF_MS = 60_000;
const MAX_KEYS = 200;
const ENDPOINT = '/admin/errors'; // the reporter's own route, matched by its tail (the address itself is built in web-bridge.ts)

export interface ReportableError { name?: string; message?: string; stack?: string }

export interface ErrorReportGuard {
  /** True when this report should be sent now; false when it is a repeat, over the cap, backing off, or the reporter's own failure. */
  admit: (err: ReportableError, now?: number) => boolean;
  /** The send was refused with HTTP `status` (and an optional Retry-After in seconds): back off on a 429. */
  refused: (status: number | undefined, retryAfterSec: number | undefined, now?: number) => void;
}

function keyOf(err: ReportableError): string {
  const top = (err.stack ?? '').split('\n').slice(0, 3).join('|');
  return `${err.name ?? ''}|${err.message ?? ''}|${top}`;
}

const isOwnFailure = (err: ReportableError): boolean => `${err.message ?? ''} ${err.stack ?? ''}`.includes(ENDPOINT) || /Error report submission failed/i.test(err.message ?? '');

export function createErrorReportGuard(): ErrorReportGuard {
  const seen = new Map<string, number>();
  const dropped = new Set<string>();
  let sentAt: number[] = [];
  let backoffUntil = 0;

  function drop(key: string, why: string, err: ReportableError): false {
    if (!dropped.has(key)) {
      dropped.add(key);
      if (dropped.size > MAX_KEYS) dropped.clear();
      getGlobalRecorder()?.record({ type: 'system.error', component: 'error-report-guard', level: 'warn', message: `Error report not sent (${why}); later repeats of it are dropped silently`, data: { name: err.name, why } });
    }
    return false;
  }

  return {
    admit(err, now = Date.now()) {
      const key = keyOf(err);
      if (isOwnFailure(err)) return drop(key, 'the reporter\'s own failure', err);
      if (now < backoffUntil) return drop(key, 'backing off after a refusal', err);
      const last = seen.get(key);
      if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return drop(key, 'identical error already reported', err);
      sentAt = sentAt.filter(t => now - t < 60_000);
      if (sentAt.length >= MAX_PER_MINUTE) return drop(key, 'per-minute cap', err);
      sentAt.push(now);
      seen.set(key, now);
      if (seen.size > MAX_KEYS) seen.delete(seen.keys().next().value as string);
      dropped.delete(key);
      return true;
    },
    refused(status, retryAfterSec, now = Date.now()) {
      if (status !== 429) return;
      backoffUntil = now + (retryAfterSec !== undefined && retryAfterSec > 0 ? retryAfterSec * 1000 : BACKOFF_MS);
    },
  };
}

/** The guard the bridge uses. */
export const errorReportGuard = createErrorReportGuard();

/** Send a report through the guard: dropped reports answer `{ ok: false }` without a request; a refusal feeds the back-off, then rethrows. */
export async function guardedReport<T>(err: ReportableError, send: () => Promise<T>): Promise<T | { ok: false }> {
  if (!errorReportGuard.admit(err)) return { ok: false };
  try {
    return await send();
  } catch (e) { /* telemetry — silent by design: only the back-off is noted, then the failure goes on to the caller */
    const failure = e as { httpStatus?: number; retryAfterS?: number };
    errorReportGuard.refused(failure?.httpStatus, failure?.retryAfterS);
    throw e;
  }
}
