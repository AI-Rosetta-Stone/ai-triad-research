// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/916 (TL ruling t/914#2): our server's per-minute AI limiter answers a debate's burst with 429s that carry a
// short retry_after (1-9 s in the PI's dump). The turn pipeline used to fail the turn; it now waits and retries a
// short one. Longer waits, daily-token limits, a third 429 in a row and a cancel fail as before.

import { trackDebateCall } from './debateCall';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { makeCancellationError } from '../../../bridge/cancellation';
import { api } from '@bridge';
import { getDebateAbortSignal } from './debateAbortSignal'; // not guards.ts: that would close an import cycle via the store
import { stageJsonMode, ollamaListing } from './stageJsonMode';

/** Longest server-requested wait we sit through (seconds). */
export const SHORT_429_MAX_WAIT_S = 10;
/** Retries per AI call, after the first attempt. */
export const SHORT_429_MAX_RETRIES = 2;

/** The wait in seconds when `err` is a short, retryable 429 from our server; otherwise null. */
export function shortRetryAfterS(err: unknown): number | null {
  const e = err as { httpStatus?: unknown; retryAfterS?: unknown; limitType?: unknown } | null;
  if (!e || e.httpStatus !== 429) return null;
  if (e.limitType === 'tokens_per_day') return null; // resets tomorrow, not in seconds
  const s = e.retryAfterS;
  if (typeof s !== 'number' || !Number.isFinite(s) || s < 0 || s > SHORT_429_MAX_WAIT_S) return null;
  return s;
}

/** Resolves after `ms`, or rejects with a cancellation error if `signal` aborts first. */
export function abortableSleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(makeCancellationError('AI request cancelled while waiting to retry')); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => { clearTimeout(timer); reject(makeCancellationError('AI request cancelled while waiting to retry')); };
    timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface Short429RetryOptions {
  /** The pipeline step, for the activity line and the WARN. */
  label: string;
  /** Shows the retrying state (the debate activity line). */
  onRetrying: (message: string) => void;
  signal?: AbortSignal | null;
  /** Test seam. */
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
}

/** Runs `call`, retrying a short 429 up to SHORT_429_MAX_RETRIES times after waiting the server's retry_after. */
export async function withShort429Retry<T>(call: () => Promise<T>, opts: Short429RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? abortableSleep;
  for (let retry = 0; ; retry++) {
    try {
      return await call();
    } catch (err) {
      const waitS = shortRetryAfterS(err);
      if (waitS === null || retry >= SHORT_429_MAX_RETRIES) throw err;
      const shown = Math.max(1, Math.ceil(waitS));
      getGlobalRecorder()?.record({
        type: 'ai.retry', component: 'debate-store', level: 'warn',
        message: `Rate limited by this server during "${opts.label}"; retrying in ${shown}s (${retry + 1}/${SHORT_429_MAX_RETRIES})`,
        data: { purpose: opts.label, retry_after_s: waitS, retry: retry + 1, max_retries: SHORT_429_MAX_RETRIES, rate_limit_source: (err as { rateLimitSource?: unknown }).rateLimitSource },
      });
      opts.onRetrying(`${opts.label}: rate limited by this server, retrying in ${shown}s (${retry + 1}/${SHORT_429_MAX_RETRIES})`);
      await sleep(waitS * 1000, opts.signal);
    }
  }
}

// ── Direct debate AI calls outside the turn pipeline (TL t/916, p/10#384) ──
// Claim extraction, fact checks, summaries, reflections, synthesis passes and the like call the bridge
// directly. They get the same limits and the same WARN; they don't take over the turn's activity line,
// since most run in the background beside it. The wait still ends on a debate cancel.

const noop = (): void => { /* no visible state for background calls */ };

/** t/3729: every caller of `debateGenerateText` parses a JSON object, so an Ollama model is asked for JSON; other requests are unchanged. */
function askingForJson(args: Parameters<typeof api.generateText>): Parameters<typeof api.generateText> {
  const [prompt, model, timeoutMs, temperature, options] = args;
  const json = model ? stageJsonMode(model) : {};
  return json.jsonMode ? [prompt, model, timeoutMs, temperature, { ...options, ...json }] : args;
}

/** `api.generateText` with the short-429 retry. `label` names the call in the WARN. */
export function debateGenerateText(label: string, ...args: Parameters<typeof api.generateText>): ReturnType<typeof api.generateText> {
  const send = (): ReturnType<typeof api.generateText> => {
    const sent = askingForJson(args);
    return withShort429Retry(() => trackDebateCall(args[1], () => api.generateText(...sent)), { label, onRetrying: noop, signal: getDebateAbortSignal() });
  };
  const listing = ollamaListing(args[1]);
  return listing ? listing.then(send) : send();
}

/** `api.generateTextWithSearch` with the short-429 retry. */
export function debateGenerateTextWithSearch(label: string, ...args: Parameters<typeof api.generateTextWithSearch>): ReturnType<typeof api.generateTextWithSearch> {
  return withShort429Retry(() => trackDebateCall(args[1], () => api.generateTextWithSearch(...args)), { label, onRetrying: noop, signal: getDebateAbortSignal() });
}
