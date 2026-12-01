// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';

// t/972 (t/723#18, TL p/10#429, #430): client pacing for an anonymous Quick Take. A Quick Take makes about 100 AI
// calls and peaks at 35-45 a minute against a per-user limit (30/min on prod, 12 on staging); rejected calls count
// against that limit, so bursting into 429s keeps the run stalled. The pacer keeps the run under the limit instead:
//  - at most MAX_IN_FLIGHT calls at once;
//  - at most ~80% of the server's PER-PROCESS limit per rolling 60 s (12 at 15, 4 at 6), starting at START_PER_MIN
//    until the limit is known; the limit is read, never hard-coded. The server announces the fleet figure and the
//    replica count on every generate response (X-AI-Rpm-Limit / X-AI-Rpm-Replicas, TaxonomyServer p/74#68, t/972#3);
//    each process enforces floor(limit / replicas) and calls spread across replicas, so that share is what counts.
//    Until those headers ship, a 429 body's `limit` (already per-process) is used;
//  - on a 429, the server's retry-after is honoured (up to MAX_RETRY_AFTER_MS) by pausing every call, then the
//    refused call is retried (up to MAX_RETRIES) before the failure is shown.

export const MAX_IN_FLIGHT = 3;
export const START_PER_MIN = 10;
export const LIMIT_FRACTION = 0.8;
export const WINDOW_MS = 60_000;
export const MAX_RETRY_AFTER_MS = 35_000;
export const MAX_RETRIES = 2;

export interface PacerClock { now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void> }

const realClock: PacerClock = {
  now: () => Date.now(),
  sleep: (ms, signal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    let t: ReturnType<typeof setTimeout> | undefined;
    function onAbort() { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }
    t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  }),
};

/** What a rate-limit failure carries (web-bridge's 429 ActionableError): the server's limit and retry-after. */
export interface RateLimitInfo { limit?: number; retryAfterS?: number }

/** A per-user RPM 429 on the thrown error, or null for any other failure. */
export function rateLimitOf(err: unknown): RateLimitInfo | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { httpStatus?: number; limit?: unknown; retryAfterS?: unknown; limitType?: unknown; rateLimitSource?: unknown };
  if (e.httpStatus !== 429) return null;
  const limit = typeof e.limit === 'number' && e.limit > 0 ? e.limit : undefined;
  const retryAfterS = typeof e.retryAfterS === 'number' && e.retryAfterS >= 0 ? e.retryAfterS : undefined;
  return { limit, retryAfterS };
}

export class AiPacer {
  private limit: number | null = null;
  private inFlight = 0;
  private starts: number[] = [];
  private pausedUntil = 0;
  /** Calls wait in order: each takes the turn only once the previous one has been admitted. */
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly clock: PacerClock = realClock) {}

  /** The calls per rolling minute the pacer allows right now. */
  get allowedPerWindow(): number {
    return this.limit === null ? START_PER_MIN : Math.max(1, Math.floor(this.limit * LIMIT_FRACTION));
  }

  /** The per-process share from the response headers: floor(fleet limit / replicas). No usable headers: unchanged. */
  noteHeaders(headers: Pick<Headers, 'get'>): void {
    const fleet = Number(headers.get('X-AI-Rpm-Limit'));
    if (!Number.isFinite(fleet) || fleet <= 0) return;
    const replicas = Number(headers.get('X-AI-Rpm-Replicas'));
    this.noteLimit(Math.max(1, Math.floor(fleet / (Number.isFinite(replicas) && replicas >= 1 ? replicas : 1))));
  }

  /** `limit` is the per-process calls per minute (a 429 body's `limit`, or the header share). */
  noteLimit(limit: number): void {
    if (Number.isFinite(limit) && limit > 0) this.limit = limit;
  }

  /** A 429 told us to wait: nothing is admitted until then (capped, so a huge value can't park the run forever). */
  noteRetryAfter(ms: number): void {
    const until = this.clock.now() + Math.min(Math.max(0, ms), MAX_RETRY_AFTER_MS);
    if (until > this.pausedUntil) this.pausedUntil = until;
  }

  private prune(now: number): void {
    while (this.starts.length && now - this.starts[0] >= WINDOW_MS) this.starts.shift();
  }

  /** Resolves once a call may start; the returned function must be called when it finishes. */
  private acquire(signal?: AbortSignal): Promise<() => void> {
    const turn = this.tail.then(async () => {
      for (;;) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const now = this.clock.now();
        this.prune(now);
        const pause = this.pausedUntil - now;
        if (pause > 0) { await this.clock.sleep(pause, signal); continue; }
        if (this.inFlight >= MAX_IN_FLIGHT) { await this.clock.sleep(50, signal); continue; }
        if (this.starts.length >= this.allowedPerWindow) {
          await this.clock.sleep(Math.max(1, WINDOW_MS - (now - this.starts[0])), signal);
          continue;
        }
        this.starts.push(now);
        this.inFlight++;
        let done = false;
        return () => { if (!done) { done = true; this.inFlight--; } };
      }
    });
    this.tail = turn.then(() => undefined, () => undefined);
    return turn;
  }

  /** Run one call under the pace. A per-user RPM 429 teaches the pacer the limit, pauses everyone for the server's
   *  retry-after (when it is within MAX_RETRY_AFTER_MS) and retries the call; anything else is rethrown. */
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const release = await this.acquire(signal);
      try {
        return await fn();
      } catch (err) {
        const rl = rateLimitOf(err);
        if (!rl) throw err;
        if (rl.limit !== undefined) this.noteLimit(rl.limit);
        const waitMs = (rl.retryAfterS ?? 0) * 1000;
        if (attempt >= MAX_RETRIES || waitMs > MAX_RETRY_AFTER_MS) throw err;
        this.noteRetryAfter(waitMs);
        getGlobalRecorder()?.record({ type: 'system.error', component: 'ai-pacer', level: 'warn', message: `WARN: AI call rate-limited (429); pausing ${Math.round(waitMs / 1000)}s and retrying (${attempt + 1}/${MAX_RETRIES})`, error: { name: (err as Error).name ?? 'Error', message: String((err as Error).message ?? err) } });
      } finally {
        release();
      }
    }
  }

  /** Test seam. */
  reset(): void { this.limit = null; this.inFlight = 0; this.starts = []; this.pausedUntil = 0; this.tail = Promise.resolve(); }
}

/** The shared pacer for the web bridge's AI generate calls. */
export const aiPacer = new AiPacer();

/** Feed a generate response's headers to the shared pacer (web-bridge's post). */
export function noteAiRpmHeaders(path: string, headers: Pick<Headers, 'get'>): void {
  if (path === '/api/ai/generate') aiPacer.noteHeaders(headers);
}


/** t/972: pace a generate call for an anonymous visitor; signed-in sessions (their own key and limit) run unpaced. */
export async function pacedAi<T>(isAnonymous: () => Promise<boolean>, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return (await isAnonymous()) ? aiPacer.run(fn, signal) : fn();
}
